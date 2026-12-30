package main

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"github.com/gorilla/websocket"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestScope(t *testing.T) {
	yes := []string{"192.168.10.4", "10.7.3.2", "172.16.0.1", "100.64.0.1", "100.127.8.2"}
	no := []string{"127.0.0.1", "0.0.0.0", "::1", "172.15.255.2", "203.0.113.12", "100.128.0.1", "169.254.169.254"}
	for _, ip := range yes {
		if !localIPv4(net.ParseIP(ip)) {
			t.Fatal(ip)
		}
	}
	for _, ip := range no {
		if localIPv4(net.ParseIP(ip)) {
			t.Fatal(ip)
		}
	}
	a := adapter{Name: "test", Address: "192.168.7.13", Subnet: net.IPNet{IP: net.IPv4(192, 168, 7, 13).To4(), Mask: net.CIDRMask(24, 32)}}
	if !a.allows(net.ParseIP("192.168.7.33")) || a.allows(net.ParseIP("192.168.8.33")) || a.allows(net.ParseIP("127.0.0.1")) {
		t.Fatal("subnet check")
	}
}
func TestCertificate(t *testing.T) {
	cert, fp, err := credential("192.168.0.19")
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256(leaf.Raw)
	if hex.EncodeToString(hash[:]) != fp || leaf.IsCA || leaf.VerifyHostname("192.168.0.19") != nil || leaf.VerifyHostname("192.168.0.13") == nil {
		t.Fatal("unexpected address binding")
	}
	if leaf.NotAfter.Before(time.Now().Add(duration)) || leaf.NotAfter.After(time.Now().Add(25*time.Hour)) {
		t.Fatal("lifetime")
	}
	if len(newID()) != 9 || len(newPIN()) != 8 || len(randomCode(32)) != 43 || len(randomCode(24)) != 32 {
		t.Fatal("code lengths")
	}
}
func TestSourcePolicy(t *testing.T) {
	all := permissions{true, true, true, true, true, true}
	watch := restrict(all, false)
	if watch.Control || watch.SystemAudio || !watch.Clipboard || !watch.Files || !watch.Voice || !watch.Record {
		t.Fatal(watch)
	}
	if restrict(all, true) != (permissions{Files: true}) {
		t.Fatal("file-only grants")
	}
	for _, name := range []string{"", " a", "b\n", "c\u202e", "foo\x00", "d\u2067", strings.Repeat("A", 41), strings.Repeat("🎮", 21)} {
		if validName(name) {
			t.Error("name should be rejected")
		}
	}
	if !validName(strings.Repeat("🎮", 20)) || !validName("书房电脑 3") {
		t.Fatal("name not accepted")
	}
	offer := rtcSignal{Kind: "description", Type: "offer", SDP: "v=0"}
	if offer.filtered(false) != nil || offer.filtered(true) == nil {
		t.Fatal("sdp role")
	}
	outside := 65
	if (rtcSignal{Kind: "ice", SDPMLineIndex: &outside}).filtered(false) != nil {
		t.Fatal("ice index")
	}
	if (rtcSignal{Kind: "other"}).filtered(true) != nil {
		t.Fatal("unexpected signal")
	}
	if (rtcSignal{Kind: "description", Type: "answer", SDP: strings.Repeat("a", 72*1024+1)}).filtered(false) != nil {
		t.Fatal("oversize")
	}
}
func TestAttempts(t *testing.T) {
	r := newRoom(nil, "owner", "https://127.0.0.1:43826", "")
	clock := int64(10000)
	r.now = func() int64 { return clock }
	for n := 0; n < 6; n++ {
		source := "192.168.0." + string(rune('1'+n))
		for i := 0; i < 5; i++ {
			if !r.allowed(source) {
				t.Fatal("early failure")
			}
		}
		if r.allowed(source) {
			t.Fatal("too many attempts")
		}
	}
	if r.allowed("192.168.0.98") {
		t.Fatal("total attempts not limited")
	}
	clock += 60001
	if !r.allowed("192.168.0.98") || len(r.attempts) != 1 {
		t.Fatal("stale attempts retained")
	}
}

