package main

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

const sourceKey = "web:selection"
const requestTime = 60 * time.Second
const recoverTime = 25 * time.Second

type input struct {
	from *websocket.Conn
	data []byte
	ip   string
}

func eventsFrom(ctx context.Context, c *websocket.Conn, ip string, to chan<- input) {
	// One reader for each socket, all application writes are serialized by room.run.
	emit := func(data []byte) bool {
		select {
		case to <- input{c, data, ip}:
			return true
		case <-ctx.Done():
			return false
		}
	}
	defer emit(nil)
	extend := func() error { return c.SetReadDeadline(time.Now().Add(deadline)) }
	c.SetPongHandler(func(string) error { return extend() })
	if ip == "owner" {
		_ = extend()
	}
	count, mark := 0, time.Now()
	for {
		kind, data, err := c.ReadMessage()
		if err != nil || kind != websocket.TextMessage || len(data) == 0 || len(data) > wireLimit || !utf8.Valid(data) {
			return
		}
		if count == 0 {
			_ = extend()
		}
		if time.Since(mark) >= 10*time.Second {
			count = 0
			mark = time.Now()
		}
		count++
		if count > 220 || ctx.Err() != nil || !emit(data) {
			return
		}
	}
}

func validName(s string) bool {
	if s == "" || s != strings.TrimSpace(s) || len(s) > 160 || len(utf16.Encode([]rune(s))) > 40 {
		return false
	}
	for _, r := range s {
		if r < 32 || r == 127 || r >= 0x2028 && r <= 0x202e || r >= 0x2066 && r <= 0x2069 {
			return false
		}
	}
	return true
}

type permissions struct {
	Control     bool `json:"control"`
	Files       bool `json:"files"`
	Clipboard   bool `json:"clipboard"`
	SystemAudio bool `json:"systemAudio"`
	Voice       bool `json:"voice"`
	Record      bool `json:"record"`
}

func restrict(asked permissions, files bool) permissions {
	if files {
		return permissions{Files: true}
	}
	asked.Control = false
	asked.SystemAudio = false
	return asked
}

type picture struct{ Width, Height int }
type rtcSignal struct {
	Kind, SDP, Type, Candidate string
	SDPMid, UsernameFragment   *string
	SDPMLineIndex              *int
}

func (s rtcSignal) filtered(offer bool) fields {
	if s.Kind == "description" {
		if (s.Type != "offer" && s.Type != "answer") || (s.Type == "offer") != offer || len(s.SDP) == 0 || len(s.SDP) > 72*1024 {
			return nil
		}
		return fields{"kind": s.Kind, "type": s.Type, "sdp": s.SDP}
	}
	if s.Kind != "ice" || len(s.Candidate) > 2000 ||
		s.SDPMid != nil && len(*s.SDPMid) > 20 || s.UsernameFragment != nil && len(*s.UsernameFragment) > 256 ||
		s.SDPMLineIndex != nil && (*s.SDPMLineIndex < 0 || *s.SDPMLineIndex > 64) {
		return nil
	}
	return fields{"kind": "ice", "candidate": s.Candidate, "sdpMid": s.SDPMid, "sdpMLineIndex": s.SDPMLineIndex, "usernameFragment": s.UsernameFragment}
}

type message struct {
	Type, Op, ID, Name, Code, Mode, Target, Ticket, Paired string
	Version                                                int
	Grants                                                 *permissions
	Paused                                                 *bool
	Signal                                                 rtcSignal
	Source                                                 *picture
}

type room struct {
	networkChanged                    func() bool
	owner, guest                      *websocket.Conn
	name, origin, fingerprint, device string
	pin, secret                       string
	expires, until                    int64
	request, remote, mode             string
	pendingUntil                      int64
	live, canResume, paused           bool
	selected, resume                  string
	recoverUntil                      int64
	epoch                             int
	grants                            permissions
	attempts                          map[string][]int64
	now                               func() int64
	reason                            string
}

func newRoom(owner *websocket.Conn, name, origin, fp string) *room {
	return &room{owner: owner, name: name, origin: origin, fingerprint: fp, device: newID(), until: time.Now().Add(duration).UnixMilli(),
		attempts: map[string][]int64{}, now: func() int64 { return time.Now().UnixMilli() }}
}

