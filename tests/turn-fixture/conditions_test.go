package main

import (
	"bytes"
	"net"
	"strings"
	"testing"
	"time"
)

func TestLoopbackOnly(t *testing.T) {
	c := &localConditions{}
	if _, err := c.WriteTo([]byte{2}, &net.UDPAddr{IP: net.IPv4(192, 0, 2, 10), Port: 1}); err == nil {
		t.Fatal("address accepted")
	}
	if c.total.Load() != 0 {
		t.Fatal("invalid packets processed")
	}
}
func TestImpairment(t *testing.T) {
	s, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	c := &localConditions{PacketConn: s}
	var status bytes.Buffer
	c.readMode(strings.NewReader("distance\nloss\n"), &status)
	if c.mode.Load() != loss {
		t.Fatal("mode")
	}
	p := bytes.Repeat([]byte{123}, 400)
	for i := 0; i < 16; i++ {
		if n, err := c.WriteTo(p, s.LocalAddr()); err != nil || n != len(p) {
			t.Fatal("input")
		}
	}
	p[0] = 9
	if c.lost.Load() != 2 || c.delayed.Load() != 14 {
		t.Fatal("accounting")
	}
	if err := s.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 1000)
	for i := 0; i < 14; i++ {
		if n, _, err := s.ReadFrom(b); err != nil || n != 400 || b[0] != 123 {
			t.Fatal("copy")
		}
	}
	c.readMode(strings.NewReader("clean\n"), &status)
	if c.mode.Load() != clean || c.overflow.Load() != 0 {
		t.Fatal("reset")
	}
}
