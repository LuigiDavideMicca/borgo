//go:build !windows

package borgo

import "os/exec"

func withoutWindow(*exec.Cmd) {}
