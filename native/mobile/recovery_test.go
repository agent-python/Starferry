package main

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"testing"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

func sampleProof() *ipnstate.Status {
	state := testStatusForGuard()
	state.BackendState = ipn.Running.String()
	state.TailscaleIPs = []netip.Addr{netip.MustParseAddr("100.100.72.11")}
	state.Self.ID = "n-shared-node"
	state.Self.UserID = 27
	state.Self.PublicKey = key.NewNode().Public()
	return state
}
func testStatusForGuard() *ipnstate.Status {
	return &ipnstate.Status{Self: &ipnstate.PeerStatus{DNSName: "home.sample.ts.net."}, CertDomains: []string{"home.sample.ts.net"}, CurrentTailnet: &ipnstate.TailnetStatus{MagicDNSEnabled: true}}
}
func TestRecheckingSameHost(t *testing.T) {
	s := sampleProof()
	const domain = "home.sample.ts.net"

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	gate := newHostGate(ctx)
	m := hostMonitor{gate: gate, proof: bindHost(s, domain)}
	before, ok := gate.verified(ctx)
	if !ok {
		t.Fatal("initial interval closed")
	}
	var events []string
	send := func(e event) error { events = append(events, e.Type+e.Issue); return nil }
	now := time.Now()
	if !m.update(ctx, s, now, send) || len(events) > 0 {
		t.Fatal("healthy sample should keep the connection")
	}
	s.BackendState = ipn.Starting.String()
	if !m.update(ctx, s, now, send) {
		t.Fatal("temporary startup should keep host sharing available")
	}
	if before.Err() == nil {
		t.Fatal("previous socket context is still live")
	}
	if !m.update(ctx, nil, now.Add(7*time.Second), send) || !m.until.Equal(now.Add(hostGrace)) {
		t.Fatal("rechecks must never extend grace")
	}
	noWait, stop := context.WithCancel(ctx)
	stop()
	if _, ok := gate.verified(noWait); ok {
		t.Fatal("new peer should not pass during validation")
	}
	next := make(chan context.Context, 1)
	go func() {
		live, allowed := gate.verified(ctx)
		if !allowed {
			live = nil
		}
		next <- live
	}()
	select {
	case <-next:
		t.Fatal("new peer let through early")
	case <-time.After(10 * time.Millisecond):
	}
	s.BackendState = ipn.Running.String()
	if !m.update(ctx, s, now.Add(hostGrace-time.Nanosecond), send) {
		t.Fatal("same host was denied")
	}
	if !slices.Equal(events, []string{"rechecking", "confirmed"}) {
		t.Fatal(events)
	}
	select {
	case current := <-next:
		if current == nil || current.Err() != nil || before.Err() == nil || !m.until.IsZero() {
			t.Fatal("context reused or cancelled on recovery")
		}
		cancel()
		if current.Err() == nil {
			t.Fatal("host shutdown did not revoke sessions")
		}
	case <-time.After(time.Second):
		t.Fatal("revalidation stuck")
	}
}
func TestMonitorTerminalConditions(t *testing.T) {
	now := time.Now()
	expired := now.Add(-time.Second)
	for _, caseName := range []string{"address", "owner", "node", "key", "name", "dns", "expired", "clock", "unknown", "approval", "logout", "login", "stopped", "timeout", "missing", "auth"} {
		t.Run(caseName, func(t *testing.T) {
			s := sampleProof()
			ctx := t.Context()
			gate := newHostGate(ctx)
			m := hostMonitor{gate: gate, proof: bindHost(s, "home.sample.ts.net")}
			old, _ := gate.verified(ctx)
			eventType := ""
			send := func(e event) error { eventType = e.Type + e.Issue; return nil }
			if !m.update(ctx, nil, now, send) || eventType != "rechecking" || old.Err() == nil {
				t.Fatal("missing status is not safe")
			}
			after := now.Add(time.Second)
			issue := "identity"
			switch caseName {
			case "address":
				s.TailscaleIPs[0] = netip.MustParseAddr("100.96.92.21")
			case "owner":
				s.Self.UserID++
			case "node":
				s.Self.ID += "x"
			case "key":
				s.Self.PublicKey = key.NewNode().Public()
			case "name":
				s.Self.DNSName = "other.sample.ts.net."
				s.CertDomains = []string{"other.sample.ts.net"}
			case "dns":
				s.CurrentTailnet.MagicDNSEnabled = false
			case "expired":
				s.Self.Expired = true
			case "clock":
				s.Self.KeyExpiry = &expired
			case "unknown":
				s.BackendState = "Other"
			case "approval":
				s.BackendState = ipn.NeedsMachineAuth.String()
			case "logout":
				s.BackendState = ipn.NeedsLogin.String()
			case "login":
				s.BackendState = ipn.Starting.String()
				s.AuthURL = "https://login.invalid/"
			case "stopped":
				s.BackendState = ipn.Stopped.String()
			case "timeout":
				after = now.Add(hostGrace)
				issue = "timeout"
			case "missing":
				s = nil
				after = now.Add(2 * hostGrace)
				issue = "timeout"
			case "auth":
				s.Self.UserID++
				s.BackendState = ipn.Starting.String()
			}
			if m.update(ctx, s, after, send) || eventType != "rejected"+issue {
				t.Fatalf("unexpected authorization %q", eventType)
			}
		})
	}
}
func TestMonitorMissingData(t *testing.T) {
	now := time.Now()
	for _, part := range []string{"self", "address", "id", "key", "user", "starting"} {
		s := sampleProof()
		h := bindHost(s, "")
		switch part {
		case "self":
			s.Self = nil
		case "address":
			s.TailscaleIPs = nil
		case "id":
			s.Self.ID = ""
		case "key":
			s.Self.PublicKey = key.NodePublic{}
		case "user":
			s.Self.UserID = 0
		case "starting":
			s.BackendState = ipn.Starting.String()
		}
		if h.phase(s, now) != hostChecking {
			t.Fatal(part)
		}
	}
}
func TestMonitorShutdown(t *testing.T) {
	for _, fail := range []bool{true, false} {
		s := sampleProof()
		ctx, cancel := context.WithCancel(t.Context())
		g := newHostGate(ctx)
		state := hostMonitor{gate: g, proof: bindHost(s, "")}
		now := time.Now()
		if !state.update(ctx, nil, now, func(event) error { return nil }) {
			t.Fatal("pause")
		}
		if !fail {
			cancel()
		}
		if state.update(ctx, s, now, func(event) error { return errors.New("desktop closed") }) {
			t.Fatal("reopened on failure")
		}
		cancel()
		if _, ok := g.verified(ctx); ok {
			t.Fatal("after shutdown")
		}
	}
}
