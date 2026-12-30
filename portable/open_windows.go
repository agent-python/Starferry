//go:build windows && !exerciser

package main

import (
	"golang.org/x/sys/windows"
)

func launch(link string) error {
	action, _ := windows.UTF16PtrFromString("open")
	url, err := windows.UTF16PtrFromString(link)
	if err != nil {
		return err
	}
	// link is always the loopback address generated inside serveApp.
	return windows.ShellExecute(0, action, url, nil, nil, windows.SW_SHOWNORMAL)
}
func notifyFailure() {
	body, _ := windows.UTF16PtrFromString("无法启动本机协助页。请确认已设置默认浏览器，或使用星渡远程完整客户端。")
	title, _ := windows.UTF16PtrFromString("星渡轻协助")
	windows.MessageBox(0, body, title, windows.MB_OK|windows.MB_ICONERROR)
}
