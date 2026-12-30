package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"math/big"
	"net"
	"sort"
	"strings"
	"time"
)

type adapter struct {
	Name    string    `json:"name"`
	Address string    `json:"address"`
	Subnet  net.IPNet `json:"-"`
}

func localIPv4(ip net.IP) bool {
	x := ip.To4()
	return x != nil && !ip.IsLoopback() && (ip.IsPrivate() || x[0] == 100 && x[1] >= 64 && x[1] < 128)
}
func systemNetworks() []adapter {
	all, err := net.Interfaces()
	result := []adapter{}
	if err != nil {
		return result
	}
	for _, iface := range all {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, e := iface.Addrs()
		if e != nil {
			continue
		}
		for _, addr := range addresses {
			group, ok := addr.(*net.IPNet)
			if !ok || !localIPv4(group.IP) {
				continue
			}
			prefix, bits := group.Mask.Size()
			if bits != 32 || prefix < 8 || prefix == 32 {
				continue
			}
			result = append(result, adapter{iface.Name, group.IP.String(), *group})
		}
	}
	virtual := func(name string) bool {
		lower := strings.ToLower(name)
		for _, pattern := range []string{"vmware", "vpn", "virtual", "wsl", "vethernet", "虚拟"} {
			if strings.Contains(lower, pattern) {
				return true
			}
		}
		return false
	}
	sort.SliceStable(result, func(i, j int) bool { return !virtual(result[i].Name) && virtual(result[j].Name) })
	if len(result) > 32 {
		return result[:32]
	}
	return result
}

func (addr adapter) allows(ip net.IP) bool {
	// Only peers on the selected private subnet. 127.0.0.1 is exclusive to the test build.
	if addr.Address == "127.0.0.1" {
		return ip.Equal(net.IPv4(127, 0, 0, 1))
	}
	return localIPv4(ip) && addr.Subnet.Contains(ip)
}

func randomCode(bytes int) string {
	raw := make([]byte, bytes)
	if _, err := rand.Read(raw); err != nil {
		panic("随机数生成失败")
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}
func equal(have, want string) bool {
	return want != "" && subtle.ConstantTimeCompare([]byte(have), []byte(want)) == 1
}
func randomInt(n int64) int64 {
	v, err := rand.Int(rand.Reader, big.NewInt(n))
	if err != nil {
		panic("随机数生成失败")
	}
	return v.Int64()
}
func newPIN() string { return fmt.Sprintf("%08d", randomInt(100000000)) }
func newID() string  { return fmt.Sprintf("%09d", 100000000+randomInt(900000000)) }

func credential(address string) (tls.Certificate, string, error) {
	var result tls.Certificate
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return result, "", err
	}
	number, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return result, "", err
	}
	if number.Sign() == 0 {
		number.SetInt64(1)
	}
	now := time.Now()
	template := x509.Certificate{
		SerialNumber: number, Subject: pkix.Name{CommonName: "Starferry Assist"},
		NotBefore: now.Add(-time.Minute), NotAfter: now.Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses: []net.IP{net.ParseIP(address)}, BasicConstraintsValid: true, IsCA: false,
	}
	raw, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil {
		return result, "", err
	}
	result = tls.Certificate{Certificate: [][]byte{raw}, PrivateKey: key}
	sum := sha256.Sum256(raw)
	return result, hex.EncodeToString(sum[:]), nil
}
