package main

import (
	"context"
	"net/netip"
	"sync"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

// Only allow the desktop's original running node to serve. While its
// identity is incomplete, no old or new connection can carry user data.
// This proof is per launch, never saved and never sent to the desktop.
type hostProof struct {
	address netip.Addr
	owner   tailcfg.UserID
	public  key.NodePublic
	node    tailcfg.StableNodeID
	domain  string
}

type hostPhase byte

const (
	hostRejected hostPhase = iota
	hostChecking
	hostReady
)

func bindHost(s *ipnstate.Status, domain string) hostProof {
	if s == nil || s.Self == nil {
		return hostProof{}
	}
	return hostProof{assigned(s), s.Self.UserID, s.Self.PublicKey, s.Self.ID, domain}
}

func (h hostProof) phase(s *ipnstate.Status, now time.Time) hostPhase {
	if !h.address.IsValid() || h.owner == 0 || h.public.IsZero() {
		return hostRejected
	}
	if s == nil {
		return hostChecking
	}
	starting := s.BackendState == ipn.Starting.String()
	if !starting && s.BackendState != ipn.Running.String() {
		return hostRejected
	}
	if starting && s.AuthURL != "" {
		return hostRejected
	}
	found := false
	for _, a := range s.TailscaleIPs {
		if mesh.Contains(a) {
			if a != h.address {
				return hostRejected
			}
			found = true
		}
	}
	if s.Self == nil {
		return hostChecking
	}
	n := s.Self
	if n.Expired || (n.KeyExpiry != nil && !n.KeyExpiry.IsZero() && !n.KeyExpiry.After(now)) ||
		(n.UserID != 0 && n.UserID != h.owner) || (!n.PublicKey.IsZero() && n.PublicKey != h.public) ||
		(h.node != "" && n.ID != "" && n.ID != h.node) {
		return hostRejected
	}
	if h.domain != "" {
		name := browserDomain(s)
		if name != h.domain {
			if starting && name == "" && (n.DNSName == "" || s.CurrentTailnet == nil) {
				return hostChecking
			}
			return hostRejected
		}
	}
	if starting || !found || n.UserID == 0 || n.PublicKey.IsZero() || (h.node != "" && n.ID == "") {
		return hostChecking
	}
	return hostReady
}

// Each verified interval owns its own cancellation context. A connection
// accepted during revalidation gets no WhoIs check, local listener or
// desktop ticket until verification finishes. All old contexts stay dead.
type hostGate struct {
	mu      sync.Mutex
	live    context.Context
	cancel  context.CancelFunc
	changed chan struct{}
}

func newHostGate(ctx context.Context) *hostGate {
	live, cancel := context.WithCancel(ctx)
	return &hostGate{live: live, cancel: cancel}
}
func (g *hostGate) pause() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.changed == nil {
		g.changed = make(chan struct{})
		g.cancel()
	}
}
func (g *hostGate) resume(ctx context.Context) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.changed == nil || ctx.Err() != nil {
		return
	}
	g.live, g.cancel = context.WithCancel(ctx)
	close(g.changed)
	g.changed = nil
}
func (g *hostGate) verified(ctx context.Context) (context.Context, bool) {
	for {
		g.mu.Lock()
		next, live := g.changed, g.live
		g.mu.Unlock()
		if next == nil {
			return live, ctx.Err() == nil && live.Err() == nil
		}
		select {
		case <-ctx.Done():
			return nil, false
		case <-next:
		}
	}
}

const hostGrace = 15 * time.Second

type checkHost func(context.Context) (*ipnstate.Status, error)
type hostMonitor struct {
	gate  *hostGate
	proof hostProof
	until time.Time
}

func (m *hostMonitor) update(ctx context.Context, s *ipnstate.Status, now time.Time, send sender) bool {
	if ctx.Err() != nil {
		return false
	}
	phase := m.proof.phase(s, now)
	if phase == hostRejected || (!m.until.IsZero() && !now.Before(m.until)) {
		m.gate.pause()
		issue := "timeout"
		if phase == hostRejected {
			issue = "identity"
		}
		_ = send(event{Type: "rejected", Issue: issue})
		return false
	}
	if phase == hostChecking {
		if m.until.IsZero() {
			m.gate.pause()
			m.until = now.Add(hostGrace)
			if send(event{Type: "rechecking"}) != nil {
				return false
			}
		}
	} else if !m.until.IsZero() {
		if send(event{Type: "confirmed"}) != nil {
			return false
		}
		m.until = time.Time{}
		m.gate.resume(ctx)
	}
	return true
}
func (m *hostMonitor) run(ctx context.Context, check checkHost, send sender) {
	for {
		wait := 5 * time.Second
		if !m.until.IsZero() {
			wait = min(750*time.Millisecond, time.Until(m.until))
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		budget := 7 * time.Second
		if !m.until.IsZero() {
			budget = min(budget, time.Until(m.until))
		}
		inspectCtx, cancel := context.WithTimeout(ctx, budget)
		s, err := check(inspectCtx)
		cancel()
		if err != nil {
			s = nil
		}
		if !m.update(ctx, s, time.Now(), send) {
			return
		}
	}
}
