//go:build !windows

package migrate

import (
	"os"
	"os/signal"
	"syscall"
	"testing"
	"time"
)

// An interrupt during a trial removes the copy and cancels the trial, and
// the app's own handler still has the signal: the package once ended the
// process itself, in whatever app had called Check.
func TestAnInterruptDuringATrialIsLeftToTheApp(t *testing.T) {
	own := make(chan os.Signal, 4)
	signal.Notify(own, os.Interrupt)
	defer signal.Stop(own)
	dir := t.TempDir() + "/copy"
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	cancelled := make(chan struct{})
	stop, interrupted := removeOnSignal(dir, func() { close(cancelled) })
	defer stop()
	syscall.Kill(syscall.Getpid(), syscall.SIGINT)
	select {
	case <-cancelled:
	case <-time.After(5 * time.Second):
		t.Fatal("the trial was not cancelled")
	}
	select {
	case <-own:
	case <-time.After(5 * time.Second):
		t.Fatal("the app's handler did not get the signal")
	}
	time.Sleep(200 * time.Millisecond)
	if _, err := os.Stat(dir); err == nil {
		t.Error("the copy's folder is still there")
	}
	if !interrupted() {
		t.Error("interrupted() is false")
	}
}
