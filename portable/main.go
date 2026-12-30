//go:build !exerciser

package main

import (
	"bytes"
	"context"
	"os"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--verify-package" {
		// Offline release smoke check only. Never open a browser or bind a port here.
		index, err := bundle.ReadFile("site/index.html")
		if err != nil || !bytes.Contains(index, []byte("assets/index-")) {
			os.Exit(21)
		}
		for _, path := range []string{"screen.html", "screen.js", "star.svg", "star.webmanifest"} {
			data, err := bundle.ReadFile("site/" + path)
			if err != nil || len(data) == 0 {
				os.Exit(22)
			}
		}
		return
	}
	if err := serveApp(context.Background(), systemNetworks, launch); err != nil {
		notifyFailure()
	}
}
