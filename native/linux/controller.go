package main

import (
	"math"
	"strconv"
	"time"
)

type point struct{ x, y int }
type rect struct{ X, Y, Width, Height int }

func (r rect) contains(p point) bool {
	return r.Width > 0 && r.Height > 0 && p.x >= r.X && p.y >= r.Y && p.x < r.X+r.Width && p.y < r.Y+r.Height
}

type packet struct {
	T           string
	X, Y        *float64
	DX, DY      float64
	B           int
	Down        bool
	Code, Value string
	Bounds      rect
	Protected   []rect
	Focused     bool
}
type driver interface {
	geometry() rect
	cursor() (point, bool)
	move(point)
	button(int, bool)
	key(uint32, bool)
	flush()
}
type controller struct {
	display driver
	keys    map[uint32]bool
	buttons map[int]bool
	last    time.Time
	wheel   [2]float64
}

func controllerFor(display driver) *controller {
	return &controller{display: display, keys: map[uint32]bool{}, buttons: map[int]bool{}}
}
func (c *controller) release() {
	for key := range c.keys {
		c.display.key(key, false)
		delete(c.keys, key)
	}
	for b := range c.buttons {
		c.display.button(b, false)
		delete(c.buttons, b)
	}
	c.wheel = [2]float64{}
	c.display.flush()
}
func (c *controller) expired(at time.Time) bool {
	if at.Sub(c.last) > 3500*time.Millisecond {
		c.release()
		return true
	}
	return false
}
func validRatio(x float64) bool { return x >= 0 && x <= 1 }
func (c *controller) accept(p packet, at time.Time) {
	if p.T == "reset" {
		c.release()
		return
	}
	if p.T == "pulse" {
		c.last = at
		return
	}
	if c.expired(at) || len(p.Protected) > 32 || p.Bounds != c.display.geometry() || p.Bounds.X != 0 || p.Bounds.Y != 0 || p.Bounds.Width <= 0 || p.Bounds.Height <= 0 || p.Bounds.Width > 32767 || p.Bounds.Height > 32767 {
		c.release()
		return
	}
	defer c.display.flush()
	if p.Focused && len(c.keys) > 0 {
		c.release()
	}
	if p.T == "key" {
		key, ok := syms[p.Code]
		if !ok || p.Down == c.keys[key] || p.Down && p.Focused {
			return
		}
		if p.Down {
			c.keys[key] = true
		} else {
			delete(c.keys, key)
		}
		c.display.key(key, p.Down)
		return
	}
	if p.T != "move" && p.T != "relative" && p.T != "button" && p.T != "wheel" {
		return
	}
	if p.B < 0 || p.B > 4 || math.Abs(p.DX) > 4096 || math.Abs(p.DY) > 4096 {
		return
	}
	var pos point
	if p.X != nil || p.Y != nil {
		if p.X == nil || p.Y == nil || !validRatio(*p.X) || !validRatio(*p.Y) {
			return
		}
		pos = point{int(math.Round(*p.X * float64(p.Bounds.Width-1))), int(math.Round(*p.Y * float64(p.Bounds.Height-1)))}
	} else {
		if p.T == "move" {
			return
		}
		start, ok := c.display.cursor()
		if !ok || !p.Bounds.contains(start) {
			c.release()
			return
		}
		pos = start
	}
	if p.T == "relative" {
		pos.x = max(0, min(pos.x+int(math.Round(p.DX)), p.Bounds.Width-1))
		pos.y = max(0, min(pos.y+int(math.Round(p.DY)), p.Bounds.Height-1))
	}
	for _, r := range p.Protected {
		if r.Width <= 0 || r.Height <= 0 || r.contains(pos) {
			c.release()
			return
		}
	}
	if p.T == "move" || p.T == "relative" || p.X != nil {
		c.display.move(pos)
	}
	if p.T == "button" {
		b := []int{1, 2, 3, 8, 9}[p.B]
		if p.Down == c.buttons[b] {
			return
		}
		if p.Down {
			c.buttons[b] = true
		} else {
			delete(c.buttons, b)
		}
		c.display.button(b, p.Down)
	}
	if p.T == "wheel" {
		for i, d := range []float64{p.DY, p.DX} {
			if d*c.wheel[i] < 0 {
				c.wheel[i] = 0
			}
			c.wheel[i] += d
			ticks := int(c.wheel[i] / 80)
			c.wheel[i] -= float64(ticks * 80)
			b := 4 + i*2
			if ticks > 0 {
				b++
			}
			for j := 0; j < min(10, int(math.Abs(float64(ticks)))); j++ {
				c.display.button(b, true)
				c.display.button(b, false)
			}
		}
	}
}

// Keysyms are resolved against the current X keyboard map. Never replace that
// map, use the system clipboard, or convert text packets into key sequences.
var syms = map[string]uint32{
	"Backspace": 0xff08, "Tab": 0xff09, "Enter": 0xff0d, "Escape": 0xff1b, "Delete": 0xffff, "Space": 0x20,
	"Home": 0xff50, "ArrowLeft": 0xff51, "ArrowUp": 0xff52, "ArrowRight": 0xff53, "ArrowDown": 0xff54,
	"PageUp": 0xff55, "PageDown": 0xff56, "End": 0xff57, "Insert": 0xff63, "ContextMenu": 0xff67,
	"ShiftLeft": 0xffe1, "ShiftRight": 0xffe2, "ControlLeft": 0xffe3, "ControlRight": 0xffe4,
	"AltLeft": 0xffe9, "AltRight": 0xffea, "MetaLeft": 0xffeb, "MetaRight": 0xffec,
	"Semicolon": ';', "Equal": '=', "Comma": ',', "Minus": '-', "Period": '.', "Slash": '/', "Backquote": 96,
	"BracketLeft": '[', "Backslash": 92, "BracketRight": ']', "Quote": 39,
	"NumpadEnter": 0xff8d, "NumpadMultiply": 0xffaa, "NumpadAdd": 0xffab, "NumpadSubtract": 0xffad,
	"NumpadDecimal": 0xffae, "NumpadDivide": 0xffaf,
}

func init() {
	for i := 0; i < 26; i++ {
		syms["Key"+string(rune('A'+i))] = uint32('a' + i)
	}
	for i := 0; i < 10; i++ {
		syms["Digit"+strconv.Itoa(i)] = uint32('0' + i)
		syms["Numpad"+strconv.Itoa(i)] = uint32(0xffb0 + i)
	}
	for i := 1; i <= 24; i++ {
		syms["F"+strconv.Itoa(i)] = uint32(0xffbd + i)
	}
}
