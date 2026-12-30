//go:build !darwin

package main

// Cross-platform tests drive only the in-memory recording device.
func makeDevice() device { return nil }
