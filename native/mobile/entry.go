package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/net/tsaddr"
	"tailscale.com/tailcfg"
)

const privatePort = 43826

var mesh = netip.MustParsePrefix("100.64.0.0/10")

type identify func(context.Context, string) (*apitype.WhoIsResponse, error)

func phoneAddress(from netip.Addr) bool {
	return from.Zone() == "" && (mesh.Contains(from) || (tsaddr.TailscaleULARange().Contains(from) && !tsaddr.TailscaleViaRange().Contains(from)))
}
func allowed(w *apitype.WhoIsResponse, owner tailcfg.UserID, from netip.Addr, now time.Time) bool {
	if owner == 0 || !phoneAddress(from) || w == nil || w.Node == nil || w.UserProfile == nil {
		return false
	}
	n := w.Node
	if n.User != owner || w.UserProfile.ID != owner || len(n.Tags) != 0 || n.Sharer != 0 || n.UnsignedPeerAPIOnly || n.Expired ||
		(!n.KeyExpiry.IsZero() && !n.KeyExpiry.After(now)) {
		return false
	}
	// Do not accept traffic routed through a subnet router or a shared node.
	for _, p := range n.Addresses {
		if p.Addr() == from && p.Bits() == from.BitLen() {
			return true
		}
	}
	return false
}

// Bind both address families to the same approved device. For a v6
// connection, the source identity is the unique v4 /32 on this very
// same WhoIs node. Routes and addresses guessed from v6 bits never count.
func sourceForPhone(peer *apitype.WhoIsResponse, owner tailcfg.UserID, from netip.Addr, now time.Time) netip.Addr {
	if !allowed(peer, owner, from, now) {
		return netip.Addr{}
	}
	if from.Is4() {
		return from
	}
	var source netip.Addr
	for _, ip := range peer.Node.Addresses {
		if ip.Bits() != 32 || !mesh.Contains(ip.Addr()) {
			continue
		}
		if source.IsValid() && source != ip.Addr() {
			return netip.Addr{}
		}
		source = ip.Addr()
	}
	return source
}

// No local destination address or port can be requested. Each incoming connection
// is offered once to the parent, on a fresh, loopback-only socket with a random
// capability sent over stdout. Only the parent runs the Starferry HTTPS/TURN parser.
func deliver(ctx context.Context, remote net.Conn, source netip.Addr, send sender) {
	defer remote.Close()
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return
	}
	defer ln.Close()
	end := context.AfterFunc(ctx, func() { ln.Close(); remote.Close() })
	defer end()
	var nonce [32]byte
	rand.Read(nonce[:])
	deadline := time.Now().Add(5 * time.Second)
	ln.SetDeadline(deadline)
	if send(event{Type: "client", Address: source.String(), Port: ln.Addr().(*net.TCPAddr).Port, Ticket: bytes.Clone(nonce[:])}) != nil {
		return
	}
	local, err := ln.AcceptTCP()
	if err != nil {
		return
	}
	ln.Close()
	defer local.Close()
	closeLocal := context.AfterFunc(ctx, func() { local.Close() })
	defer closeLocal()
	local.SetReadDeadline(deadline)
	var proof [32]byte
	if _, err = io.ReadFull(local, proof[:]); err != nil || subtle.ConstantTimeCompare(nonce[:], proof[:]) != 1 {
		return
	}
	local.SetReadDeadline(time.Time{})
	local.SetNoDelay(true)
	done := make(chan struct{}, 2)
	pipe := func(to, from net.Conn) {
		_, _ = io.Copy(to, from)
		done <- struct{}{}
	}
	go pipe(local, remote)
	go pipe(remote, local)
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func servePeers(ctx context.Context, listener net.Listener, owner tailcfg.UserID, whois identify, send sender, paths *activePaths, gate *hostGate) error {
	ctx, cancelPeers := context.WithCancel(ctx)
	var peers sync.WaitGroup
	defer peers.Wait()
	defer cancelPeers()
	defer listener.Close()
	stop := context.AfterFunc(ctx, func() { listener.Close() })
	defer stop()
	slots := make(chan struct{}, 40)
	for {
		conn, err := listener.Accept()
		if err != nil {
			return err
		}
		select {
		case slots <- struct{}{}:
		default:
			conn.Close()
			continue
		}
		peers.Go(func() {
			defer func() { <-slots }()
			defer conn.Close()
			remote, err := netip.ParseAddrPort(conn.RemoteAddr().String())
			if err != nil || !phoneAddress(remote.Addr()) {
				return
			}
			verified, ok := gate.verified(ctx)
			if !ok {
				return
			}
			stream, closeStream := context.WithCancel(verified)
			defer closeStream()
			defer context.AfterFunc(ctx, closeStream)()
			check, cancel := context.WithTimeout(stream, 4*time.Second)
			peer, err := whois(check, remote.String())
			cancel()
			if err != nil {
				return
			}
			source := sourceForPhone(peer, owner, remote.Addr(), time.Now())
			if !source.IsValid() || stream.Err() != nil {
				return
			}
			defer paths.track(watchedNode{address: source, key: peer.Node.Key})()
			deliver(stream, conn, source, send)
		})
	}
}
