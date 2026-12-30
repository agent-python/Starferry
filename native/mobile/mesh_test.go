//go:build mobilelab

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"tailscale.com/derp/derpserver"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/ipn/store/mem"
	"tailscale.com/net/netns"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

// Run in a disposable no-NIC VM. All identities and the coordinator, DERP and
// relay services are temporary, on loopback. No Tailscale account is used.
func TestPrivateMesh(t *testing.T) {
	if os.Getenv("STARFERRY_ISOLATED_MESH_TEST") != "1" {
		t.Skip("requires isolated VM")
	}
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	for _, mode := range []bool{true, false} {
		name := "same-owner"
		if !mode {
			name = "different-owner"
		}
		t.Run(name, func(t *testing.T) { privateMesh(t, mode) })
	}
}
func privateMesh(t *testing.T, same bool) {
	ctx, stop := context.WithTimeout(t.Context(), 100*time.Second)
	defer stop()
	relay := derpserver.New(key.NewNode(), logger.Discard)
	defer relay.Close()
	httpRelay := httptest.NewTLSServer(derpserver.Handler(relay))
	defer httpRelay.Close()
	port := httpRelay.Listener.Addr().(*net.TCPAddr).Port
	node := &tailcfg.DERPNode{Name: "test", RegionID: 1, HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none", STUNPort: -1, DERPPort: port, InsecureForTests: true}
	dm := &tailcfg.DERPMap{Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: {RegionID: 1, RegionCode: "local", Nodes: []*tailcfg.DERPNode{node}}}}
	control := &testcontrol.Server{
		DERPMap: dm, DNSConfig: &tailcfg.DNSConfig{Proxied: true},
		MagicDNSDomain: "starferry.test", AllNodesSameUser: same, Logf: logger.Discard,
	}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	defer control.HTTPTestServer.Close()
	base := control.HTTPTestServer.URL
	state, err := newStore(nil, func(b []byte) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	server := &tsnet.Server{Dir: t.TempDir(), Hostname: "starferry", ControlURL: base, Store: state, UserLogf: logger.Discard}
	phone := &tsnet.Server{Dir: t.TempDir(), Hostname: "mobile", ControlURL: base, Store: new(mem.Store), Ephemeral: true, UserLogf: logger.Discard}
	defer phone.Close()
	events := make(chan event, 20)
	ended := make(chan error, 1)
	go func() { ended <- runNode(ctx, server, func(e event) error { events <- e; return nil }, nil) }()
	var address string
	select {
	case e := <-events:
		if e.Type != "online" {
			t.Fatal("unexpected state", e.Type)
		}
		address = e.Address
	case err := <-ended:
		t.Fatal("node error", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	t.Log("private listener started")
	peer, err := phone.Up(ctx)
	if err != nil {
		t.Fatal("phone", err)
	}
	if !assigned(peer).IsValid() {
		t.Fatal("no phone address")
	}
	t.Log("two separate tsnet identities active")
	time.Sleep(1800 * time.Millisecond)
	remote, err := phone.Dial(ctx, "tcp", net.JoinHostPort(address, fmt.Sprint(privatePort)))
	if err != nil {
		t.Fatal("phone connection", err)
	}
	defer remote.Close()
	if !same {
		remote.SetDeadline(time.Now().Add(5 * time.Second))
		_, _ = remote.Write([]byte("test"))
		var b [1]byte
		if _, err = remote.Read(b[:]); err == nil {
			t.Fatal("unexpected data")
		}
		if ne, ok := err.(net.Error); ok && ne.Timeout() {
			t.Fatal("cross-owner connection remained open")
		}
		select {
		case e := <-events:
			t.Fatal("cross-owner reached desktop", e.Type)
		default:
		}
		t.Log("rejected another owner before desktop dispatch")
	} else {
		var e event
		select {
		case e = <-events:
			if e.Type != "client" || e.Address != assigned(peer).String() || len(e.Ticket) != 32 {
				t.Fatal("wrong client")
			}
		case <-time.After(9 * time.Second):
			t.Fatal("desktop never received its private socket")
		}
		desk, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", e.Port), 4*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer desk.Close()
		if _, err = desk.Write(e.Ticket); err != nil {
			t.Fatal(err)
		}
		for _, way := range [][2]net.Conn{{remote, desk}, {desk, remote}} {
			b := make([]byte, 128*1024+119)
			rand.Read(b)
			got := make([]byte, len(b))
			until := time.Now().Add(25 * time.Second)
			way[0].SetWriteDeadline(until)
			way[1].SetReadDeadline(until)
			written := make(chan error, 1)
			go func() { _, e := way[0].Write(b); written <- e }()
			if _, err = io.ReadFull(way[1], got); err != nil {
				t.Fatal(err)
			}
			if err = <-written; err != nil || !bytes.Equal(b, got) {
				t.Fatal("private bytes differ")
			}
		}
		var metrics struct {
			BytesSent int64 `json:"bytes_sent"`
		}
		if json.Unmarshal([]byte(relay.ExpVar(false).String()), &metrics) != nil {
			t.Fatal("relay telemetry")
		}
		if os.Getenv("TS_DEBUG_NEVER_DIRECT_UDP") == "true" && metrics.BytesSent < 2*128*1024 {
			t.Fatal("insufficient forwarded bytes", metrics.BytesSent)
		}
		t.Logf("same-owner private path preserved both byte streams, %d relay bytes", metrics.BytesSent)
		if os.Getenv("TS_DEBUG_NEVER_DIRECT_UDP") == "true" {
			deadline := time.After(16 * time.Second)
			for {
				select {
				case ev := <-events:
					if ev.Type != "path" || ev.Address != assigned(peer).String() {
						t.Fatal("unexpected route event", ev.Type)
					}
					if ev.Path == "unknown" {
						continue
					}
					if ev.Path != "derp" {
						t.Fatal("reported path does not match relay")
					}
					t.Log("confirmed DERP route from peer status")
				case <-deadline:
					t.Fatal("missing route report")
				}
				break
			}
		}
	}
	stop()
	select {
	case <-ended:
	case <-time.After(7 * time.Second):
		stack := make([]byte, 2<<20)
		size := runtime.Stack(stack, true)
		for _, block := range strings.Split(string(stack[:size]), "\n\n") {
			if !strings.Contains(block, "starferry.local/mobile.runNode") {
				continue
			}
			for _, l := range strings.Split(block, "\n") {
				if !strings.HasPrefix(l, "\t") {
					t.Log(strings.Split(l, "(0x")[0])
				}
			}
		}
		t.Fatal("listener did not shut down")
	}
}
func TestPrivateMeshAccount(t *testing.T) {
	if os.Getenv("STARFERRY_ISOLATED_MESH_TEST") != "1" {
		t.Skip("requires isolated VM")
	}
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	relay := derpserver.New(key.NewNode(), logger.Discard)
	defer relay.Close()
	relayHTTP := httptest.NewTLSServer(derpserver.Handler(relay))
	defer relayHTTP.Close()
	d := &tailcfg.DERPNode{Name: "local", RegionID: 1, HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none", STUNPort: -1, DERPPort: relayHTTP.Listener.Addr().(*net.TCPAddr).Port, InsecureForTests: true}
	dm := &tailcfg.DERPMap{Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: {RegionID: 1, RegionCode: "local", Nodes: []*tailcfg.DERPNode{d}}}}
	ctl := &testcontrol.Server{RequireAuth: true, RequireMachineAuth: true, DERPMap: dm, DNSConfig: &tailcfg.DNSConfig{Proxied: true}, MagicDNSDomain: "auth.test", AllNodesSameUser: true, Logf: logger.Discard}
	ctl.HTTPTestServer = httptest.NewServer(ctl)
	defer ctl.HTTPTestServer.Close()
	base := ctl.HTTPTestServer.URL
	var mu sync.Mutex
	var snapshot []byte
	store, err := newStore(nil, func(b []byte) error { mu.Lock(); snapshot = bytes.Clone(b); mu.Unlock(); return nil })
	if err != nil {
		t.Fatal(err)
	}
	server := &tsnet.Server{Dir: t.TempDir(), Hostname: "starferry", ControlURL: base, Store: store, UserLogf: logger.Discard}
	lc, err := server.LocalClient()
	if err != nil {
		t.Fatal(err)
	}
	var raw string
	var events []string
	var prior string
	// Only this isolated test replaces the local auth path shape. No browser
	// or real sign-in URL is ever opened by these tests.
	err = awaitLogin(ctx, func(c context.Context) (*ipnstate.Status, error) {
		s, err := inspect(c, lc)
		if err != nil || s == nil {
			return s, err
		}
		if prior != s.BackendState {
			t.Log("account stage", s.BackendState)
			prior = s.BackendState
		}
		if strings.HasPrefix(s.AuthURL, base+"/auth/") {
			raw = s.AuthURL
			s.AuthURL = "https://login.tailscale.com/a/" + strings.TrimPrefix(raw, base+"/auth/")
		}
		return s, nil
	}, func(e event) error {
		events = append(events, e.Type)
		switch e.Type {
		case "login":
			if !login.MatchString(e.URL) || raw == "" || !ctl.CompleteAuth(raw) {
				t.Fatal("failed to complete local authorization")
			}
		case "approval":
			nodes := ctl.AllNodes()
			if e.URL != "" || len(nodes) != 1 || !ctl.CompleteDeviceApproval(base, base+"/admin", &nodes[0].Key) {
				t.Fatal("failed to approve local device")
			}
		default:
			t.Fatal("unexpected auth event", e.Type)
		}
		return nil
	})
	if err != nil {
		t.Fatal("authorize", err)
	}
	if strings.Join(events, ",") != "login,approval" {
		t.Fatal("unexpected login sequence", events)
	}
	st, err := server.Up(ctx)
	if err != nil || !assigned(st).IsValid() {
		t.Fatal("missing private address after approval", err)
	}
	address := assigned(st)
	owner := st.Self.UserID
	machine := st.Self.PublicKey
	if err = server.Close(); err != nil {
		t.Fatal("close", err)
	}
	mu.Lock()
	saved := bytes.Clone(snapshot)
	mu.Unlock()
	if len(saved) == 0 {
		t.Fatal("empty snapshot")
	}
	restored, err := newStore(saved, func([]byte) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	later := &tsnet.Server{Dir: t.TempDir(), Hostname: "starferry", ControlURL: base, Store: restored, UserLogf: logger.Discard}
	defer later.Close()
	after, err := later.Up(ctx)
	if err != nil || assigned(after) != address || after.Self.UserID != owner || machine != after.Self.PublicKey {
		t.Fatal("identity did not survive restart", err)
	}
	t.Log("login and device approval succeeded, restored same identity without a new login")
}
