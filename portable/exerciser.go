//go:build exerciser

package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
)

// Test-only binary. Both listeners are restricted to loopback. The production
// launcher never accepts a port, a network, an invitation or a URL from argv.
func main() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); cancel() }()
	local := func() []adapter {
		return []adapter{{Name: "测试网络", Address: "127.0.0.1", Subnet: net.IPNet{IP: net.IPv4(127, 0, 0, 1).To4(), Mask: net.CIDRMask(32, 32)}}}
	}
	if err := serveApp(ctx, local, func(url string) error { fmt.Println(url); return nil }); err != nil {
		fmt.Fprintln(os.Stderr, "assist test failed")
		os.Exit(1)
	}
}
