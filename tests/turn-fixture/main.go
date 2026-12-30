// Test only. This fixture binds to loopback, authenticates ephemeral TURN
// credentials and permits peers on the same loopback interface only.
package main

import (
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"time"

	"github.com/pion/turn/v5"
)

func main() {
	secret := os.Getenv("STAR_TURN_SECRET")
	if len(secret) < 32 {
		panic("missing temporary key")
	}
	listener, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	var conditions *localConditions
	if os.Getenv("STAR_TEST_CONDITIONS") == "loopback" {
		conditions = &localConditions{PacketConn: listener}
		listener = conditions
	}
	loopback := net.IPv4(127, 0, 0, 1)
	relay, err := turn.NewServer(turn.ServerConfig{
		Realm:       "starferry.invalid",
		AuthHandler: turn.LongTermTURNRESTAuthHandler(secret, nil),
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn:            listener,
			PermissionHandler:     func(_ net.Addr, peer net.IP) bool { return peer.Equal(loopback) },
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: loopback, Address: "127.0.0.1"},
		}},
	})
	if err != nil {
		_ = listener.Close()
		panic(err)
	}
	defer relay.Close()
	fmt.Println(listener.LocalAddr().String())
	done := make(chan struct{})
	go func() {
		defer close(done)
		if conditions != nil {
			conditions.readMode(os.Stdin, os.Stdout)
			return
		}
		_, _ = io.Copy(io.Discard, os.Stdin)
	}()
	lifetime := 120
	if seconds, err := strconv.Atoi(os.Getenv("STAR_TEST_LIFETIME")); err == nil && seconds >= 120 && seconds <= 24000 {
		lifetime = seconds
	}
	select {
	case <-done:
	case <-time.After(time.Duration(lifetime) * time.Second):
	}
}
