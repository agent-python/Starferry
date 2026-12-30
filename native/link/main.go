package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"time"

	"github.com/pion/logging"
	"github.com/pion/turn/v5"
)

type mediaReady struct {
	Port   int        `json:"port"`
	Host   credential `json:"host"`
	Viewer credential `json:"viewer"`
}

func serve(in io.Reader, out io.Writer) error {
	input := bufio.NewReaderSize(in, 128)
	code, overflow, err := input.ReadLine()
	if err != nil || overflow || string(code) != "starferry-pair/1" {
		return refused
	}
	raw, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	l := limitListener(raw, 2*limitPerSide+8)
	defer l.Close()
	p := newPair()
	defer p.stop()
	logger := logging.NewDefaultLoggerFactory()
	logger.Writer = io.Discard
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: realm, AuthHandler: p.auth, StrictAddressFamily: true,
		LoggerFactory: logger,
		ListenerConfigs: []turn.ListenerConfig{{
			Listener: l, RelayAddressGenerator: p,
			PermissionHandler: func(_ net.Addr, ip net.IP) bool { return ip.Equal(slotIP) },
		}},
	})
	if err != nil {
		return err
	}
	defer server.Close()
	if err = json.NewEncoder(out).Encode(mediaReady{l.Addr().(*net.TCPAddr).Port, p.login[0], p.login[1]}); err != nil {
		return err
	}
	done := make(chan struct{})
	go func() { defer close(done); _, _ = input.ReadByte() }()
	select {
	case <-done:
	case <-time.After(24 * time.Hour):
	}
	return nil
}
func main() {
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	if os.Args[1] == "--verify-package" {
		fmt.Println("starferry-pair/1")
		return
	}
	if os.Args[1] != "--session" {
		os.Exit(2)
	}
	if err := serve(os.Stdin, os.Stdout); err != nil {
		os.Exit(3)
	}
}
