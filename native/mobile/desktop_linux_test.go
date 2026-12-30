//go:build mobilelab && linux

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crypto/sha256"
	"encoding/hex"
	"encoding/pem"
	"net/netip"
	"tailscale.com/client/local"
	"tailscale.com/derp/derpserver"
	"tailscale.com/envknob"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/ipn/store/mem"
	"tailscale.com/net/netns"
	"tailscale.com/net/tsaddr"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

// This entry is compiled only into the Linux test executable, never shipped
// in StarMobile. The Linux guest binds a dummy private address to loopback and
// provides its own controller, relay and client. No Internet or account needed.
func TestMain(m *testing.M) {
	if len(os.Args) != 2 || os.Args[1] != "--share" {
		os.Exit(m.Run())
	}
	name, _ := os.Hostname()
	if name != "starferry-test-only" || os.Getuid() != 1000 {
		os.Exit(2)
	}
	if _, err := os.Stat("/run/user/1000/guard-up"); err != nil {
		os.Exit(2)
	}
	lo, err := net.InterfaceByName("lo")
	if err != nil {
		os.Exit(2)
	}
	local := false
	addrs, _ := lo.Addrs()
	for _, a := range addrs {
		if a.String() == "100.64.0.1/32" {
			local = true
		}
	}
	if !local {
		os.Exit(2)
	}
	netns.SetEnabled(false)
	envknob.Setenv("TS_DEBUG_NEVER_DIRECT_UDP", "true")
	if err := startPrivate(os.Stdin, os.Stdout, desktopNetwork); err != nil {
		os.Exit(3)
	}
	os.Exit(0)
}
func desktopNetwork(ctx context.Context, srv *tsnet.Server, send sender, browser *browserRequest) error {
	relay := derpserver.New(key.NewNode(), logger.Discard)
	defer relay.Close()
	httpRelay := httptest.NewTLSServer(derpserver.Handler(relay))
	defer httpRelay.Close()
	port := httpRelay.Listener.Addr().(*net.TCPAddr).Port
	node := &tailcfg.DERPNode{Name: "test", RegionID: 1, HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none", STUNPort: -1, DERPPort: port, InsecureForTests: true}
	dm := &tailcfg.DERPMap{Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: {RegionID: 1, RegionCode: "local", Nodes: []*tailcfg.DERPNode{node}}}}
	control := &testcontrol.Server{DERPMap: dm, DNSConfig: &tailcfg.DNSConfig{Proxied: true}, MagicDNSDomain: "starferry.test", AllNodesSameUser: true, Logf: logger.Discard}
	var provider siteProvider
	if browser != nil {
		control.MagicDNSDomain = "citrus.ts.net"
		provider = func(ctx context.Context, store ipn.StateStore, lc *local.Client, st *ipnstate.Status, send sender) (siteIdentity, string) {
			// In the isolated desktop lab the name is assigned by testcontrol.
			// Never issue a public certificate or contact a public CA from tests.
			d := newDirectory(testName)
			if browserDomain(st) != testName {
				return siteIdentity{}, "dns"
			}
			output, reason := browser.prepare(ctx, store, st, send, d.client(), d.roots, d.publish, func() bool { return true })
			if reason == "" {
				leaf, _ := pem.Decode([]byte(output.certificate))
				if leaf == nil {
					return siteIdentity{}, "trust"
				}
				sum := sha256.Sum256(leaf.Bytes)
				if os.WriteFile("/run/user/1000/star-site.sha256", []byte(hex.EncodeToString(sum[:])), 0600) != nil {
					return siteIdentity{}, "storage"
				}
			}
			return output, reason
		}
	}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	defer control.HTTPTestServer.Close()
	srv.ControlURL = control.HTTPTestServer.URL
	phone := &tsnet.Server{Dir: filepath.Join(srv.Dir, "mobile"), Hostname: "phone", ControlURL: srv.ControlURL, Store: new(mem.Store), Ephemeral: true, UserLogf: logger.Discard}
	defer phone.Close()
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				var stats struct {
					Bytes int64 `json:"bytes_sent"`
				}
				if json.Unmarshal([]byte(relay.ExpVar(false).String()), &stats) == nil {
					_ = os.WriteFile("/run/user/1000/relay-count", []byte(fmt.Sprint(stats.Bytes)), 0600)
				}
			}
		}
	}()
	return startGuardedNode(ctx, srv, func(e event) error {
		if e.Type == "online" {
			if e.Address != "100.64.0.1" {
				return errOffline
			}
			if _, err := phone.Up(ctx); err != nil {
				return err
			}
			ln, err := net.Listen("tcp4", "100.64.0.1:43826")
			if err != nil {
				return err
			}
			context.AfterFunc(ctx, func() { ln.Close() })
			go func() {
				for {
					client, err := ln.Accept()
					if err != nil {
						return
					}
					go func() {
						defer client.Close()
						destination := "100.64.0.1:43826"
						if browser != nil {
							v6 := tsaddr.Tailscale4To6(netip.MustParseAddr("100.64.0.1"))
							destination = net.JoinHostPort(v6.String(), "43826")
						}
						peer, err := phone.Dial(ctx, "tcp", destination)
						if err != nil {
							return
						}
						defer peer.Close()
						joined := make(chan bool, 2)
						go func() { io.Copy(peer, client); joined <- true }()
						go func() { io.Copy(client, peer); joined <- true }()
						select {
						case <-joined:
						case <-ctx.Done():
						}
					}()
				}
			}()
		}
		return send(e)
	}, provider, fixtureHostStatus)
}

// Only in the isolated test binary, exercise the same pause/verify machinery
// as the desktop, leaving the real private sockets, TLS and DERP relay running.
func fixtureHostStatus(paths *activePaths, ctx context.Context, lc *local.Client, owner tailcfg.UserID, send sender) (*ipnstate.Status, error) {
	state, err := paths.inspect(ctx, lc, owner, send)
	if err == nil && state != nil {
		if _, e := os.Stat("/run/user/1000/network-changing"); e == nil {
			view := *state
			view.BackendState = ipn.Starting.String()
			view.AuthURL = ""
			return &view, nil
		}
	}
	return state, err
}
