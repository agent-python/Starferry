package main

import (
	"context"
	"errors"
	"net/netip"
	"testing"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

func TestActiveRoutes(t *testing.T) {
	var p activePaths
	a := watchedNode{key: key.NewNode().Public(), address: netip.MustParseAddr("100.75.2.253")}
	detach := p.track(a)
	second := p.track(a)
	if len(p.list()) != 1 {
		t.Fatal("expected coalesced streams")
	}
	detach()
	if len(p.list()) != 1 {
		t.Fatal("dropped live peer after closing one socket")
	}
	second()
	if len(p.list()) > 0 {
		t.Fatal("stale peer")
	}
	s := &ipnstate.PeerStatus{UserID: 12, PublicKey: a.key, Active: true, TailscaleIPs: []netip.Addr{a.address}, Relay: "local"}
	if routeKind(s, a, 12) != "derp" {
		t.Fatal("relay")
	}
	s.PeerRelay = "192.0.2.1:4488"
	if routeKind(s, a, 12) != "peer" {
		t.Fatal("peer relay")
	}
	s.CurAddr = "192.0.2.5:5678"
	if routeKind(s, a, 12) != "direct" {
		t.Fatal("direct")
	}
	if routeKind(s, a, 13) != "unknown" || routeKind(nil, a, 12) != "unknown" {
		t.Fatal("unrelated peer")
	}
	other := a
	other.key = key.NewNode().Public()
	if routeKind(s, other, 12) != "unknown" {
		t.Fatal("wrong identity")
	}
	s.Active = false
	if routeKind(s, a, 12) != "unknown" {
		t.Fatal("stale observation")
	}
}

func TestAuthStates(t *testing.T) {
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	status := &ipnstate.Status{BackendState: ipn.NeedsLogin.String(), AuthURL: "https://example.invalid/a/abcd"}
	read := func(context.Context) (*ipnstate.Status, error) { return status, nil }
	if err := awaitLogin(ctx, read, func(event) error { t.Fatal("should not send"); return nil }); !errors.Is(err, errOffline) {
		t.Fatal("invalid URL not blocked")
	}
	status.BackendState = ipn.NeedsMachineAuth.String()
	count := 0
	err := awaitLogin(ctx, read, func(e event) error {
		if e.Type != "approval" || e.URL != "" {
			t.Fatal("stale URL emitted")
		}
		stop()
		count++
		return nil
	})
	if !errors.Is(err, context.Canceled) || count != 1 {
		t.Fatal("missing approval or ignored cancellation")
	}
}
