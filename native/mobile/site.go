package main

// An optional browser entry uses one exact name assigned by the authenticated
// private network. The ordinary app-to-app path never contacts a public CA.
// Use the local client's DNS-01 operation with x/crypto/acme, keeping account
// and leaf keys in the same OS-encrypted snapshot as the device identity.
// In particular, no PEM files or DNS credentials are written to a temp dir.

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"golang.org/x/crypto/acme"
	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
)

const siteState ipn.StateKey = "starferry-browser/v1"
const backoff = 5 * time.Minute
const minRemaining = 7 * 24 * time.Hour
const caHost = "acme-v02.api.letsencrypt.org"

var label = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
var termsLink = regexp.MustCompile(`^https://letsencrypt\.org/documents/LE-SA-[A-Za-z0-9_.-]{1,140}\.pdf$`)
var challengeToken = regexp.MustCompile(`^[A-Za-z0-9_-]{22,256}$`)

type browserRequest struct {
	confirm chan string
}
type siteIdentity struct {
	name, certificate, key string
}
type browserRecord struct {
	Account                  []byte
	Domain, Certificate, Key string
	RetryAt                  int64
}

func browserDomain(st *ipnstate.Status) string {
	if st == nil || st.CurrentTailnet == nil || !st.CurrentTailnet.MagicDNSEnabled || st.Self == nil {
		return ""
	}
	name := strings.TrimSuffix(st.Self.DNSName, ".")
	sections := strings.Split(name, ".")
	if len(sections) != 4 || sections[2] != "ts" || sections[3] != "net" || !label.MatchString(sections[0]) || !label.MatchString(sections[1]) {
		return ""
	}
	for _, allowed := range st.CertDomains {
		if name == strings.TrimSuffix(allowed, ".") {
			return name
		}
	}
	return ""
}
func (c browserRecord) usable(name string, roots *x509.CertPool, now time.Time) bool {
	if name == "" || c.Domain != name || len(c.Certificate) > 32768 || len(c.Key) > 4096 {
		return false
	}
	p, err := tls.X509KeyPair([]byte(c.Certificate), []byte(c.Key))
	if err != nil || len(p.Certificate) == 0 || len(p.Certificate) > 6 {
		return false
	}
	leaf, err := x509.ParseCertificate(p.Certificate[0])
	if err != nil || leaf.IsCA || !leaf.NotAfter.After(now.Add(minRemaining)) || len(leaf.DNSNames) != 1 || leaf.DNSNames[0] != name || len(leaf.IPAddresses) != 0 || len(leaf.URIs) != 0 || len(leaf.EmailAddresses) != 0 {
		return false
	}
	pool := x509.NewCertPool()
	for _, der := range p.Certificate[1:] {
		cert, err := x509.ParseCertificate(der)
		if err != nil {
			return false
		}
		pool.AddCert(cert)
	}
	_, err = leaf.Verify(x509.VerifyOptions{DNSName: name, Roots: roots, Intermediates: pool, CurrentTime: now})
	return err == nil
}
func (c browserRecord) save(store ipn.StateStore) error {
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return store.WriteState(siteState, raw)
}
func (c browserRecord) identity() siteIdentity { return siteIdentity{c.Domain, c.Certificate, c.Key} }

// Authorizations, nonces and orders are restricted to one production CA.
// No enterprise proxy, user-provided directory or redirect can change that.
type directoryTransport struct{ t http.RoundTripper }

