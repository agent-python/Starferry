package main

import (
	"github.com/ebitengine/purego"
	"os"
)

type xdisplay struct {
	display, root uintptr
	screen        int32
	open          func(uintptr) uintptr
	closeDisplay  func(uintptr) int32
	rootWindow    func(uintptr) uintptr
	count         func(uintptr) int32
	index         func(uintptr) int32
	width, height func(uintptr, int32) int32
	query         func(uintptr, uintptr, *uintptr, *uintptr, *int32, *int32, *int32, *int32, *uint32) int32
	resolve       func(uintptr, uintptr) uint8
	flushEvents   func(uintptr) int32
	supported     func(uintptr, *int32, *int32, *int32, *int32) int32
	motion        func(uintptr, int32, int32, int32, uintptr) int32
	buttons, keys func(uintptr, uint32, int32, uintptr) int32
	pressed       map[uint32]uint32
}

func openDevice() (d *xdisplay) {
	if os.Geteuid() == 0 || os.Getenv("XDG_SESSION_TYPE") != "x11" || os.Getenv("WAYLAND_DISPLAY") != "" || !localX.MatchString(os.Getenv("DISPLAY")) {
		return nil
	}
	defer func() {
		if recover() != nil {
			d = nil
		}
	}()
	x11, err := purego.Dlopen("libX11.so.6", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return nil
	}
	test, err := purego.Dlopen("libXtst.so.6", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return nil
	}
	d = &xdisplay{pressed: map[uint32]uint32{}}
	purego.RegisterLibFunc(&d.open, x11, "XOpenDisplay")
	purego.RegisterLibFunc(&d.closeDisplay, x11, "XCloseDisplay")
	purego.RegisterLibFunc(&d.rootWindow, x11, "XDefaultRootWindow")
	purego.RegisterLibFunc(&d.count, x11, "XScreenCount")
	purego.RegisterLibFunc(&d.index, x11, "XDefaultScreen")
	purego.RegisterLibFunc(&d.width, x11, "XDisplayWidth")
	purego.RegisterLibFunc(&d.height, x11, "XDisplayHeight")
	purego.RegisterLibFunc(&d.query, x11, "XQueryPointer")
	purego.RegisterLibFunc(&d.resolve, x11, "XKeysymToKeycode")
	purego.RegisterLibFunc(&d.flushEvents, x11, "XFlush")
	purego.RegisterLibFunc(&d.supported, test, "XTestQueryExtension")
	purego.RegisterLibFunc(&d.motion, test, "XTestFakeMotionEvent")
	purego.RegisterLibFunc(&d.buttons, test, "XTestFakeButtonEvent")
	purego.RegisterLibFunc(&d.keys, test, "XTestFakeKeyEvent")
	d.display = d.open(0)
	if d.display == 0 {
		return nil
	}
	d.screen = d.index(d.display)
	d.root = d.rootWindow(d.display)
	var ev, failure, major, minor int32
	if d.count(d.display) != 1 || d.screen != 0 || d.root == 0 || d.supported(d.display, &ev, &failure, &major, &minor) == 0 {
		d.close()
		return nil
	}
	if _, ok := d.cursor(); !ok {
		d.close()
		return nil
	}
	return d
}
func (d *xdisplay) close() {
	if d.display != 0 {
		d.closeDisplay(d.display)
		d.display = 0
	}
}
func (d *xdisplay) geometry() rect {
	return rect{0, 0, int(d.width(d.display, d.screen)), int(d.height(d.display, d.screen))}
}
func (d *xdisplay) queryCursor() (point, uint32, bool) {
	var root, child uintptr
	var x, y, u, v int32
	var mask uint32
	ok := d.query(d.display, d.root, &root, &child, &x, &y, &u, &v, &mask)
	return point{int(x), int(y)}, mask, ok != 0 && root == d.root
}
func (d *xdisplay) cursor() (point, bool) { p, _, ok := d.queryCursor(); return p, ok }
func (d *xdisplay) move(p point)          { d.motion(d.display, d.screen, int32(p.x), int32(p.y), 0) }
func flag(v bool) int32 {
	if v {
		return 1
	}
	return 0
}
func (d *xdisplay) button(b int, down bool) { d.buttons(d.display, uint32(b), flag(down), 0) }
func (d *xdisplay) key(sym uint32, down bool) {
	// Keep the original keycode for key-up even if the layout changed mid-press.
	code := d.pressed[sym]
	if down {
		code = uint32(d.resolve(d.display, uintptr(sym)))
		if code == 0 {
			return
		}
		d.pressed[sym] = code
	} else {
		delete(d.pressed, sym)
	}
	if code != 0 {
		d.keys(d.display, code, flag(down), 0)
	}
}
func (d *xdisplay) flush() { d.flushEvents(d.display) }
