// The only "relay addresses" in this service are process-local queues.
// No datagrams are sent through the OS and there is no TCP peer dialer.
// The two approved parties receive different, per-session TURN accounts.
package main

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net"
	"os"
	"sync"
	"time"

	"github.com/pion/turn/v5"
)

const (
	realm        = "pair.starferry.invalid"
	limitPerSide = 12
	queueLength  = 192
	maxSize      = 2048
)

var (
	slotIP  = net.IPv4(127, 0, 0, 1)
	refused = errors.New("no such media allocation")
)

func randomToken(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

type credential struct {
	Username   string `json:"username"`
	Credential string `json:"credential"`
}
type pair struct {
	mu      sync.RWMutex
	next    int
	members map[int]*inbox
	login   [2]credential
	ended   bool
}

func newPair() *pair {
	p := &pair{members: make(map[int]*inbox), next: 30000}
	for i := range p.login {
		p.login[i] = credential{randomToken(18), randomToken(32)}
	}
	return p
}
func (p *pair) Validate() error { return nil }
func (p *pair) auth(a *turn.RequestAttributes) (string, []byte, bool) {
	if a.Realm != realm {
		return "", nil, false
	}
	for _, v := range p.login {
		if a.Username == v.Username {
			return v.Username, turn.GenerateAuthKey(v.Username, realm, v.Credential), true
		}
	}
	return "", nil, false
}
func (p *pair) AllocateListener(turn.AllocateListenerConfig) (net.Listener, net.Addr, error) {
	return nil, nil, refused
}
func (p *pair) AllocateConn(turn.AllocateConnConfig) (net.Conn, error) { return nil, refused }
func (p *pair) AllocatePacketConn(cfg turn.AllocateListenerConfig) (net.PacketConn, net.Addr, error) {
	if cfg.Network != "udp4" || cfg.Realm != realm || cfg.RequestedPort != 0 {
		return nil, nil, refused
	}
	side := -1
	for i, v := range p.login {
		if v.Username == cfg.UserID {
			side = i
		}
	}
	if side < 0 {
		return nil, nil, refused
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ended || p.next >= 64000 {
		return nil, nil, refused
	}
	n := 0
	for _, b := range p.members {
		if b.side == side {
			n++
		}
	}
	if n >= limitPerSide {
		return nil, nil, refused
	}
	p.next++
	b := &inbox{port: p.next, owner: p, side: side, q: make(chan packet, queueLength), closed: make(chan struct{}), changed: make(chan struct{})}
	p.members[b.port] = b
	return b, b.LocalAddr(), nil
}
func (p *pair) stop() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ended = true
	for port, b := range p.members {
		delete(p.members, port)
		close(b.closed)
	}
}

type packet struct {
	data []byte
	from int
}
type inbox struct {
	port                  int
	side                  int
	owner                 *pair
	q                     chan packet
	closed                chan struct{}
	mutex                 sync.Mutex
	changed               chan struct{}
	readLimit, writeLimit time.Time
}

func (b *inbox) LocalAddr() net.Addr {
	return &net.UDPAddr{IP: append(net.IP(nil), slotIP...), Port: b.port}
}
func (b *inbox) Close() error {
	p := b.owner
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.members[b.port] == b {
		delete(p.members, b.port)
		close(b.closed)
	}
	return nil
}
func (b *inbox) WriteTo(payload []byte, to net.Addr) (int, error) {
	dest, ok := to.(*net.UDPAddr)
	if !ok || dest == nil || !dest.IP.Equal(slotIP) || dest.Zone != "" || len(payload) > maxSize {
		return 0, refused
	}
	b.mutex.Lock()
	t := b.writeLimit
	b.mutex.Unlock()
	if !t.IsZero() && !time.Now().Before(t) {
		return 0, os.ErrDeadlineExceeded
	}
	p := b.owner
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.members[b.port] != b {
		return 0, net.ErrClosed
	}
	other := p.members[dest.Port]
	// Silent loss for closed and same-side destinations, like an unbound UDP socket.
	if other == nil || other.side == b.side {
		return len(payload), nil
	}
	if len(other.q) == cap(other.q) {
		return len(payload), nil
	}
	item := packet{data: append([]byte(nil), payload...), from: b.port}
	select {
	case other.q <- item:
	default:
	}
	return len(payload), nil
}
func (b *inbox) ReadFrom(payload []byte) (int, net.Addr, error) {
	for {
		select {
		case <-b.closed:
			return 0, nil, net.ErrClosed
		default:
		}
		b.mutex.Lock()
		t, changed := b.readLimit, b.changed
		b.mutex.Unlock()
		var timer *time.Timer
		var deadline <-chan time.Time
		if !t.IsZero() {
			left := time.Until(t)
			if left <= 0 {
				return 0, nil, os.ErrDeadlineExceeded
			}
			timer = time.NewTimer(left)
			deadline = timer.C
		}
		select {
		case <-b.closed:
			if timer != nil {
				timer.Stop()
			}
			return 0, nil, net.ErrClosed
		case <-deadline:
			return 0, nil, os.ErrDeadlineExceeded
		case <-changed:
			if timer != nil {
				timer.Stop()
			}
		case item := <-b.q:
			if timer != nil {
				timer.Stop()
			}
			select {
			case <-b.closed:
				return 0, nil, net.ErrClosed
			default:
			}
			return copy(payload, item.data), &net.UDPAddr{IP: append(net.IP(nil), slotIP...), Port: item.from}, nil
		}
	}
}
func (b *inbox) SetDeadline(t time.Time) error { b.SetReadDeadline(t); return b.SetWriteDeadline(t) }
func (b *inbox) SetReadDeadline(t time.Time) error {
	b.mutex.Lock()
	defer b.mutex.Unlock()
	b.readLimit = t
	close(b.changed)
	b.changed = make(chan struct{})
	return nil
}
func (b *inbox) SetWriteDeadline(t time.Time) error {
	b.mutex.Lock()
	b.writeLimit = t
	b.mutex.Unlock()
	return nil
}