func (r *room) writeOwner(value fields) {
	if !send(r.owner, value) {
		r.reason = "共享页面已关闭"
	}
}
func (r *room) event(value fields) { r.writeOwner(fields{"op": "event", "message": value}) }
func (r *room) writeViewer(value fields) {
	if r.guest != nil && !send(r.guest, value) {
		r.guest.Close()
	}
}
func reject(c *websocket.Conn, reason string) {
	if c != nil {
		send(c, fields{"type": "end", "message": reason})
		c.Close()
	}
}
func (r *room) publish() {
	if r.live {
		return
	}
	listing := fields{"op": "listing", "id": r.device, "pin": r.pin, "secret": r.secret, "expires": r.expires, "until": r.until,
		"lan": fields{"origin": r.origin, "fingerprint": r.fingerprint}}
	if r.request != "" {
		listing["pending"] = fields{"id": r.request, "name": r.remote, "mode": r.mode, "until": r.pendingUntil}
	}
	r.writeOwner(listing)
}
func (r *room) rotate(reason string) {
	if r.live {
		return
	}
	previous := r.guest
	r.guest = nil
	r.request = ""
	r.pendingUntil = 0
	r.mode = ""
	r.remote = ""
	r.pin = newPIN()
	r.secret = randomCode(24)
	r.expires = r.now() + launchTTL.Milliseconds()
	reject(previous, reason)
	r.publish()
}

func (r *room) allowed(ip string) bool {
	minute := r.now() - 60000
	count := 0
	for key, samples := range r.attempts {
		for len(samples) > 0 && samples[0] <= minute {
			samples = samples[1:]
		}
		if len(samples) == 0 {
			delete(r.attempts, key)
		} else {
			r.attempts[key] = samples
			count += len(samples)
		}
	}
	if count >= 30 || len(r.attempts[ip]) >= 5 {
		return false
	}
	r.attempts[ip] = append(r.attempts[ip], r.now())
	return true
}

