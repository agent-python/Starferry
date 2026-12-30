package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"github.com/godbus/dbus/v5"
	"os"
	"os/exec"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

type fixture struct{ locked atomic.Bool }

const fixturePath = dbus.ObjectPath("/org/freedesktop/login1/session/test")

func (f *fixture) GetSessionByPID(pid uint32) (dbus.ObjectPath, *dbus.Error) { return fixturePath, nil }
func (f *fixture) GetActive() (bool, *dbus.Error)                            { return f.locked.Load(), nil }
func (f *fixture) GetAll(iface string) (map[string]dbus.Variant, *dbus.Error) {
	props := map[string]any{
		"User": struct {
			UID  uint32
			Path dbus.ObjectPath
		}{uint32(os.Getuid()), "/org/freedesktop/login1/user/test"},
		"Class": "user", "Type": "x11", "Display": ":1", "Active": true, "Remote": false, "LockedHint": f.locked.Load(),
	}
	result := map[string]dbus.Variant{}
	for k, v := range props {
		result[k] = dbus.MakeVariant(v)
	}
	return result, nil
}
func TestIsolatedXvfb(t *testing.T) {
	// This test must run only on the empty, network-isolated QEMU test desktop.
	// Never interact with a developer's display or an existing login manager.
	if os.Getenv("STARFERRY_QEMU_INPUT_TEST") != "1" {
		t.Skip("requires a dedicated QEMU guest")
	}
	name, _ := os.Hostname()
	if name != "starferry-test-only" || os.Getuid() != 1000 || os.Getenv("DISPLAY") != ":1" || os.Getenv("DBUS_SYSTEM_BUS_ADDRESS") != os.Getenv("DBUS_SESSION_BUS_ADDRESS") || os.Getenv("DBUS_SESSION_BUS_ADDRESS") == "" {
		t.Fatal("fixture environment required")
	}
	raw, err := os.ReadFile("/run/starferry-xvfb-pid")
	if err != nil {
		t.Fatal(err)
	}
	pid, err := strconv.Atoi(string(bytes.TrimSpace(raw)))
	if err != nil {
		t.Fatal(err)
	}
	cmdline, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	if err != nil || !bytes.HasPrefix(cmdline, []byte("Xvfb\x00:1\x00-screen\x000\x001440x900x24\x00-nolisten\x00tcp\x00")) {
		t.Fatal("isolated Xvfb required")
	}
	bus, err := dbus.ConnectSessionBus()
	if err != nil {
		t.Fatal(err)
	}
	defer bus.Close()
	f := new(fixture)
	const saver = "org.gnome.ScreenSaver"
	const saverPath = "/org/gnome/ScreenSaver"
	for _, serviceName := range []string{service, saver} {
		response, err := bus.RequestName(serviceName, dbus.NameFlagDoNotQueue)
		if err != nil || response != dbus.RequestNameReplyPrimaryOwner {
			t.Fatal("dedicated empty test bus required")
		}
	}
	if bus.Export(f, "/org/freedesktop/login1", service+".Manager") != nil || bus.Export(f, fixturePath, "org.freedesktop.DBus.Properties") != nil || bus.Export(f, saverPath, saver) != nil {
		t.Fatal("fixture service export")
	}
	display := openDevice()
	if display == nil {
		t.Fatal("libX11 or XTEST unavailable")
	}
	defer display.close()
	if display.geometry() != (rect{0, 0, 1440, 900}) {
		t.Fatal("display shape")
	}
	status := new(sessionState)
	if !status.start() {
		t.Fatal("session fixture refused")
	}
	if !status.check() {
		t.Fatal("initial logind check")
	}
	defer status.close()
	// Optionally supply the same test bus to the desktop integration fixture.
	if os.Getenv("STARFERRY_QEMU_LOCK_SERVICE") == "1" {
		const dir = "/run/user/1000/"
		if err := os.WriteFile(dir+"guard-up", []byte("ready"), 0600); err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 1400; i++ {
			if _, err := os.Stat(dir + "lock-now"); err == nil {
				f.locked.Store(true)
				if err := bus.Emit(fixturePath, sessionInterface+".Lock"); err != nil {
					t.Fatal(err)
				}
				time.Sleep(4 * time.Second)
				return
			}
			time.Sleep(200 * time.Millisecond)
		}
		t.Fatal("desktop did not send lock")
	}
	for _, observe := range []bool{true, false} {
		args := []string{strconv.Itoa(os.Getpid())}
		if observe {
			args = append(args, "--observe")
		}
		child := exec.Command("/opt/starferry/resources/native/StarInput", args...)
		pipe, err := child.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		defer pipe.Close()
		out, err := child.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		child.Stderr = os.Stderr
		if err := child.Start(); err != nil {
			t.Fatal(err)
		}
		reader := bufio.NewScanner(out)
		if !reader.Scan() || reader.Text() != "ready" {
			t.Fatal("child startup", reader.Text())
		}
		if observe {
			if err := bus.Emit(fixturePath, sessionInterface+".Lock"); err != nil {
				t.Fatal(err)
			}
		} else {
			send := json.NewEncoder(pipe)
			x, y := .25, .75
			for _, e := range []packet{{T: "pulse"}, {T: "button", B: 0, Down: true, X: &x, Y: &y}, {T: "key", Code: "ShiftLeft", Down: true}} {
				e.Bounds = display.geometry()
				if err := send.Encode(e); err != nil {
					t.Fatal(err)
				}
			}
			deadline := time.Now().Add(5 * time.Second)
			for {
				p, mask, ok := display.queryCursor()
				if ok && p == (point{360, 674}) && mask&257 == 257 {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("expected isolated pointer, left mouse and shift", p, mask)
				}
				time.Sleep(25 * time.Millisecond)
			}
			t.Log("XTEST virtual pointer, mouse button and Shift verified")
			f.locked.Store(true)
			if err := bus.Emit(saverPath, saver+".ActiveChanged", true); err != nil {
				t.Fatal(err)
			}
		}
		if !reader.Scan() || reader.Text() != "blocked" {
			t.Fatal("missing lock notification", reader.Text())
		}
		if err := child.Wait(); err != nil {
			t.Fatal(err)
		}
		if _, mask, ok := display.queryCursor(); !ok || mask&257 != 0 {
			t.Fatal("must release Shift and button on lock")
		}
	}
	if status.check() {
		t.Fatal("lock ignored")
	}
	t.Log("lock, screensaver and input release verified")
}
