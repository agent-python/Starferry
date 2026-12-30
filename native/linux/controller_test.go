package main

import (
	"testing"
	"time"
)

type recording struct {
	p       point
	presses int
	held    map[uint32]bool
	buttons map[int]bool
}

func (d *recording) geometry() rect        { return rect{0, 0, 1280, 720} }
func (d *recording) cursor() (point, bool) { return d.p, true }
func (d *recording) move(p point)          { d.p = p }
func (d *recording) button(key int, down bool) {
	d.buttons[key] = down
	if down {
		d.presses++
	}
}
func (d *recording) key(key uint32, down bool) {
	d.held[key] = down
	if down {
		d.presses++
	}
}
func (d *recording) flush() {}
func simulate() (*controller, *recording, time.Time) {
	r := &recording{p: point{22, 17}, held: map[uint32]bool{}, buttons: map[int]bool{}}
	at := time.Now()
	c := controllerFor(r)
	c.accept(packet{T: "pulse"}, at)
	return c, r, at
}
func TestSessionRestrictions(t *testing.T) {
	valid := login{uid: 1000, kind: "x11", active: true, class: "user", screen: ":1.0"}
	if !valid.eligible(1000, ":1", "x11", "") {
		t.Fatal("local desktop")
	}
	for _, mode := range []string{":1.1", "127.0.0.1:1", "remote:0", "", ":2", "localhost:10.0"} {
		if valid.eligible(1000, mode, "x11", "") {
			t.Fatal("unexpected display", mode)
		}
	}
	if valid.eligible(0, ":1", "x11", "") || valid.eligible(1001, ":1", "x11", "") || valid.eligible(1000, ":1", "wayland", "") || valid.eligible(1000, ":1", "x11", "wayland-0") {
		t.Fatal("unexpected context")
	}
	for i := 0; i < 5; i++ {
		item := valid
		switch i {
		case 0:
			item.remote = true
		case 1:
			item.locked = true
		case 2:
			item.active = false
		case 3:
			item.class = "greeter"
		case 4:
			item.kind = "wayland"
		}
		if item.eligible(1000, ":1", "x11", "") {
			t.Fatal("unsafe session", i)
		}
	}
}
func TestInputBoundsAndProtectedArea(t *testing.T) {
	c, d, now := simulate()
	x, y := .5, .25
	e := packet{T: "button", X: &x, Y: &y, B: 2, Down: true, Bounds: d.geometry()}
	c.accept(e, now)
	c.accept(e, now)
	if d.p != (point{640, 180}) || !d.buttons[3] || d.presses != 1 {
		t.Fatal(d)
	}
	e.Protected = []rect{{605, 160, 90, 40}}
	c.accept(e, now)
	if d.buttons[3] || d.presses != 1 {
		t.Fatal("must release near local controls")
	}
	e.Protected = nil
	e.Bounds.Width = 1281
	c.accept(e, now)
	e.Bounds = d.geometry()
	x = -1
	c.accept(e, now)
	if d.presses != 1 {
		t.Fatal("stale display geometry")
	}
	c.accept(packet{T: "relative", DX: 4000, DY: -4000, Bounds: d.geometry()}, now)
	if d.p != (point{1279, 0}) {
		t.Fatal(d.p)
	}
}
func TestKeyReleaseAndWatchdog(t *testing.T) {
	c, d, now := simulate()
	key := packet{T: "key", Code: "KeyA", Down: true, Focused: true, Bounds: d.geometry()}
	c.accept(key, now)
	if d.presses != 0 {
		t.Fatal("local foreground")
	}
	key.Focused = false
	c.accept(key, now)
	if !d.held['a'] {
		t.Fatal("key press")
	}
	c.expired(now.Add(4 * time.Second))
	c.accept(key, now.Add(4*time.Second))
	if d.held['a'] || d.presses != 1 {
		t.Fatal("lost heartbeat")
	}
	c.accept(packet{T: "pulse"}, now)
	c.accept(key, now)
	c.accept(packet{T: "reset"}, now)
	c.accept(packet{T: "text", Value: "中文", Bounds: d.geometry()}, now)
	if d.held['a'] || d.presses != 2 {
		t.Fatal("reset or unexpected automatic text conversion")
	}
}
func TestBoundedScroll(t *testing.T) {
	c, d, now := simulate()
	c.accept(packet{T: "wheel", DY: 40, Bounds: d.geometry()}, now)
	c.accept(packet{T: "wheel", DY: 40, Bounds: d.geometry()}, now)
	c.accept(packet{T: "wheel", DX: -4096, Bounds: d.geometry()}, now)
	if d.presses != 11 || d.buttons[5] || d.buttons[6] {
		t.Fatal("scroll", d)
	}
}
