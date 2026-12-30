package main

import (
	"context"
	"crypto/tls"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

//go:embed site
var bundle embed.FS

const wireLimit = 96 * 1024
const launchTTL = 10 * time.Minute
const duration = 2 * time.Hour
const deadline = 32 * time.Second

type fields = map[string]any
type scanAdapters = func() []adapter

var assets = regexp.MustCompile(`^(?:index\.html|screen\.(?:html|js)|star(?:-[0-9]+)?\.(?:webmanifest|svg|png)|assets/[A-Za-z0-9_-]+\.(?:js|css|svg|png|woff2))$`)
var types = map[string]string{
	"html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
	"svg": "image/svg+xml", "png": "image/png", "woff2": "font/woff2", "webmanifest": "application/manifest+json",
}

func site(w http.ResponseWriter, req *http.Request, local bool, host string) {
	path := req.URL.Path
	if req.Method != "GET" && req.Method != "HEAD" {
		http.Error(w, "", 405)
		return
	}
	if req.URL.RawPath != "" {
		http.NotFound(w, req)
		return
	}
	var scheme, allow string
	if local {
		scheme = "ws"
		allow = "(self)"
		if path == "/assist" {
			path = "/index.html"
		}
	} else {
		scheme = "wss"
		allow = "()"
		if path == "/" {
			path = "/index.html"
		}
	}
	file := strings.TrimPrefix(path, "/")
	if !assets.MatchString(file) {
		http.NotFound(w, req)
		return
	}
	data, err := bundle.ReadFile("site/" + file)
	if err != nil {
		http.NotFound(w, req)
		return
	}
	policy := "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' " + scheme + "://" + host + "; manifest-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'"
	w.Header().Set("Content-Security-Policy", policy)
	w.Header().Set("Permissions-Policy", "camera=(), geolocation=(), microphone=(self), display-capture="+allow)
	w.Header().Set("Content-Type", types[file[strings.LastIndex(file, ".")+1:]])
	w.WriteHeader(200)
	if req.Method == "GET" {
		_, _ = w.Write(data)
	}
}

func standard(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
}
func server(handler http.HandlerFunc) *http.Server {
	return &http.Server{Handler: handler, MaxHeaderBytes: 16 * 1024, ReadHeaderTimeout: 6 * time.Second, ReadTimeout: 12 * time.Second,
		WriteTimeout: 15 * time.Second, IdleTimeout: 15 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
}
func authorize(req *http.Request, origin string) bool {
	return len(req.Header.Values("Origin")) == 1 && req.Header.Get("Origin") == origin
}
func ws(w http.ResponseWriter, r *http.Request, origin string) *websocket.Conn {
	up := websocket.Upgrader{HandshakeTimeout: 5 * time.Second, CheckOrigin: func(req *http.Request) bool { return authorize(req, origin) }}
	c, err := up.Upgrade(w, r, nil)
	if err != nil {
		return nil
	}
	c.SetReadLimit(wireLimit)
	_ = c.SetReadDeadline(time.Now().Add(12 * time.Second))
	return c
}
func send(c *websocket.Conn, value fields) bool {
	if c == nil {
		return false
	}
	_ = c.SetWriteDeadline(time.Now().Add(1200 * time.Millisecond))
	return c.WriteJSON(value) == nil
}

type localServer struct {
	ctx         context.Context
	cancel      context.CancelFunc
	host, token string
	scan        scanAdapters
	claimed     atomic.Bool
	slots       chan struct{}
}

func serveApp(ctx context.Context, scan scanAdapters, open func(string) error) error {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	child, cancel := context.WithCancel(ctx)
	defer cancel()
	app := &localServer{ctx: child, cancel: cancel, host: listener.Addr().String(), token: randomCode(32), scan: scan, slots: make(chan struct{}, 5)}
	local := server(app.handle)
	timer := time.AfterFunc(launchTTL, func() {
		if app.claimed.CompareAndSwap(false, true) {
			cancel()
		}
	})
	defer timer.Stop()
	done := make(chan error, 1)
	go func() { done <- local.Serve(listener) }()
	defer local.Close()
	if err = open("http://" + app.host + "/assist#ticket=" + app.token); err != nil {
		return err
	}
	select {
	case <-child.Done():
		return nil
	case err = <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

func (s *localServer) handle(w http.ResponseWriter, r *http.Request) {
	standard(w)
	expected := "http://" + s.host
	address, _, e := net.SplitHostPort(r.RemoteAddr)
	if e != nil || address != "127.0.0.1" || r.Host != s.host || r.URL.RawPath != "" {
		http.Error(w, "", 403)
		return
	}
	if r.Method == "POST" && (r.RequestURI == "/v1/local-info" || r.RequestURI == "/v1/local-close") {
		if !authorize(r, expected) || r.ContentLength != 0 || s.claimed.Load() || !equal(r.Header.Get("Authorization"), "Bearer "+s.token) {
			http.Error(w, "", 403)
			return
		}
		if r.RequestURI == "/v1/local-close" {
			w.WriteHeader(204)
			if s.claimed.CompareAndSwap(false, true) {
				s.cancel()
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(fields{"adapters": s.scan()})
		return
	}
	if r.RequestURI != "/v1/web-host" {
		site(w, r, true, s.host)
		return
	}
	if s.claimed.Load() || r.Method != "GET" || !authorize(r, expected) {
		http.Error(w, "", 403)
		return
	}
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	default:
		http.Error(w, "", 429)
		return
	}
	conn := ws(w, r, expected)
	if conn == nil {
		return
	}
	defer conn.Close()
	var msg struct {
		Op        string `json:"op"`
		Ticket    string `json:"ticket"`
		Name      string `json:"name"`
		Adapter   string `json:"adapter"`
		RelayOnly bool   `json:"relayOnly"`
	}
	kind, data, err := conn.ReadMessage()
	if err != nil || kind != websocket.TextMessage || len(data) > 1200 || json.Unmarshal(data, &msg) != nil ||
		msg.Op != "open" || msg.RelayOnly || !equal(msg.Ticket, s.token) || !validName(msg.Name) || !s.claimed.CompareAndSwap(false, true) {
		send(conn, fields{"op": "closed", "reason": "临时启动凭证已使用或失效"})
		return
	}
	defer s.cancel()
	// Only this explicit confirmation can create an externally reachable listener.
	for _, selected := range s.scan() {
		if msg.Adapter != selected.Address {
			continue
		}
		if err := share(s.ctx, conn, selected, msg.Name, s.scan); err != nil {
			send(conn, fields{"op": "closed", "reason": "无法在所选网卡上开启临时共享，请检查网络并重新打开轻协助"})
		}
		return
	}
	send(conn, fields{"op": "closed", "reason": "所选网卡已变化，请重新打开轻协助"})
}

func share(parent context.Context, owner *websocket.Conn, selected adapter, name string, scan scanAdapters) error {
	cert, fingerprint, err := credential(selected.Address)
	if err != nil {
		return err
	}
	ln, err := net.Listen("tcp4", net.JoinHostPort(selected.Address, "0"))
	if err != nil {
		return err
	}
	defer ln.Close()
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	host := ln.Addr().String()
	origin := "https://" + host
	events := make(chan input, 96)
	seats := make(chan struct{}, 12)
	peers := server(func(w http.ResponseWriter, r *http.Request) {
		standard(w)
		ip, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil || !selected.allows(net.ParseIP(ip)) || r.Host != host || ctx.Err() != nil {
			http.Error(w, "", 403)
			return
		}
		if r.RequestURI != "/v1/peer" {
			site(w, r, false, host)
			return
		}
		if r.Method != "GET" || !authorize(r, origin) {
			http.Error(w, "", 403)
			return
		}
		select {
		case seats <- struct{}{}:
			defer func() { <-seats }()
		default:
			http.Error(w, "", 429)
			return
		}
		visitor := ws(w, r, origin)
		if visitor == nil {
			return
		}
		defer visitor.Close()
		eventsFrom(ctx, visitor, ip, events)
	})
	bounded := &lanListener{Listener: ln, selected: selected}
	secure := tls.NewListener(bounded, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
	defer peers.Close()
	go func() { _ = peers.Serve(secure); cancel() }()
	go eventsFrom(ctx, owner, "owner", events)
	room := newRoom(owner, name, origin, fingerprint)
	room.networkChanged = func() bool {
		for _, n := range scan() {
			if n.Name == selected.Name && n.Address == selected.Address && n.Subnet.String() == selected.Subnet.String() {
				return false
			}
		}
		return true
	}
	room.run(ctx, events)
	return nil
}

// Avoid consuming TLS and HTTP work for other subnets. Count connections before
// the WebSocket upgrade so partial handshakes are included in the bound.
type lanListener struct {
	net.Listener
	selected adapter
	count    atomic.Int32
}
type lanConn struct {
	net.Conn
	counted atomic.Bool
	server  *lanListener
}

func (c *lanConn) Close() error {
	if c.counted.CompareAndSwap(false, true) {
		c.server.count.Add(-1)
	}
	return c.Conn.Close()
}
func (l *lanListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		addr, ok := c.RemoteAddr().(*net.TCPAddr)
		if !ok || !l.selected.allows(addr.IP) || l.count.Load() >= 40 {
			_ = c.Close()
			continue
		}
		l.count.Add(1)
		return &lanConn{Conn: c, server: l}, nil
	}
}
