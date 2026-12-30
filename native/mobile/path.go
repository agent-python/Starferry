package main

import (
	"context"
	"net/netip"
	"slices"
	"sync"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

// Track only sockets accepted after WhoIs. Never send physical endpoints,
// DERP locations, peer names, other nodes, or account details to the desktop.
type watchedNode struct {
	address netip.Addr
	key     key.NodePublic
}

type activePaths struct {
	mu   sync.Mutex
	open map[watchedNode]int
}

func (p *activePaths) track(n watchedNode) func() {
	p.mu.Lock()
	if p.open == nil {
		p.open = make(map[watchedNode]int)
	}
	p.open[n]++
	p.mu.Unlock()
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.open[n] <= 1 {
			delete(p.open, n)
		} else {
			p.open[n]--
		}
	}
}
func (p *activePaths) list() []watchedNode {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]watchedNode, 0, len(p.open))
	for n := range p.open {
		out = append(out, n)
	}
	return out
}

func routeKind(s *ipnstate.PeerStatus, n watchedNode, owner tailcfg.UserID) string {
	if s == nil || !s.Active || owner == 0 || s.UserID != owner || s.PublicKey != n.key || n.key.IsZero() || !slices.Contains(s.TailscaleIPs, n.address) {
		return "unknown"
	}
	switch {
	case s.CurAddr != "":
		return "direct"
	case s.PeerRelay != "":
		return "peer"
	case s.Relay != "":
		return "derp"
	default:
		return "unknown"
	}
}

func (p *activePaths) inspect(ctx context.Context, lc *local.Client, owner tailcfg.UserID, send sender) (*ipnstate.Status, error) {
	nodes := p.list()
	if len(nodes) == 0 {
		return inspect(ctx, lc)
	}
	check, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	state, err := lc.Status(check)
	if err != nil || state == nil {
		// Path reporting is optional. Never interrupt a valid session merely
		// because detailed status could not be fetched.
		for _, n := range nodes {
			_ = send(event{Type: "path", Address: n.address.String(), Path: "unknown"})
		}
		return inspect(ctx, lc)
	}
	if state.Self != nil && state.Self.UserID == owner {
		for _, n := range nodes {
			kind := routeKind(state.Peer[n.key], n, owner)
			if err = send(event{Type: "path", Address: n.address.String(), Path: kind}); err != nil {
				return nil, err
			}
		}
	}
	return state, nil
}
