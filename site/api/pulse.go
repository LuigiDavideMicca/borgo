package api

import (
	"net/http"
	"runtime"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// The strip under the hero is not a picture of a framework: it is this
// process saying what it is and who is reading. One hub, and every open tab
// of the site holds one stream of it.
var pulse = borgo.NewSSEHub()

var started = time.Now()

// Beat is what the hub says every two seconds.
type Beat struct {
	// Here is how many tabs hold the stream right now, this one included.
	Here int `json:"here"`
	// Up is how long this process has been answering, in seconds.
	Up int64 `json:"up"`
}

// Status is what a page's loader asks once, before the stream opens.
type Status struct {
	Borgo string `json:"borgo"`
	Go    string `json:"go"`
	Beat
}

func beat() Beat {
	return Beat{Here: pulse.Subscribers(), Up: int64(time.Since(started).Seconds())}
}

//borgo:route GET /api/status
func GetStatus(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Status{Borgo: borgo.Version, Go: goMinor(runtime.Version()), Beat: beat()})
}

// A tab opens the stream once per page; a client opening it more than thirty
// times a minute is answered 429. BORGO_MAX_STREAMS and borgo's per-client
// bound (BORGO_MAX_CONNECTIONS_PER_CLIENT) cap how many stay open.
var pulseLimit = borgo.Limit(30, time.Minute, nil)

//borgo:route GET /api/pulse
func Pulse(w http.ResponseWriter, r *http.Request) {
	if !within(pulseLimit, w, r) {
		return
	}
	pulse.ServeHTTP(w, r)
}

func init() {
	go func() {
		for range time.Tick(2 * time.Second) {
			if pulse.Subscribers() > 0 {
				pulse.Publish("beat", beat())
			}
		}
	}()
}

// goMinor is the Go release the site runs, without its patch: "go1.27" for
// go1.27.5. The page shows which Go borgo is built with; which security
// release of it is not a stranger's to read.
func goMinor(v string) string {
	if first := strings.IndexByte(v, '.'); first >= 0 {
		if second := strings.IndexByte(v[first+1:], '.'); second >= 0 {
			return v[:first+1+second]
		}
	}
	return v
}
