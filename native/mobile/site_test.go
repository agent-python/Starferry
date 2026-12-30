package main

// No network calls. The standard ACME client sees an isolated in-memory
// transport. A temporary test CA signs the client's actual CSR.
import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/acme"
	"tailscale.com/ipn/ipnstate"
)

const testName = "starferry.citrus.ts.net"
const testTerms = "https://letsencrypt.org/documents/LE-SA-fixture.pdf"
const caOrigin = "https://" + caHost

func testStatus(name string) *ipnstate.Status {
	return &ipnstate.Status{Self: &ipnstate.PeerStatus{DNSName: name + "."}, CertDomains: []string{name}, CurrentTailnet: &ipnstate.TailnetStatus{MagicDNSEnabled: true}}
}

type testDirectory struct {
	name, terms                            string
	valid, dns, swapped, wildcard, skipDNS bool
	cert                                   []byte
	ttl                                    time.Duration
	directory, accounts, orders, calls     int
	ca                                     *x509.Certificate
	key                                    *ecdsa.PrivateKey
	roots                                  *x509.CertPool
}

func newDirectory(name string) *testDirectory {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	now := time.Now()
	root := &x509.Certificate{SerialNumber: big.NewInt(42), NotBefore: now.Add(-time.Hour), NotAfter: now.Add(180 * 24 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	root.Subject.CommonName = "Temporary lab CA"
	der, _ := x509.CreateCertificate(rand.Reader, root, root, &key.PublicKey, key)
	root, _ = x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(root)
	return &testDirectory{name: name, terms: testTerms, ca: root, key: key, roots: pool, ttl: 80 * 24 * time.Hour}
}
func (d *testDirectory) client() *acme.Client {
	return &acme.Client{HTTPClient: &http.Client{Transport: directoryTransport{d}}, RetryBackoff: func(int, *http.Request, *http.Response) time.Duration { return -1 }}
}
func (d *testDirectory) publish(ctx context.Context, key, value string) error {
	if key != "_acme-challenge."+d.name || len(value) != 43 || d.skipDNS {
		return errors.New("unexpected DNS change")
	}
	d.dns = true
	return nil
}
func (d *testDirectory) RoundTrip(r *http.Request) (*http.Response, error) {
	d.calls++
	h := make(http.Header)
	h.Set("Replay-Nonce", fmt.Sprintf("fixture-unique-%d", d.calls))
	h.Set("Content-Type", "application/json")
	code := http.StatusOK
	var payload struct {
		Terms       bool `json:"termsOfServiceAgreed"`
		Identifiers []struct{ Type, Value string }
		CSR         string
	}
	if r.Method == "POST" {
		var data struct{ Payload string }
		if r.Body == nil || json.NewDecoder(r.Body).Decode(&data) != nil {
			return nil, errors.New("no signed request")
		}
		body, err := base64.RawURLEncoding.DecodeString(data.Payload)
		if err != nil {
			return nil, err
		}
		if len(body) > 0 && json.Unmarshal(body, &payload) != nil {
			return nil, errors.New("bad request")
		}
	}
	var v any
	var raw []byte
	order := func(status string) map[string]any {
		h.Set("Location", caOrigin+"/order")
		return map[string]any{"identifiers": []any{map[string]string{"type": "dns", "value": d.name}}, "status": status, "authorizations": []string{caOrigin + "/auth"}, "finalize": caOrigin + "/finalize", "certificate": caOrigin + "/cert"}
	}
	switch r.URL.Path {
	case "/directory":
		d.directory++
		v = map[string]any{"newNonce": caOrigin + "/nonce", "newAccount": caOrigin + "/account", "newOrder": caOrigin + "/newOrder", "meta": map[string]any{"termsOfService": d.terms}}
	case "/nonce":
		code = http.StatusNoContent
	case "/account":
		d.accounts++
		if !payload.Terms {
			return nil, errors.New("terms not agreed")
		}
		code = http.StatusCreated
		h.Set("Location", caOrigin+"/acct/1")
		v = map[string]string{"status": "valid"}
	case "/newOrder":
		d.orders++
		if len(payload.Identifiers) != 1 || payload.Identifiers[0].Type != "dns" || payload.Identifiers[0].Value != d.name {
			return nil, errors.New("unexpected name")
		}
		code = http.StatusCreated
		v = order("pending")
	case "/auth":
		id := d.name
		if d.swapped {
			id = "another.citrus.ts.net"
		}
		auth := "pending"
		if d.valid {
			auth = "valid"
		}
		v = map[string]any{"status": auth, "identifier": map[string]string{"type": "dns", "value": id}, "wildcard": d.wildcard,
			"challenges": []any{map[string]string{"type": "dns-01", "token": strings.Repeat("q", 43), "url": caOrigin + "/challenge", "status": "pending"}}}
	case "/challenge":
		if !d.dns {
			return nil, errors.New("no record")
		}
		d.valid = true
		v = map[string]string{"status": "valid", "type": "dns-01", "url": caOrigin + "/challenge"}
	case "/order":
		v = order("ready")
	case "/finalize":
		if !d.valid {
			return nil, errors.New("unfinished authorization")
		}
		csr, err := base64.RawURLEncoding.DecodeString(payload.CSR)
		if err != nil {
			return nil, err
		}
		req, err := x509.ParseCertificateRequest(csr)
		if err != nil || req.CheckSignature() != nil || len(req.DNSNames) != 1 || req.DNSNames[0] != d.name {
			return nil, errors.New("invalid CSR")
		}
		leaf := &x509.Certificate{SerialNumber: big.NewInt(88), DNSNames: req.DNSNames, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(d.ttl)}
		der, err := x509.CreateCertificate(rand.Reader, leaf, d.ca, req.PublicKey, d.key)
		if err != nil {
			return nil, err
		}
		d.cert = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
		v = order("valid")
	case "/cert":
		h.Set("Content-Type", "application/pem-certificate-chain")
		raw = d.cert
	default:
		return nil, errors.New("unexpected endpoint")
	}
	if raw == nil {
		raw, _ = json.Marshal(v)
	}
	return &http.Response{Header: h, Request: r, Body: io.NopCloser(bytes.NewReader(raw)), StatusCode: code, ContentLength: int64(len(raw))}, nil
}

func TestBrowserDomain(t *testing.T) {
	if browserDomain(testStatus(testName)) != testName {
		t.Fatal("valid name rejected")
	}
	for _, name := range []string{"a.ts.net", "*.citrus.ts.net", "-abc.xyz.ts.net", "abc-.xyz.ts.net", "x.y.ts.net.example", "x.y.z.ts.net", "x.y.ts.net:443", "100.64.1.2", "x.y.TS.net", "x..ts.net", strings.Repeat("a", 64) + ".e.ts.net"} {
		if browserDomain(testStatus(name)) != "" {
			t.Fatal("invalid domain", name)
		}
	}
	st := testStatus(testName)
	st.CertDomains = []string{"other.citrus.ts.net"}
	if browserDomain(st) != "" {
		t.Fatal("other host accepted")
	}
	st = testStatus(testName)
	st.CurrentTailnet.MagicDNSEnabled = false
	if browserDomain(st) != "" {
		t.Fatal("DNS disabled")
	}
}

func TestBrowserIdentity(t *testing.T) {
	d := newDirectory(testName)
	var snapshot []byte
	var state *stateStore
	var err error
	store := func(data []byte) error { snapshot = bytes.Clone(data); return nil }
	state, err = newStore(nil, store)
	if err != nil {
		t.Fatal(err)
	}
	b := &browserRequest{confirm: make(chan string, 1)}
	var messages []string
	send := func(e event) error {
		messages = append(messages, e.Type)
		if e.Type == "review" {
			if e.Domain != testName || e.Terms != testTerms || len(e.Nonce) != 32 || d.accounts != 0 || d.orders != 0 || d.dns || len(snapshot) != 0 {
				t.Fatal("premature issuance")
			}
			b.confirm <- e.Nonce
		}
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	create := func() (siteIdentity, string) {
		return b.prepare(ctx, state, testStatus(testName), send, d.client(), d.roots, d.publish, func() bool { return true })
	}
	result, problem := create()
	if problem != "" || len(result.certificate) == 0 || len(result.key) == 0 || !d.dns || d.orders != 1 || d.accounts != 1 || strings.Join(messages, ",") != "review,issuing" {
		t.Fatalf("create failed %q orders=%d accounts=%d dns=%v calls=%d state=%v", problem, d.orders, d.accounts, d.dns, d.calls, messages)
	}
	before := d.calls
	state, err = newStore(snapshot, store)
	if err != nil {
		t.Fatal(err)
	}
	again, reason := create()
	if reason != "" || again != result || d.calls != before {
		t.Fatal("cached certificate not reused")
	}
	record := browserRecord{Domain: result.name, Key: result.key, Certificate: result.certificate}
	if record.usable(testName, x509.NewCertPool(), time.Now()) || record.usable("else.citrus.ts.net", d.roots, time.Now()) || record.usable(testName, d.roots, time.Now().Add(75*24*time.Hour)) {
		t.Fatal("invalid cached certificate accepted")
	}
	record.Key = "invalid"
	if record.usable(testName, d.roots, time.Now()) {
		t.Fatal("invalid key accepted")
	}
}

func TestBrowserRejected(t *testing.T) {
	for _, name := range []string{"different-consent", "abort", "changed-machine", "dns", "wildcard", "swapped", "bad-terms", "expiry", "dns-error", "untrusted"} {
		t.Run(name, func(t *testing.T) {
			d := newDirectory(testName)
			consent := &browserRequest{confirm: make(chan string, 1)}
			state, _ := newStore(nil, func([]byte) error { return nil })
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			ready := true
			st := testStatus(testName)
			roots := d.roots
			if name == "bad-terms" {
				d.terms = "https://unrelated.invalid/terms.pdf"
			}
			if name == "wildcard" {
				d.wildcard = true
			}
			if name == "expiry" {
				d.ttl = 3 * time.Hour
			}
			if name == "swapped" {
				d.swapped = true
			}
			if name == "dns-error" {
				d.skipDNS = true
			}
			if name == "untrusted" {
				roots = x509.NewCertPool()
			}
			if name == "dns" {
				st.CertDomains = nil
			}
			send := func(e event) error {
				if e.Type == "review" {
					if name == "abort" {
						cancel()
						return nil
					}
					if name == "different-consent" {
						e.Nonce = strings.Repeat("!", 32)
					}
					if name == "changed-machine" {
						ready = false
					}
					consent.confirm <- e.Nonce
				}
				return nil
			}
			run := func() (siteIdentity, string) {
				return consent.prepare(ctx, state, st, send, d.client(), roots, d.publish, func() bool { return ready })
			}
			result, reason := run()
			if result != (siteIdentity{}) || reason == "" {
				t.Fatal("unsafe approval")
			}
			if name == "dns" && d.calls > 0 {
				t.Fatal("directory used for disabled path")
			}
			switch name {
			case "changed-machine", "abort", "different-consent", "bad-terms", "dns":
				if d.orders > 0 || d.accounts > 0 || d.dns {
					t.Fatal("issuance before local approval")
				}
			case "swapped", "wildcard", "dns-error":
				if d.dns {
					t.Fatal("unauthorized DNS change")
				}
			case "untrusted", "expiry":
				if reason != "trust" {
					t.Fatal("trust validation was not reached")
				}
			}
			if d.orders > 0 {
				count := d.calls
				_, reason = run()
				if reason != "limited" || d.calls != count {
					t.Fatal("failed attempt not throttled")
				}
			}
		})
	}
}

func TestBrowserNoForeignEndpoint(t *testing.T) {
	d := newDirectory(testName)
	rt := directoryTransport{d}
	for _, u := range []string{"http://" + caHost + "/directory", "https://example.com/directory", "https://user@" + caHost + "/directory", "https://" + caHost + ":443/directory"} {
		req, err := http.NewRequest("GET", u, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = rt.RoundTrip(req); err == nil {
			t.Fatal("off-site request", u)
		}
	}
	if d.calls != 0 {
		t.Fatal("unexpected traffic")
	}
}
