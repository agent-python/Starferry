package main

import (
	"math"
	"time"
	"unicode/utf16"
)

// Quartz's global display coordinate space uses points, matching Electron's macOS display bounds.
type point struct{ X, Y float64 }
type rect struct{ X, Y, Width, Height int }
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
type device interface {
	permitted() bool
	cursor() point
	mouse(kind, button uint32, pos point, flags uint64, clicks int64)
	scroll(x, y int32, flags uint64)
	keyboard(key uint16, down bool, flags uint64)
	text(units []uint16)
}
type controller struct {
	out     device
	keys    map[uint16]bool
	buttons map[uint32]bool
	beat    time.Time
	last    position
}
type position struct {
	at     time.Time
	where  point
	button uint32
	count  int64
}

func newController(d device) *controller {
	return &controller{out: d, keys: map[uint16]bool{}, buttons: map[uint32]bool{}, beat: time.Now()}
}
func (r rect) valid() bool {
	return r.Width > 0 && r.Width <= 65536 && r.Height > 0 && r.Height <= 65536 && r.X >= -100000 && r.X <= 100000 && r.Y >= -100000 && r.Y <= 100000
}
func (r rect) includes(p point) bool {
	return p.X >= float64(r.X) && p.X < float64(r.X+r.Width) && p.Y >= float64(r.Y) && p.Y < float64(r.Y+r.Height)
}
func (r rect) project(x, y float64) point {
	return point{float64(r.X) + math.Round(x*float64(r.Width-1)), float64(r.Y) + math.Round(y*float64(r.Height-1))}
}
func (r rect) limit(p point) point {
	return point{max(float64(r.X), min(float64(r.X+r.Width-1), p.X)), max(float64(r.Y), min(float64(r.Y+r.Height-1), p.Y))}
}
func (c *controller) flags() uint64 {
	var f uint64
	for key := range c.keys {
		f |= modifier(key)
	}
	return f
}
func eventType(button uint32, down bool) uint32 {
	kind := uint32(25)
	if button == 0 {
		kind = 1
	} else if button == 1 {
		kind = 3
	}
	if !down {
		kind++
	}
	return kind
}
func (c *controller) release() {
	for k := range c.keys {
		delete(c.keys, k)
		c.out.keyboard(k, false, c.flags())
	}
	for b := range c.buttons {
		delete(c.buttons, b)
		c.out.mouse(eventType(b, false), b, c.out.cursor(), 0, 1)
	}
	c.last = position{}
}
func validUnit(n float64) bool { return n >= 0 && n <= 1 }

func (c *controller) input(e packet, now time.Time) {
	if e.T == "reset" {
		c.release()
		return
	}
	if e.T == "pulse" {
		c.beat = now
		return
	}
	if now.Sub(c.beat) > 3500*time.Millisecond || !e.Bounds.valid() || len(e.Protected) > 32 {
		c.release()
		return
	}
	if e.T == "key" {
		key, ok := codes[e.Code]
		if !ok {
			return
		}
		if e.Down {
			if e.Focused || c.keys[key] {
				return
			}
			c.keys[key] = true
		} else {
			if !c.keys[key] {
				return
			}
			delete(c.keys, key)
		}
		c.out.keyboard(key, e.Down, c.flags())
		return
	}
	if e.T == "text" {
		units := utf16.Encode([]rune(e.Value))
		if e.Focused || len(units) == 0 || len(units) > 1200 || c.flags() != 0 {
			return
		}
		for len(units) > 0 {
			n := min(len(units), 20)
			if n < len(units) && units[n-1] >= 0xd800 && units[n-1] <= 0xdbff {
				n--
			}
			c.out.text(units[:n])
			units = units[n:]
		}
		return
	}
	if math.Abs(e.DX) > 4096 || math.Abs(e.DY) > 4096 || e.B < 0 || e.B > 4 {
		return
	}
	p := c.out.cursor()
	if e.X != nil || e.Y != nil {
		if e.X == nil || e.Y == nil || !validUnit(*e.X) || !validUnit(*e.Y) {
			return
		}
		p = e.Bounds.project(*e.X, *e.Y)
	} else if e.T == "move" {
		return
	}
	if e.T == "relative" {
		p = e.Bounds.limit(point{p.X + e.DX, p.Y + e.DY})
	}
	blocked := !e.Bounds.includes(p)
	for _, window := range e.Protected {
		if !window.valid() || window.includes(p) {
			blocked = true
			break
		}
	}
	if blocked {
		if len(c.buttons) > 0 {
			c.release()
		}
		return
	}
	switch e.T {
	case "move", "relative":
		var kind, button uint32 = 5, 0
		for _, b := range []uint32{0, 1, 2, 3, 4} {
			if c.buttons[b] {
				kind, button = 27, b
				if b == 0 {
					kind = 6
				} else if b == 1 {
					kind = 7
				}
				break
			}
		}
		c.out.mouse(kind, button, p, c.flags(), 0)
	case "wheel":
		c.out.scroll(int32(math.Round(-e.DX)), int32(math.Round(-e.DY)), c.flags())
	case "button":
		b := []uint32{0, 2, 1, 3, 4}[e.B]
		if e.Down == c.buttons[b] {
			return
		}
		if e.Down {
			c.buttons[b] = true
			count := int64(1)
			if b == c.last.button && now.Sub(c.last.at) < 450*time.Millisecond &&
				math.Hypot(c.last.where.X-p.X, c.last.where.Y-p.Y) < 5 && c.last.count < 3 {
				count = c.last.count + 1
			}
			c.last = position{now, p, b, count}
		} else {
			delete(c.buttons, b)
		}
		c.out.mouse(eventType(b, e.Down), b, p, c.flags(), max(int64(1), c.last.count))
	}
}
