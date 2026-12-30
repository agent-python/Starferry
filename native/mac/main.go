package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime"
	"strconv"
	"time"
)

func readPackets(source io.Reader, events chan<- packet, finished <-chan struct{}) {
	defer close(events)
	input := bufio.NewScanner(source)
	input.Buffer(make([]byte, 4096), 20*1024)
	for input.Scan() {
		var next packet
		decoder := json.NewDecoder(bytes.NewReader(input.Bytes()))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&next) != nil || decoder.Decode(new(any)) != io.EOF {
			return
		}
		select {
		case events <- next:
		case <-finished:
			return
		}
	}
}

func monitor(ctrl *controller, now time.Time) bool {
	if !ctrl.out.permitted() {
		return false
	}
	if now.Sub(ctrl.beat) > 3500*time.Millisecond {
		ctrl.release()
	}
	return true
}

func supervise(pid int, d device, source io.Reader) {
	events := make(chan packet)
	done := make(chan struct{})
	defer close(done)
	ctrl := newController(d)
	defer ctrl.release()
	ticker := time.NewTicker(time.Second / 2)
	defer ticker.Stop()
	go readPackets(source, events, done)
	fmt.Println("ready")
	for {
		select {
		case now := <-ticker.C:
			if os.Getppid() != pid || !monitor(ctrl, now) {
				fmt.Println("blocked")
				return
			}
		case event, ok := <-events:
			if !ok || os.Getppid() != pid {
				return
			}
			ctrl.input(event, time.Now())
		}
	}
}

func main() {
	runtime.LockOSThread()
	if len(os.Args) != 2 {
		return
	}
	pid, err := strconv.Atoi(os.Args[1])
	if err != nil || pid <= 1 || pid != os.Getppid() {
		return
	}
	info, err := os.Stdin.Stat()
	if err != nil || info.Mode()&(os.ModeNamedPipe|os.ModeSocket) == 0 {
		return
	}
	d := makeDevice()
	if d == nil || !d.permitted() {
		fmt.Println("blocked")
		return
	}
	supervise(pid, d, os.Stdin)
}