func (r *room) join(c *websocket.Conn, ip string, m message) {
	if r.live || r.request != "" {
		reject(c, "当前协助已有访客")
		return
	}
	if !r.allowed(ip) {
		reject(c, "申请过于频繁，请稍后重试")
		return
	}
	if m.Type != "join" || m.Version != 1 || !validName(m.Name) || (m.Target != "" && m.Target != r.device) || m.Paired != "" ||
		(m.Mode != "control" && m.Mode != "watch" && m.Mode != "files") ||
		!equal(m.Code, r.pin) && !equal(m.Code, r.secret) {
		reject(c, "设备信息或验证码无效，请重新获取邀请")
		return
	}
	r.guest = c
	r.request = randomCode(18)
	r.mode = m.Mode
	if r.mode == "control" {
		r.mode = "watch"
	}
	r.remote = m.Name
	r.pendingUntil = r.now() + requestTime.Milliseconds()
	r.writeViewer(fields{"type": "waiting", "until": r.pendingUntil})
	r.publish()
}
func (r *room) approve(msg message) {
	files := r.mode == "files"
	source := msg.Source
	if msg.Grants == nil || files != (source == nil) ||
		source != nil && (source.Width < 1 || source.Height < 1 || source.Width > 32768 || source.Height > 32768) {
		r.reason = "画面与授权范围不符"
		return
	}
	r.live = true
	r.epoch = 1
	r.pendingUntil = 0
	r.secret = ""
	r.pin = ""
	r.resume = randomCode(32)
	r.grants = restrict(*msg.Grants, files)
	displays := []fields{}
	if !files {
		r.selected = sourceKey
		displays = append(displays, fields{"id": sourceKey, "name": "浏览器共享画面", "width": source.Width, "height": source.Height, "primary": true, "canInput": false, "kind": "window"})
	}
	base := fields{"id": r.request, "hostId": r.device, "mode": r.mode, "remoteName": r.name, "grants": r.grants, "displays": displays, "selected": r.selected, "paused": false,
		"epoch": 1, "grid": false, "ice": []string{}, "relayOnly": false, "since": r.now(), "route": "lan"}
	r.writeViewer(fields{"type": "start", "info": base, "ticket": r.resume})
	base["remoteName"] = r.remote
	r.event(fields{"type": "start", "info": base})
}
func (r *room) state(restored bool) {
	value := fields{"type": "state", "id": r.request, "grants": r.grants, "paused": r.paused, "epoch": r.epoch, "selected": r.selected}
	if r.recoverUntil > 0 {
		value["recoveringUntil"] = r.recoverUntil
	}
	r.event(value)
	if restored {
		value["ticket"] = r.resume
	}
	r.writeViewer(value)
}
func (r *room) lost() {
	r.guest = nil
	if !r.live {
		r.rotate("")
		return
	}
	if !r.canResume {
		r.reason = "访客已离开"
		return
	}
	r.paused = true
	r.epoch++
	r.recoverUntil = r.now() + recoverTime.Milliseconds()
	r.state(false)
}
func (r *room) restore(c *websocket.Conn, m message) {
	if !r.live || !r.canResume || m.ID != r.request || m.Target != r.device || !equal(m.Ticket, r.resume) {
		reject(c, "恢复凭证已过期")
		return
	}
	previous := r.guest
	r.guest = c
	r.resume = randomCode(32)
	r.epoch++
	r.recoverUntil = 0
	if previous != nil {
		previous.Close()
		r.paused = true
	}
	r.state(true)
}
func (r *room) relay(msg message, host bool) {
	signal := msg.Signal.filtered(host)
	if signal == nil {
		r.reason = "媒体协商格式异常"
		return
	}
	value := fields{"type": "signal", "id": r.request, "signal": signal}
	if host {
		r.writeViewer(value)
	} else {
		if msg.Signal.Kind == "description" {
			r.canResume = true
		}
		r.event(value)
	}
}
func (r *room) control(msg message) {
	if !r.live && msg.Op == "rotate" {
		r.rotate("邀请已更新")
		return
	}
	if msg.ID != r.request || r.request == "" {
		return
	}
	if !r.live {
		if msg.Op == "decline" {
			r.rotate("对方拒绝了连接申请")
		}
		if msg.Op == "decide" {
			r.approve(msg)
		}
		return
	}
	switch msg.Op {
	case "stop":
		r.reason = "本机已结束共享"
	case "signal":
		r.relay(msg, true)
	case "pause":
		if msg.Paused != nil && r.recoverUntil == 0 {
			if *msg.Paused != r.paused {
				r.epoch++
			}
			r.paused = *msg.Paused
			r.state(false)
		}
	case "grant":
		if msg.Grants != nil {
			r.grants = restrict(*msg.Grants, r.mode == "files")
			r.state(false)
		}
	}
}
func (r *room) handle(in input) {
	c := in.from
	if in.data == nil {
		if c == r.owner {
			r.reason = "本机已停止共享"
		} else if c == r.guest {
			r.lost()
		}
		return
	}
	var msg message
	if json.Unmarshal(in.data, &msg) != nil {
		if c == r.owner || c == r.guest {
			r.reason = "连接数据无效"
		} else {
			reject(c, "无法读取申请")
		}
		return
	}
	if c == r.owner {
		r.control(msg)
		return
	}
	if c != r.guest {
		if msg.Type == "resume" {
			r.restore(c, msg)
		} else {
			r.join(c, in.ip, msg)
		}
		return
	}
	if msg.Type == "leave" {
		if r.live {
			r.reason = "访客已结束会话"
		} else {
			r.rotate("申请已取消")
		}
		return
	}
	if r.live && msg.Type == "signal" && msg.ID == r.request {
		r.relay(msg, false)
	}
}
func (r *room) tick() {
	now := r.now()
	if now >= r.until {
		r.reason = "临时协助已达到两小时时限"
		return
	}
	if r.recoverUntil > 0 && now >= r.recoverUntil {
		r.reason = "恢复连接已超时"
		return
	}
	if !r.live {
		if r.request != "" && now >= r.pendingUntil {
			r.rotate("本次申请已超时")
		}
		if r.request == "" && now >= r.expires {
			r.rotate("")
		}
	}
}
func (r *room) run(ctx context.Context, events <-chan input) {
	r.rotate("")
	timer := time.NewTicker(time.Second)
	defer timer.Stop()
	ping := time.NewTicker(10 * time.Second)
	defer ping.Stop()
	for r.reason == "" {
		select {
		case <-ctx.Done():
			r.reason = "本机已停止共享"
		case <-timer.C:
			r.tick()
		case <-ping.C:
			if r.networkChanged != nil && r.networkChanged() {
				r.reason = "所选网卡已变化，临时共享已结束"
				continue
			}
			for _, c := range []*websocket.Conn{r.owner, r.guest} {
				if c != nil && c.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)) != nil {
					c.Close()
				}
			}
		case packet := <-events:
			r.tick()
			if r.reason == "" {
				r.handle(packet)
			}
		}
	}
	reject(r.guest, r.reason)
	send(r.owner, fields{"op": "closed", "reason": r.reason})
}
