package migrate

import "os"

// the signals that end a process and can be answered
var endSignals = []os.Signal{os.Interrupt}

// raise does nothing here: windows has no way to send a process its own
// Ctrl-C again. The trial is cancelled and the caller goes on
func raise(os.Signal) {}
