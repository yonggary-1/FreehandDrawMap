//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/signal"
	"runtime"
)

func system() string      { return runtime.GOOS + "/" + runtime.GOARCH }
func alert(text string)   { fmt.Fprintln(os.Stderr, text) }
func reveal(file string)  { fmt.Println(file) }
func openWindow(u string) { fmt.Println(u) }
func tray(d *desktop) {
	c := make(chan os.Signal, 1)
	signal.Notify(c, os.Interrupt)
	<-c
}
