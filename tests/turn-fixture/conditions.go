package main

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"sync/atomic"
	"time"
)

// The only transport being tested is this process's own ephemeral loopback
// TURN listener. Do not change machine settings or inspect packet contents.
type localConditions struct {
	net.PacketConn
	mode     atomic.Int32
	total    atomic.Uint64
	large    atomic.Uint64
	lost     atomic.Uint64
	delayed  atomic.Uint64
	pending  atomic.Int64
	overflow atomic.Uint64
}

const (
	clean int32 = iota
	distance
	loss
)

func (c *localConditions) WriteTo(data []byte, peer net.Addr) (int, error) {
	address, ok := peer.(*net.UDPAddr)
	if !ok || !address.IP.Equal(net.IPv4(127, 0, 0, 1)) {
		return 0, errors.New("fixture requires IPv4 loopback")
	}
	mode := c.mode.Load()
	c.total.Add(1)
	if len(data) > 250 {
		n := c.large.Add(1)
		if mode == loss && n%8 == 0 {
			c.lost.Add(1)
			return len(data), nil
		}
	}
	if mode == clean {
		return c.PacketConn.WriteTo(data, peer)
	}
	if len(data) > 16*1024 {
		return 0, errors.New("oversized test datagram")
	}
	if c.pending.Add(1) > 1024 {
		c.pending.Add(-1)
		c.overflow.Add(1)
		return len(data), nil
	}
	target := &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: address.Port}
	copyOfData := bytes.Clone(data)
	c.delayed.Add(1)
	time.AfterFunc(42*time.Millisecond, func() {
		defer c.pending.Add(-1)
		_, _ = c.PacketConn.WriteTo(copyOfData, target)
	})
	return len(data), nil
}
func (c *localConditions) readMode(r io.Reader, status io.Writer) {
	scan := bufio.NewScanner(r)
	for scan.Scan() {
		switch scan.Text() {
		case "clean":
			c.mode.Store(clean)
		case "distance":
			c.mode.Store(distance)
		case "loss":
			c.mode.Store(loss)
		case "read":
		default:
			return
		}
		fmt.Fprintf(status, "{\"mode\":%d,\"total\":%d,\"large\":%d,\"lost\":%d,\"delayed\":%d,\"pending\":%d,\"overflow\":%d}\n", c.mode.Load(), c.total.Load(), c.large.Load(), c.lost.Load(), c.delayed.Load(), c.pending.Load(), c.overflow.Load())
	}
}
