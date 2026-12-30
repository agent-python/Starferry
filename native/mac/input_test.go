package main

import (
	"os"
	"strings"
	"testing"
	"time"
	"unicode/utf16"
)

type event struct {
	kind, b uint32
	key     uint16
	down    bool
	click   int64
	flags   uint64
	point   point
	x, y    int32
	value   string
}
type recorder struct {
	pos    point
	events []event
	denied bool
}

func (r *recorder) permitted() bool { return !r.denied }
func (r *recorder) cursor() point   { return r.pos }
func (r *recorder) mouse(k, b uint32, p point, flags uint64, n int64) {
	r.pos = p
	r.events = append(r.events, event{kind: k, b: b, point: p, flags: flags, click: n})
}
func (r *recorder) scroll(x, y int32, flags uint64) {
	r.events = append(r.events, event{x: x, y: y, flags: flags})
}
func (r *recorder) keyboard(k uint16, down bool, flags uint64) {
	r.events = append(r.events, event{key: k, down: down, flags: flags})
}
func (r *recorder) text(u []uint16) {
	r.events = append(r.events, event{value: string(utf16.Decode(u))})
}
func num(n float64) *float64 { return &n }

var display = rect{-1600, -900, 1600, 900}

func TestPositionAndClicks(t *testing.T) {
	r := new(recorder)
	c := newController(r)
	now := time.Now()
	send := func(v packet) { v.Bounds = display; c.input(v, now); now = now.Add(time.Millisecond * 50) }
	send(packet{T: "move", X: num(0), Y: num(0)})
	if r.pos != (point{-1600, -900}) {
		t.Fatal(r.pos)
	}
	send(packet{T: "button", Down: true, B: 2})
	send(packet{T: "button", Down: true, B: 2})
	send(packet{T: "relative", DX: 2000, DY: 1200})
	send(packet{T: "button", Down: false, B: 2})
	if len(r.events) != 4 || r.events[1].kind != 3 || r.events[2].kind != 7 || r.events[3].kind != 4 || r.pos != (point{-1, -1}) {
		t.Fatal(r.events)
	}
	for i := int64(1); i <= 2; i++ {
		send(packet{T: "button", Down: true, B: 0, X: num(0.5), Y: num(0.5)})
		send(packet{T: "button", Down: false, B: 0})
		if r.events[len(r.events)-1].click != i {
			t.Fatal("click count", r.events)
		}
	}
	send(packet{T: "wheel", DX: 32, DY: -23})
	if v := r.events[8]; v.x != -32 || v.y != 23 {
		t.Fatal(v)
	}
}

func TestProtectedAreas(t *testing.T) {
	r := new(recorder)
	c := newController(r)
	send := func(v packet) { v.Bounds = display; v.Protected = []rect{{-40, -40, 40, 40}}; c.input(v, time.Now()) }
	send(packet{T: "button", Down: true})
	send(packet{T: "move", X: num(1.01), Y: num(1)})
	send(packet{T: "move", X: num(1), Y: num(1)})
	send(packet{T: "text", Value: "no", Focused: true})
	send(packet{T: "key", Code: "Enter", Down: true, Focused: true})
	send(packet{T: "key", Code: "Other", Down: true})
	send(packet{T: "move", X: num(.5)})
	if len(r.events) != 0 {
		t.Fatal(r.events)
	}
	send(packet{T: "button", Down: true, X: num(0), Y: num(0)})
	send(packet{T: "move", X: num(1), Y: num(1)})
	if len(r.events) != 2 || r.events[1].kind != 2 || r.pos != (point{-1600, -900}) || len(c.buttons) != 0 {
		t.Fatal(r.events)
	}
}

func TestKeyAndText(t *testing.T) {
	r := new(recorder)
	c := newController(r)
	send := func(v packet) { v.Bounds = display; c.input(v, time.Now()) }
	send(packet{T: "key", Code: "MetaLeft", Down: true})
	send(packet{T: "key", Code: "KeyC", Down: true})
	send(packet{T: "key", Code: "KeyC", Down: true})
	send(packet{T: "text", Value: "ignored"})
	send(packet{T: "key", Code: "KeyC", Down: false, Focused: true})
	send(packet{T: "key", Code: "MetaLeft", Down: false})
	if len(r.events) != 4 || r.events[1].flags != 1<<20 || r.events[1].key != 8 || r.events[2].down || r.events[3].flags != 0 {
		t.Fatal(r.events)
	}
	value := strings.Repeat("渡", 19) + "🌍" + "文字"
	send(packet{T: "text", Value: value})
	send(packet{T: "text", Value: strings.Repeat("🌍", 601)})
	if len(r.events) != 6 || r.events[4].value+r.events[5].value != value {
		t.Fatal("broken UTF-16")
	}
}

func TestLossAndReset(t *testing.T) {
	r := new(recorder)
	c := newController(r)
	then := time.Now()
	start := packet{T: "key", Code: "ShiftRight", Down: true, Bounds: display}
	c.input(start, then)
	c.input(packet{T: "button", X: num(.1), Y: num(.5), Down: true, Bounds: display}, then)
	stale := then.Add(4 * time.Second)
	if !monitor(c, stale) || len(r.events) != 4 || len(c.keys) != 0 || len(c.buttons) != 0 {
		t.Fatal(r.events)
	}
	c.input(start, stale)
	if len(r.events) != 4 {
		t.Fatal("stale input")
	}
	c.input(packet{T: "pulse"}, stale)
	c.input(start, stale)
	c.input(packet{T: "reset"}, stale)
	if len(r.events) != 6 || r.events[5].down {
		t.Fatal(r.events)
	}
	r.denied = true
	if monitor(c, stale) {
		t.Fatal("lost permission")
	}
}

func TestPipeClosure(t *testing.T) {
	for _, tail := range []string{"", "{bad}\n", "{}{}\n", strings.Repeat("a", 21000) + "\n", `{"random":true}` + "\n"} {
		r := new(recorder)
		const key = `{"t":"key","code":"KeyA","down":true,"bounds":{"x":0,"y":0,"width":400,"height":400}}`
		supervise(os.Getppid(), r, strings.NewReader(key+"\n"+tail))
		if len(r.events) != 2 || !r.events[0].down || r.events[1].down {
			t.Fatal("release missing on disconnect")
		}
	}
}
