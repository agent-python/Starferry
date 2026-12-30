//go:build (linux || darwin) && !exerciser

package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
)

func launch(link string) error {
	handler := "/usr/bin/xdg-open"
	if runtime.GOOS == "darwin" {
		handler = "/usr/bin/open"
	}
	cmd := exec.Command(handler, link)
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}
func notifyFailure() {
	fmt.Fprintln(os.Stderr, "无法启动本机协助页。请确认已设置默认浏览器。")
}
