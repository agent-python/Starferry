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

func scan(r io.Reader, packets chan<- packet, done <-chan struct{}) {
	defer close(packets)
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 4096), 20*1024)
	for scanner.Scan() {
		var item packet
		decoder := json.NewDecoder(bytes.NewReader(scanner.Bytes()))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&item) != nil || decoder.Decode(new(any)) != io.EOF {
			return
		}
		select {
		case packets <- item:
		case <-done:
			return
		}
	}
}
func run(pid int, observe bool) {
	gate := new(sessionState)
	defer gate.close()
	if !gate.start() {
		fmt.Println("unavailable")
		return
	}
	d := openDevice()
	if d == nil {
		fmt.Println("unavailable")
		return
	}
	defer d.close()
	var ctrl *controller
	if !observe {
		ctrl = controllerFor(d)
		defer ctrl.release()
	}
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	packets, done := make(chan packet), make(chan struct{})
	defer close(done)
	go scan(os.Stdin, packets, done)
	fmt.Println("ready")
	for {
		if os.Getppid() != pid || gate.signalled() {
			fmt.Println("blocked")
			return
		}
		select {
		case at := <-ticker.C:
			if !gate.check() {
				if gate.unverified {
					fmt.Println("unavailable")
				} else {
					fmt.Println("blocked")
				}
				return
			}
			if ctrl != nil {
				ctrl.expired(at)
			}
		case e, ok := <-packets:
			if !ok || observe || os.Getppid() != pid {
				return
			}
			if gate.signalled() {
				fmt.Println("blocked")
				return
			}
			ctrl.accept(e, time.Now())
		}
	}
}
func main() {
	runtime.LockOSThread()
	if len(os.Args) != 2 && len(os.Args) != 3 {
		return
	}
	observer := len(os.Args) == 3
	if observer && os.Args[2] != "--observe" {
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
	run(pid, observer)
}
