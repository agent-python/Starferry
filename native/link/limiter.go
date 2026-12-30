package main

import (
	"net"
	"sync"
	"time"
)

// The desktop and the gateway both use local TCP. Bound connections before
// any protocol handling, including clients which never complete a request.
type boundedListener struct {
	net.Listener
	mu     sync.Mutex
	closed bool
	cap    int
	live   map[*mediaSocket]struct{}
}
type mediaSocket struct {
	net.Conn
	owner        *boundedListener
	once         sync.Once
	nextDeadline time.Time // one reader, writes don't modify this
}

func limitListener(raw net.Listener, limit int) *boundedListener {
	return &boundedListener{Listener: raw, cap: limit, live: make(map[*mediaSocket]struct{})}
}
func (l *boundedListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		addr, ok := c.RemoteAddr().(*net.TCPAddr)
		if !ok || !addr.IP.IsLoopback() || c.SetDeadline(time.Now().Add(12*time.Second)) != nil {
			c.Close()
			continue
		}
		l.mu.Lock()
		if l.closed || len(l.live) >= l.cap {
			closed := l.closed
			l.mu.Unlock()
			c.Close()
			if closed {
				return nil, net.ErrClosed
			}
			continue
		}
		connection := &mediaSocket{Conn: c, owner: l}
		l.live[connection] = struct{}{}
		l.mu.Unlock()
		return connection, nil
	}
}
func (c *mediaSocket) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if n > 0 && err == nil {
		now := time.Now()
		if !now.Before(c.nextDeadline) {
			c.nextDeadline = now.Add(5 * time.Second)
			if e := c.Conn.SetDeadline(now.Add(95 * time.Second)); e != nil {
				return n, e
			}
		}
	}
	return n, err
}
func (c *mediaSocket) Close() error {
	var err error
	c.once.Do(func() {
		c.owner.mu.Lock()
		delete(c.owner.live, c)
		c.owner.mu.Unlock()
		err = c.Conn.Close()
	})
	return err
}
func (l *boundedListener) Close() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	pending := make([]*mediaSocket, 0, len(l.live))
	for c := range l.live {
		pending = append(pending, c)
	}
	l.mu.Unlock()
	err := l.Listener.Close()
	for _, c := range pending {
		c.Close()
	}
	return err
}
