// StarMobile is a user-started, application-only private listener. It has no
// destination dialer, shell, host networking API, service installer or web API.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/netip"
	"os"
	"regexp"
	"strconv"
	"sync"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

const version = "starferry-mobile/1"

type launch struct {
	Version  string `json:"version"`
	Snapshot []byte `json:"snapshot,omitempty"`
	Browser  bool   `json:"browser,omitempty"`
}
type event struct {
	Type     string `json:"type"`
	URL      string `json:"url,omitempty"`
	Snapshot []byte `json:"snapshot,omitempty"`
	Address  string `json:"address,omitempty"`
	Port     int    `json:"port,omitempty"`
	Ticket   []byte `json:"ticket,omitempty"`
	Domain   string `json:"domain,omitempty"`
	Nonce    string `json:"nonce,omitempty"`
	Terms    string `json:"terms,omitempty"`
	Cert     string `json:"cert,omitempty"`
	Key      string `json:"key,omitempty"`
	Issue    string `json:"issue,omitempty"`
	Path     string `json:"path,omitempty"`
}
type sender func(event) error

var login = regexp.MustCompile(`^https://login\.tailscale\.com/a/[A-Za-z0-9_-]{4,256}$`)
var errOffline = errors.New("private network unavailable")

func run(in io.Reader, out io.Writer) error {
	return startPrivate(in, out, runNode)
}
func startPrivate(in io.Reader, out io.Writer, start func(context.Context, *tsnet.Server, sender, *browserRequest) error) error {
	input := bufio.NewReaderSize(in, 3<<20)
	line, overflow, err := input.ReadLine()
	if err != nil || overflow {
		return errState
	}
	var cfg launch
	if json.Unmarshal(line, &cfg) != nil || cfg.Version != version {
		return errState
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var browser *browserRequest
	if cfg.Browser {
		browser = &browserRequest{confirm: make(chan string, 1)}
	}
	go func() {
		defer cancel()
		if browser != nil {
			response, overflow, err := input.ReadLine()
			if err != nil || overflow || len(response) != 32 {
				return
			}
			browser.confirm <- string(response)
		}
		_, _ = input.ReadByte()
	}()
	var mu sync.Mutex
	enc := json.NewEncoder(out)
	send := func(e event) error {
		mu.Lock()
		defer mu.Unlock()
		err := enc.Encode(e)
		if err != nil {
			cancel()
		}
		return err
	}
	state, err := newStore(cfg.Snapshot, func(b []byte) error { return send(event{Type: "save", Snapshot: b}) })
	if err != nil {
		return err
	}
	root, err := os.MkdirTemp("", "starferry-mobile-")
	if err != nil {
		return err
	}
	defer os.Remove(root) // Only remove the empty, freshly generated scratch directory.
	srv := &tsnet.Server{
		Dir: root, Store: state, Hostname: "starferry",
		UserLogf: func(string, ...any) {},
	}
	return start(ctx, srv, send, browser)
}

func inspect(ctx context.Context, lc *local.Client) (*ipnstate.Status, error) {
	check, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	return lc.StatusWithoutPeers(check)
}
func assigned(st *ipnstate.Status) netip.Addr {
	if st != nil && st.Self != nil && st.Self.UserID != 0 && st.BackendState == ipn.Running.String() {
		for _, a := range st.TailscaleIPs {
			if mesh.Contains(a) {
				return a
			}
		}
	}
	return netip.Addr{}
}
func runNode(ctx context.Context, srv *tsnet.Server, send sender, browser *browserRequest) error {
	if browser == nil {
		return startNode(ctx, srv, send, nil)
	}
	return startNode(ctx, srv, send, browser.identity)
}

type siteProvider func(context.Context, ipn.StateStore, *local.Client, *ipnstate.Status, sender) (siteIdentity, string)

// Only forward structured login events. A machine awaiting approval can
// still have a stale AuthURL, which must never reopen the sign-in link.
func awaitLogin(boot context.Context, status func(context.Context) (*ipnstate.Status, error), send sender) error {
	retry := time.NewTicker(750 * time.Millisecond)
	defer retry.Stop()
	var last string
	for {
		if boot.Err() != nil {
			return boot.Err()
		}
		s, err := status(boot)
		if err == nil && s != nil {
			switch {
			case s.BackendState == ipn.NeedsMachineAuth.String():
				if last != "approval" {
					last = "approval"
					if send(event{Type: "approval"}) != nil {
						return errOffline
					}
				}
			case assigned(s).IsValid():
				return nil
			case s.AuthURL != "" && s.AuthURL != last:
				if !login.MatchString(s.AuthURL) {
					return errOffline
				}
				last = s.AuthURL
				if send(event{Type: "login", URL: last}) != nil {
					return errOffline
				}
			}
		}
		select {
		case <-boot.Done():
			return boot.Err()
		case <-retry.C:
		}
	}
}

type observeHost func(*activePaths, context.Context, *local.Client, tailcfg.UserID, sender) (*ipnstate.Status, error)

func startNode(ctx context.Context, srv *tsnet.Server, send sender, getSite siteProvider) error {
	return startGuardedNode(ctx, srv, send, getSite, (*activePaths).inspect)
}
func startGuardedNode(ctx context.Context, srv *tsnet.Server, send sender, getSite siteProvider, observe observeHost) error {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	lc, err := srv.LocalClient()
	if err != nil {
		return err
	}
	defer srv.Close()
	boot, timeout := context.WithTimeout(ctx, 6*time.Minute)
	defer timeout()
	if err = awaitLogin(boot, func(ctx context.Context) (*ipnstate.Status, error) { return inspect(ctx, lc) }, send); err != nil {
		return err
	}
	st, err := srv.Up(boot)
	if err != nil {
		return err
	}
	addr := assigned(st)
	if !addr.IsValid() {
		return errOffline
	}
	owner := st.Self.UserID
	proof := bindHost(st, "")
	if proof.phase(st, time.Now()) != hostReady {
		return errOffline
	}
	var domain string
	if getSite != nil {
		site, issue := getSite(boot, srv.Store, lc, st, send)
		if issue != "" {
			_ = send(event{Type: "certificateError", Issue: issue})
			return errOffline
		}
		domain = site.name
		proof.domain = domain
		// The user may have waited to agree. Re-check the node and name.
		status, inspectErr := inspect(boot, lc)
		if inspectErr != nil || proof.phase(status, time.Now()) != hostReady {
			return errOffline
		}
		if send(event{Type: "certificateReady", Domain: domain, Cert: site.certificate, Key: site.key}) != nil {
			return errOffline
		}
	}
	endpoint := net.JoinHostPort(addr.String(), strconv.Itoa(privatePort))
	network := "tcp4"
	// MagicDNS can return both A and AAAA records. An unspecified address
	// in tsnet listens on this node's own tailnet IPs only.
	if domain != "" {
		network = "tcp"
		endpoint = net.JoinHostPort("", strconv.Itoa(privatePort))
	}
	listener, err := srv.Listen(network, endpoint)
	if err != nil {
		return err
	}
	defer listener.Close()
	if err = send(event{Type: "online", Address: addr.String()}); err != nil {
		return err
	}
	var paths activePaths
	gate := newHostGate(ctx)
	monitor := hostMonitor{proof: proof, gate: gate}
	go func() {
		defer stop()
		monitor.run(ctx, func(check context.Context) (*ipnstate.Status, error) {
			return observe(&paths, check, lc, owner, send)
		}, send)
	}()
	return servePeers(ctx, listener, owner, lc.WhoIs, send, &paths, gate)
}
func main() {
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	if os.Args[1] == "--verify-package" {
		fmt.Println(version)
		return
	}
	if os.Args[1] != "--share" {
		os.Exit(2)
	}
	log.SetOutput(io.Discard)
	if run(os.Stdin, os.Stdout) != nil {
		os.Exit(3)
	}
}
