package main

import (
	"context"
	"github.com/godbus/dbus/v5"
	"os"
	"time"
)

const service = "org.freedesktop.login1"
const sessionInterface = service + ".Session"

type sessionState struct {
	system, user        *dbus.Conn
	path                dbus.ObjectPath
	saver               string
	saverPath           dbus.ObjectPath
	locked, saverSignal chan *dbus.Signal
	unverified          bool
}

func (s *sessionState) close() {
	if s.system != nil {
		s.system.Close()
	}
	if s.user != nil {
		s.user.Close()
	}
}
func (s *sessionState) info(ctx context.Context) (login, bool) {
	var props map[string]dbus.Variant
	var result login
	err := s.system.Object(service, s.path).CallWithContext(ctx, "org.freedesktop.DBus.Properties.GetAll", dbus.FlagNoAutoStart, sessionInterface).Store(&props)
	if err != nil {
		return result, false
	}
	var user struct {
		ID   uint32
		Path dbus.ObjectPath
	}
	if dbus.Store([]any{props["User"].Value()}, &user) != nil {
		return result, false
	}
	result.uid = user.ID
	for key, dest := range map[string]any{"Active": &result.active, "Remote": &result.remote, "LockedHint": &result.locked, "Class": &result.class, "Type": &result.kind, "Display": &result.screen} {
		value, exists := props[key]
		if !exists || value.Store(dest) != nil {
			return result, false
		}
	}
	return result, true
}
func (s *sessionState) idle(ctx context.Context) (bool, bool) {
	var active bool
	err := s.user.Object(s.saver, s.saverPath).CallWithContext(ctx, s.saver+".GetActive", dbus.FlagNoAutoStart).Store(&active)
	return !active, err == nil
}
func (s *sessionState) safe(ctx context.Context) bool {
	// The logind and screensaver queries use independent buses. Overlap the
	// two round trips without extending the deadline or skipping either check.
	type answer struct{ clear, ok bool }
	idle := make(chan answer, 1)
	go func() {
		clear, ok := s.idle(ctx)
		idle <- answer{clear, ok}
	}()
	state, ok := s.info(ctx)
	response := <-idle
	s.unverified = !ok || !response.ok || ctx.Err() != nil
	return !s.unverified && response.clear && state.eligible(uint32(os.Getuid()), os.Getenv("DISPLAY"), os.Getenv("XDG_SESSION_TYPE"), os.Getenv("WAYLAND_DISPLAY"))
}
func (s *sessionState) check() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 450*time.Millisecond)
	defer cancel()
	return s.safe(ctx)
}
func (s *sessionState) signalled() bool {
	select {
	case signal, ok := <-s.locked:
		if !ok || signal == nil {
			return true
		}
		if signal.Path == s.path && signal.Name == sessionInterface+".Lock" {
			return true
		}
	case signal, ok := <-s.saverSignal:
		if !ok || signal == nil {
			return true
		}
		if signal.Path == s.saverPath && signal.Name == s.saver+".ActiveChanged" && len(signal.Body) == 1 && signal.Body[0] == true {
			return true
		}
	default:
	}
	return false
}
func (s *sessionState) start() bool {
	if os.Getuid() == 0 || os.Getuid() != os.Geteuid() || os.Getenv("XDG_SESSION_TYPE") != "x11" || os.Getenv("WAYLAND_DISPLAY") != "" ||
		!localX.MatchString(os.Getenv("DISPLAY")) || os.Getenv("DBUS_SESSION_BUS_ADDRESS") == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2100*time.Millisecond)
	defer cancel()
	var err error
	s.system, err = dbus.ConnectSystemBus()
	if err != nil {
		return false
	}
	manager := s.system.Object(service, "/org/freedesktop/login1")
	if manager.CallWithContext(ctx, service+".Manager.GetSessionByPID", dbus.FlagNoAutoStart, uint32(os.Getpid())).Store(&s.path) != nil {
		return false
	}
	s.user, err = dbus.ConnectSessionBus()
	if err != nil {
		return false
	}
	found := false
	for _, choice := range []struct {
		service string
		path    dbus.ObjectPath
	}{
		{"org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"},
		{"org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver"},
		{"org.freedesktop.ScreenSaver", "/ScreenSaver"},
		{"org.cinnamon.ScreenSaver", "/org/cinnamon/ScreenSaver"},
	} {
		s.saver = choice.service
		s.saverPath = choice.path
		clear, available := s.idle(ctx)
		if !available {
			continue
		}
		if !clear {
			return false
		}
		found = true
		break
	}
	if !found {
		return false
	}
	s.locked = make(chan *dbus.Signal, 16)
	s.system.Signal(s.locked)
	s.saverSignal = make(chan *dbus.Signal, 16)
	s.user.Signal(s.saverSignal)
	if s.system.AddMatchSignalContext(ctx, dbus.WithMatchSender(service), dbus.WithMatchObjectPath(s.path), dbus.WithMatchInterface(sessionInterface), dbus.WithMatchMember("Lock")) != nil {
		return false
	}
	if s.user.AddMatchSignalContext(ctx, dbus.WithMatchSender(s.saver), dbus.WithMatchObjectPath(s.saverPath), dbus.WithMatchInterface(s.saver), dbus.WithMatchMember("ActiveChanged")) != nil {
		return false
	}
	return s.safe(ctx) && !s.signalled()
}
