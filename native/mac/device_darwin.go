package main

import (
	"github.com/ebitengine/purego"
	"runtime"
)

type quartz struct {
	allowed    func() bool
	create     func(uintptr) uintptr
	location   func(uintptr) point
	newKey     func(uintptr, uint16, bool) uintptr
	setText    func(uintptr, int, *uint16)
	setFlags   func(uintptr, uint64)
	newMouse   func(uintptr, uint32, point, uint32) uintptr
	setInteger func(uintptr, uint32, int64)
	newWheel   func(uintptr, uint32, uint32, int32, int32, int32) uintptr
	post       func(uint32, uintptr)
	free       func(uintptr)
}

func makeDevice() device {
	cg, err := purego.Dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return nil
	}
	cf, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return nil
	}
	q := new(quartz)
	purego.RegisterLibFunc(&q.allowed, cg, "CGPreflightPostEventAccess")
	purego.RegisterLibFunc(&q.create, cg, "CGEventCreate")
	purego.RegisterLibFunc(&q.location, cg, "CGEventGetLocation")
	purego.RegisterLibFunc(&q.newKey, cg, "CGEventCreateKeyboardEvent")
	purego.RegisterLibFunc(&q.setText, cg, "CGEventKeyboardSetUnicodeString")
	purego.RegisterLibFunc(&q.setFlags, cg, "CGEventSetFlags")
	purego.RegisterLibFunc(&q.newMouse, cg, "CGEventCreateMouseEvent")
	purego.RegisterLibFunc(&q.setInteger, cg, "CGEventSetIntegerValueField")
	purego.RegisterLibFunc(&q.newWheel, cg, "CGEventCreateScrollWheelEvent2")
	purego.RegisterLibFunc(&q.post, cg, "CGEventPost")
	purego.RegisterLibFunc(&q.free, cf, "CFRelease")
	return q
}

func (q *quartz) permitted() bool { return q.allowed() }
func (q *quartz) cursor() point {
	event := q.create(0)
	if event == 0 {
		return point{1e7, 1e7}
	}
	defer q.free(event)
	return q.location(event)
}
func (q *quartz) emit(event uintptr, flags uint64) {
	if event == 0 {
		return
	}
	defer q.free(event)
	q.setFlags(event, flags)
	q.post(0, event)
}
func (q *quartz) mouse(kind, button uint32, pos point, flags uint64, clicks int64) {
	ev := q.newMouse(0, kind, pos, button)
	if ev != 0 && clicks > 0 {
		q.setInteger(ev, 1, clicks)
	}
	q.emit(ev, flags)
}
func (q *quartz) scroll(x, y int32, flags uint64) {
	if x != 0 || y != 0 {
		q.emit(q.newWheel(0, 0, 2, y, x, 0), flags)
	}
}
func (q *quartz) keyboard(key uint16, down bool, flags uint64) {
	q.emit(q.newKey(0, key, down), flags)
}
func (q *quartz) text(units []uint16) {
	if len(units) == 0 {
		return
	}
	for _, down := range []bool{true, false} {
		ev := q.newKey(0, 0, down)
		if ev == 0 {
			continue
		}
		q.setText(ev, len(units), &units[0])
		runtime.KeepAlive(units)
		q.emit(ev, 0)
	}
}
