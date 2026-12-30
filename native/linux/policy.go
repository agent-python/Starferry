package main

import (
	"regexp"
	"strings"
)

var localX = regexp.MustCompile("^:[0-9]{1,5}([.]0)?$")

type login struct {
	uid    uint32
	screen string
	kind   string
	remote bool
	active bool
	locked bool
	class  string
}

func (s login) eligible(uid uint32, display, session, wayland string) bool {
	return uid != 0 && uid == s.uid && s.active && !s.remote && !s.locked && s.class == "user" &&
		wayland == "" && session == "x11" && s.kind == "x11" && localX.MatchString(display) &&
		(s.screen == "" || strings.TrimSuffix(s.screen, ".0") == strings.TrimSuffix(display, ".0"))
}
