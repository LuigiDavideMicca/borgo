package migrate

import "os"

// the signals that end a process and can be answered
var endSignals = []os.Signal{os.Interrupt}
