package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"github.com/pion/turn/v5"
	"io"
	"net"
	"os"
	"strings"
	"testing"
	"time"
)

func slot(t *testing.T, p *pair, side int) net.PacketConn {
	t.Helper()
	s, a, e := p.AllocatePacketConn(turn.AllocateListenerConfig{Network: "udp4", Realm: realm, UserID: p.login[side].Username})
	if e != nil || !a.(*net.UDPAddr).IP.IsLoopback() {
		t.Fatal("unexpected allocation")
	}
	return s
}
func TestPrivateQueues(t *testing.T) {
	p := newPair()
	defer p.stop()
	other := newPair()
	defer other.stop()
	a, b, c := slot(t, p, 0), slot(t, p, 1), slot(t, p, 0)
	stranger := slot(t, other, 1)
	if p.login[0] == p.login[1] || p.login[0] == other.login[0] {
		t.Fatal("separate accounts required")
	}
	if _, _, ok := p.auth(&turn.RequestAttributes{Realm: realm, Username: other.login[1].Username}); ok {
		t.Fatal("unknown user")
	}
	if _, _, ok := p.auth(&turn.RequestAttributes{Realm: realm, Username: p.login[1].Username}); !ok {
		t.Fatal("valid user")
	}
	input := []byte("pair")
	if n, err := a.WriteTo(input, b.LocalAddr()); n != len(input) || err != nil {
		t.Fatal(err)
	}
	input[0] = 'X'
	buf := make([]byte, 64)
	b.SetReadDeadline(time.Now().Add(time.Second))
	if n, src, err := b.ReadFrom(buf); err != nil || string(buf[:n]) != "pair" || src.String() != a.LocalAddr().String() {
		t.Fatal("incorrect delivery")
	}
	// Never dial or forward to external or same-side endpoints.
	for _, dest := range []net.Addr{&net.UDPAddr{IP: net.ParseIP("192.0.2.2"), Port: 123}, &net.TCPAddr{IP: slotIP, Port: 3333}, &net.UDPAddr{IP: slotIP, Zone: "zone", Port: 3210}, nil} {
		if _, err := a.WriteTo(input, dest); !errors.Is(err, refused) {
			t.Fatal("accepted external destination")
		}
	}
	if _, err := a.WriteTo(make([]byte, maxSize+1), b.LocalAddr()); !errors.Is(err, refused) {
		t.Fatal("oversized datagram")
	}
	a.WriteTo(input, c.LocalAddr())
	for _, r := range []net.PacketConn{a, b, c, stranger} {
		r.SetReadDeadline(time.Now().Add(10 * time.Millisecond))
		if _, _, err := r.ReadFrom(buf); !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatal("unexpected packet")
		}
	}
	for i := 0; i < queueLength+10; i++ {
		a.WriteTo(input, b.LocalAddr())
	}
	if len(b.(*inbox).q) != queueLength {
		t.Fatal("unbounded queue")
	}
	p.stop()
	if _, _, err := b.ReadFrom(buf); !errors.Is(err, net.ErrClosed) {
		t.Fatal("read after close")
	}
	if _, err := a.WriteTo(input, b.LocalAddr()); !errors.Is(err, net.ErrClosed) {
		t.Fatal("write after close")
	}
}
func TestAllocationLimits(t *testing.T) {
	p := newPair()
	defer p.stop()
	cfg := turn.AllocateListenerConfig{Network: "udp4", Realm: realm, UserID: p.login[0].Username}
	for _, bad := range []turn.AllocateListenerConfig{
		{}, {Network: "tcp4", Realm: realm, UserID: cfg.UserID}, {Network: "udp4", Realm: realm, UserID: cfg.UserID, RequestedPort: 31337},
		{Network: "udp4", Realm: realm, UserID: "guest"}, {Network: "udp4", Realm: "wrong", UserID: cfg.UserID},
	} {
		if _, _, e := p.AllocatePacketConn(bad); e == nil {
			t.Fatal("invalid allocation accepted")
		}
	}
	if _, _, e := p.AllocateListener(cfg); e == nil {
		t.Fatal("peer listener accepted")
	}
	if _, e := p.AllocateConn(turn.AllocateConnConfig{}); e == nil {
		t.Fatal("peer dial accepted")
	}
	first := slot(t, p, 0)
	for i := 1; i < limitPerSide; i++ {
		slot(t, p, 0)
	}
	if _, _, e := p.AllocatePacketConn(cfg); e == nil {
		t.Fatal("too many allocations")
	}
	slot(t, p, 1)
	first.Close()
	if next := slot(t, p, 0); next.LocalAddr().String() == first.LocalAddr().String() {
		t.Fatal("reused stale address")
	}
}
func TestReleasedConnections(t *testing.T) {
	raw, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	l := limitListener(raw, 1)
	defer l.Close()
	dial := func() net.Conn {
		conn, e := net.DialTimeout("tcp4", l.Addr().String(), time.Second)
		if e != nil {
			t.Fatal(e)
		}
		conn.SetDeadline(time.Now().Add(2 * time.Second))
		t.Cleanup(func() { conn.Close() })
		return conn
	}
	client := dial()
	c, e := l.Accept()
	if e != nil {
		t.Fatal(e)
	}
	incoming := make(chan net.Conn, 1)
	go func() { second, _ := l.Accept(); incoming <- second }()
	blocked := dial()
	b := make([]byte, 3)
	if _, err := blocked.Read(b); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatal("capacity not enforced")
	}
	client.Write([]byte("abc"))
	if _, err := io.ReadFull(c, b); err != nil || string(b) != "abc" {
		t.Fatal("bad stream")
	}
	c.Close()
	c.Close()
	second := dial()
	select {
	case next := <-incoming:
		if next == nil {
			t.Fatal("listener terminated")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("slot not released")
	}
	l.Close()
	if _, err := second.Read(b); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatal("socket not released")
	}
}
func TestParentLifetime(t *testing.T) {
	for _, v := range []string{"", "net\n", strings.Repeat("!", 512) + "\n"} {
		var out bytes.Buffer
		if err := serve(strings.NewReader(v), &out); err == nil || out.Len() != 0 {
			t.Fatal("wrong bootstrap")
		}
	}
	var out bytes.Buffer
	if err := serve(strings.NewReader("starferry-pair/1\n"), &out); err != nil {
		t.Fatal(err)
	}
	var ready mediaReady
	if json.Unmarshal(out.Bytes(), &ready) != nil || ready.Port <= 0 || len(ready.Host.Username) != 24 || len(ready.Viewer.Credential) != 43 || ready.Host == ready.Viewer {
		t.Fatal("missing readiness")
	}
}
