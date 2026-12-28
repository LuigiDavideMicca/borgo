package borgo

import (
	"os/exec"
	"syscall"
)

// no window of its own, whoever runs the tests
func withoutWindow(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
