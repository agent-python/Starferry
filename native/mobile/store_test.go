package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/tailcfg"
)

func TestState(t *testing.T) {
	var saved []byte
	fail := false
	s, err := newStore(nil, func(b []byte) error {
		if fail {
			return errors.New("unavailable")
		}
		saved = bytes.Clone(b)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	key := ipn.StateKey("test")
	payload := []byte("data")
	if _, err = s.ReadState(key); !errors.Is(err, ipn.ErrStateNotExist) {
		t.Fatal("not empty")
	}
	if err = s.WriteState(key, payload); err != nil {
		t.Fatal(err)
	}
	payload[0] = '_'
	content, _ := s.ReadState(key)
	content[0] = '!'
	chk := func(s *stateStore, want string) {
		got, err := s.ReadState(key)
		if err != nil || string(got) != want {
			t.Fatal("state did not round trip")
		}
	}
	chk(s, "data")
	reopened, err := newStore(saved, nil)
	if err != nil {
		t.Fatal(err)
	}
	chk(reopened, "data")
	fail = true
	if s.WriteState(key, []byte("other")) == nil {
		t.Fatal("ignored storage error")
	}
	chk(s, "data")
	fail = false
	if err = s.WriteState(key, nil); err != nil {
		t.Fatal(err)
	}
	reopened, err = newStore(saved, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = reopened.ReadState(key); !errors.Is(err, ipn.ErrStateNotExist) {
		t.Fatal("delete failed")
	}
	for _, bad := range [][]byte{[]byte("null"), []byte("xyz"), make([]byte, maxSnapshot+1)} {
		if _, err = newStore(bad, nil); err == nil {
			t.Fatal("invalid snapshot")
		}
	}
}
func TestSameUser(t *testing.T) {
	now := time.Now()
	source := netip.MustParseAddr("100.66.20.9")
	n := &tailcfg.Node{User: 12, Addresses: []netip.Prefix{netip.PrefixFrom(source, 32)}}
	user := &tailcfg.UserProfile{ID: 12}
	w := &apitype.WhoIsResponse{UserProfile: user, Node: n}
	if !allowed(w, 12, source, now) {
		t.Fatal("did not recognize owner")
	}
	if allowed(nil, 12, source, now) || allowed(w, 33, source, now) || allowed(w, 12, source.Next(), now) {
		t.Fatal("accepted unknown device")
	}
	for _, change := range []func(*tailcfg.Node){
		func(n *tailcfg.Node) { n.User++ }, func(n *tailcfg.Node) { n.Sharer = 34 },
		func(n *tailcfg.Node) { n.Tags = []string{"tag:mobile"} }, func(n *tailcfg.Node) { n.Expired = true },
		func(n *tailcfg.Node) { n.KeyExpiry = now.Add(-time.Hour) },
		func(n *tailcfg.Node) { n.Addresses = []netip.Prefix{netip.PrefixFrom(source, 16)} },
	} {
		copy := *n
		change(&copy)
		w.Node = &copy
		if allowed(w, 12, source, now) {
			t.Fatal("network identity rules bypassed")
		}
	}
}
func TestOffers(t *testing.T) {
	for _, valid := range []bool{true, false} {
		remote, phone := net.Pipe()
		src := netip.MustParseAddr("100.100.9.5")
		ctx, cancel := context.WithCancel(t.Context())
		ch := make(chan event, 1)
		done := make(chan struct{})
		go func() { defer close(done); deliver(ctx, remote, src, func(msg event) error { ch <- msg; return nil }) }()
		e := <-ch
		if e.Type != "client" || e.Address != src.String() || len(e.Ticket) != 32 {
			t.Fatal("invalid socket event")
		}
		desk, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", e.Port), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if !valid {
			e.Ticket[0] ^= 1
		}
		if _, err = desk.Write(e.Ticket); err != nil {
			t.Fatal(err)
		}
		if valid {
			phone.SetDeadline(time.Now().Add(3 * time.Second))
			desk.SetDeadline(time.Now().Add(3 * time.Second))
			for _, way := range [][2]net.Conn{{phone, desk}, {desk, phone}} {
				b := make([]byte, 16384)
				rand.Read(b)
				if _, err = way[0].Write(b); err != nil {
					t.Fatal(err)
				}
				got := make([]byte, len(b))
				if _, err = io.ReadFull(way[1], got); err != nil || !bytes.Equal(b, got) {
					t.Fatal(err)
				}
			}
			cancel()
		}
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatal("bad ticket or cancel did not end socket")
		}
		cancel()
		phone.Close()
		desk.Close()
	}
}
func TestInvalidInput(t *testing.T) {
	for _, line := range []string{"\n", "{}\n", "[]\n", "{\"version\":\"other\"}\n"} {
		if run(bytes.NewBufferString(line), io.Discard) == nil {
			t.Fatal("unrecognized input")
		}
	}
}
func TestSourceForPhone(t *testing.T) {
	now := time.Now()
	v4 := netip.MustParseAddr("100.65.2.6")
	v6 := netip.MustParseAddr("fd7a:115c:a1e0:ab12:4843:cd96:6241:206")
	addr4, addr6 := netip.PrefixFrom(v4, 32), netip.PrefixFrom(v6, 128)
	node := &tailcfg.Node{User: 41, Addresses: []netip.Prefix{addr4, addr6}}
	info := &apitype.WhoIsResponse{UserProfile: &tailcfg.UserProfile{ID: 41}, Node: node}
	for _, ip := range []netip.Addr{v4, v6} {
		if sourceForPhone(info, 41, ip, now) != v4 {
			t.Fatal("address family changed peer")
		}
	}
	for _, ip := range []netip.Addr{v6.Next(), netip.MustParseAddr("fd7a:115c:a1e0:b1a::21"), netip.MustParseAddr("fd00::1"), netip.MustParseAddr("::ffff:100.65.2.6"), v6.WithZone("test")} {
		if sourceForPhone(info, 41, ip, now).IsValid() {
			t.Fatal("invalid source accepted")
		}
	}
	for _, list := range [][]netip.Prefix{{addr6}, {addr4}, {addr4, addr6, netip.PrefixFrom(v4.Next(), 32)}, {addr4, netip.PrefixFrom(v6, 64)}, {netip.PrefixFrom(v4, 24), addr6}} {
		node.Addresses = list
		if sourceForPhone(info, 41, v6, now).IsValid() {
			t.Fatal("invalid address mapping")
		}
	}
	node.Addresses = []netip.Prefix{addr4, addr6}
	if sourceForPhone(info, 43, v6, now).IsValid() {
		t.Fatal("another owner")
	}
	node.Expired = true
	if sourceForPhone(info, 41, v6, now).IsValid() {
		t.Fatal("expired phone")
	}
}