// Both endpoints use real loopback WebSockets. The room clock is independent of the OS clock.
func socketPair(t *testing.T) (*websocket.Conn, *websocket.Conn) {
	t.Helper()
	opened := make(chan *websocket.Conn, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		opened <- conn
	}))
	t.Cleanup(server.Close)
	local, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	other := <-opened
	t.Cleanup(func() { other.Close(); local.Close() })
	return other, local
}

func TestInvitationAndLimits(t *testing.T) {
	owner, _ := socketPair(t)
	r := newRoom(owner, "owner", "https://127.0.0.1:34565", "")
	clock := time.Now().UnixMilli()
	r.now = func() int64 { return clock }
	r.rotate("")
	first := r.secret
	clock += launchTTL.Milliseconds()
	r.tick()
	if first == r.secret || r.live || r.reason != "" {
		t.Fatalf("rotating an invite failed %s", r.reason)
	}
	guest, _ := socketPair(t)
	r.join(guest, "test", message{Type: "join", Version: 1, Code: r.pin, Mode: "control", Name: "viewer"})
	id := r.request
	if id == "" || r.mode != "watch" || r.live {
		t.Fatal("control not downgraded or no approval pending")
	}
	secondary, _ := socketPair(t)
	r.join(secondary, "test", message{Type: "join", Version: 1, Code: r.pin, Mode: "files", Name: "test"})
	if r.guest != guest || r.request != id {
		t.Fatal("guest replacement")
	}
	clock += requestTime.Milliseconds()
	r.tick()
	if r.request != "" || r.guest != nil {
		t.Fatal("late request held")
	}
	r.control(message{Op: "decide", ID: id, Source: &picture{1280, 720}, Grants: &permissions{Record: true}})
	if r.live {
		t.Fatal("late approval accepted")
	}
	clock = r.until
	r.tick()
	if r.reason == "" {
		t.Fatal("lifetime exceeded")
	}
}

func TestRecoveryAndRevocation(t *testing.T) {
	owner, _ := socketPair(t)
	guest, _ := socketPair(t)
	r := newRoom(owner, "owner", "https://127.0.0.1:34565", "")
	now := time.Now().UnixMilli()
	r.now = func() int64 { return now }
	r.rotate("")
	r.join(guest, "test", message{Type: "join", Version: 1, Code: r.secret, Mode: "watch", Name: "viewer"})
	r.control(message{Op: "decide", ID: r.request, Source: &picture{600, 400}, Grants: &permissions{Files: true, Record: true, Control: true}})
	if !r.live || r.grants.Control || r.pin != "" || r.secret != "" {
		t.Fatal("scope mismatch")
	}
	r.relay(message{Signal: rtcSignal{Kind: "description", Type: "answer", SDP: "v=0"}}, false)
	proof := message{Type: "resume", ID: r.request, Target: r.device, Ticket: r.resume}
	r.lost()
	r.control(message{Op: "grant", ID: r.request, Grants: &permissions{}})
	if !r.paused || r.recoverUntil == 0 || r.grants.Record {
		t.Fatal("not paused/revoked")
	}
	other, _ := socketPair(t)
	r.restore(other, proof)
	if r.guest != other || !r.paused || r.grants.Record || r.resume == proof.Ticket || r.recoverUntil != 0 {
		t.Fatal("incorrect restoration")
	}
	replay, _ := socketPair(t)
	r.restore(replay, proof)
	if r.guest != other {
		t.Fatal("old proof accepted")
	}
	r.lost()
	now += recoverTime.Milliseconds()
	r.tick()
	if r.reason == "" {
		t.Fatal("recovery never expires")
	}
}