func (d directoryTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Scheme != "https" || r.URL.Host != caHost || r.URL.User != nil || r.URL.Fragment != "" || r.URL.Opaque != "" || (r.Host != "" && r.Host != caHost) {
		return nil, errOffline
	}
	return d.t.RoundTrip(r)
}
func (b *browserRequest) identity(ctx context.Context, store ipn.StateStore, lc *local.Client, st *ipnstate.Status, send sender) (siteIdentity, string) {
	transport := &http.Transport{TLSHandshakeTimeout: 12 * time.Second, ResponseHeaderTimeout: 15 * time.Second, IdleConnTimeout: 20 * time.Second, ForceAttemptHTTP2: true}
	defer transport.CloseIdleConnections()
	httpClient := &http.Client{Transport: directoryTransport{transport}, Timeout: 28 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	client := &acme.Client{DirectoryURL: acme.LetsEncryptURL, HTTPClient: httpClient, UserAgent: "Starferry/1"}
	current := func() bool {
		check, err := inspect(ctx, lc)
		return err == nil && assigned(check).IsValid() && assigned(check) == assigned(st) && check.Self.UserID == st.Self.UserID && browserDomain(check) == browserDomain(st)
	}
	return b.prepare(ctx, store, st, send, client, nil, lc.SetDNS, current)
}

type setChallenge func(context.Context, string, string) error

func (b *browserRequest) prepare(ctx context.Context, store ipn.StateStore, st *ipnstate.Status, send sender, client *acme.Client, roots *x509.CertPool, setDNS setChallenge, current func() bool) (siteIdentity, string) {
	var empty siteIdentity
	name := browserDomain(st)
	if name == "" {
		return empty, "dns"
	}
	var saved browserRecord
	raw, err := store.ReadState(siteState)
	if err == nil {
		if json.Unmarshal(raw, &saved) != nil {
			return empty, "storage"
		}
	} else if !errors.Is(err, ipn.ErrStateNotExist) {
		return empty, "storage"
	}
	now := time.Now()
	if saved.usable(name, roots, now) {
		return saved.identity(), ""
	}
	if saved.RetryAt > now.Unix() {
		return empty, "limited"
	}
	// Discovery retrieves the CA's current terms. It sends neither the name
	// nor an account identifier. No order is placed before local approval.
	discover, cancel := context.WithTimeout(ctx, 25*time.Second)
	directory, err := client.Discover(discover)
	cancel()
	if err != nil || !termsLink.MatchString(directory.Terms) {
		return empty, "directory"
	}
	nonce := make([]byte, 16)
	rand.Read(nonce)
	expected := hex.EncodeToString(nonce)
	if send(event{Type: "review", Domain: name, Terms: directory.Terms, Nonce: expected}) != nil {
		return empty, "cancel"
	}
	select {
	case <-ctx.Done():
		return empty, "cancel"
	case nonce := <-b.confirm:
		if nonce != expected || ctx.Err() != nil || !current() {
			return empty, "cancel"
		}
	}
	if send(event{Type: "issuing"}) != nil {
		return empty, "cancel"
	}
	if len(saved.Account) == 0 {
		account, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return empty, "storage"
		}
		saved.Account, err = x509.MarshalECPrivateKey(account)
		if err != nil {
			return empty, "storage"
		}
	}
	account, err := x509.ParseECPrivateKey(saved.Account)
	if err != nil || account.Curve != elliptic.P256() {
		return empty, "storage"
	}
	client.Key = account
	saved.RetryAt = time.Now().Add(backoff).Unix()
	if saved.save(store) != nil {
		return empty, "storage"
	}
	issue, stop := context.WithTimeout(ctx, 130*time.Second)
	defer stop()
	pair, err := issueSite(issue, name, directory.Terms, client, setDNS, current)
	if err != nil {
		if retry, ok := acme.RateLimit(err); ok {
			if retry > backoff {
				saved.RetryAt = time.Now().Add(retry).Unix()
				if saved.save(store) != nil {
					return empty, "storage"
				}
			}
			return empty, "limited"
		}
		return empty, "issue"
	}
	if ctx.Err() != nil || !current() {
		return empty, "cancel"
	}
	saved.Domain = name
	saved.Certificate = pair.certificate
	saved.Key = pair.key
	saved.RetryAt = 0
	if !saved.usable(name, roots, time.Now()) {
		return empty, "trust"
	}
	if saved.save(store) != nil {
		return empty, "storage"
	}
	return saved.identity(), ""
}

func issueSite(ctx context.Context, name, terms string, c *acme.Client, setDNS setChallenge, current func() bool) (siteIdentity, error) {
	var empty siteIdentity
	_, err := c.Register(ctx, &acme.Account{}, func(value string) bool { return terms != "" && value == terms })
	if err != nil && !errors.Is(err, acme.ErrAccountAlreadyExists) {
		return empty, err
	}
	order, err := c.AuthorizeOrder(ctx, acme.DomainIDs(name))
	if err != nil {
		return empty, err
	}
	if len(order.Identifiers) != 1 || order.Identifiers[0] != (acme.AuthzID{Type: "dns", Value: name}) || len(order.AuthzURLs) != 1 || order.URI == "" {
		return empty, errOffline
	}
	auth, err := c.GetAuthorization(ctx, order.AuthzURLs[0])
	if err != nil {
		return empty, err
	}
	if auth.Wildcard || auth.Identifier != order.Identifiers[0] {
		return empty, errOffline
	}
	if auth.Status != acme.StatusValid {
		if auth.Status != acme.StatusPending {
			return empty, errOffline
		}
		var challenge *acme.Challenge
		for _, v := range auth.Challenges {
			if v != nil && v.Type == "dns-01" && v.Status == acme.StatusPending && challengeToken.MatchString(v.Token) {
				challenge = v
				break
			}
		}
		if challenge == nil || !current() {
			return empty, errOffline
		}
		value, err := c.DNS01ChallengeRecord(challenge.Token)
		if err != nil {
			return empty, err
		}
		if err = setDNS(ctx, "_acme-challenge."+name, value); err != nil {
			return empty, err
		}
		if _, err = c.Accept(ctx, challenge); err != nil {
			return empty, err
		}
		if _, err = c.WaitAuthorization(ctx, order.AuthzURLs[0]); err != nil {
			return empty, err
		}
	}
	ready, err := c.WaitOrder(ctx, order.URI)
	if err != nil {
		return empty, err
	}
	if ready.Status != acme.StatusReady || ready.FinalizeURL == "" || len(ready.Identifiers) != 1 || ready.Identifiers[0] != order.Identifiers[0] || !current() {
		return empty, errOffline
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return empty, err
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{DNSNames: []string{name}}, key)
	if err != nil {
		return empty, err
	}
	certs, _, err := c.CreateOrderCert(ctx, ready.FinalizeURL, csr, true)
	if err != nil {
		return empty, err
	}
	if len(certs) < 1 || len(certs) > 6 {
		return empty, errOffline
	}
	private, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return empty, err
	}
	pair := siteIdentity{name: name, key: string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: private}))}
	for _, cert := range certs {
		pair.certificate += string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert}))
	}
	return pair, nil
}
