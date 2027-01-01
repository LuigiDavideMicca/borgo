package api

import (
	"net/http"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// What "New in 2.0" lets a visitor try by hand: a change the screen shows
// before this file has answered it, and a line that can be cut without losing
// an event. Neither stores anything about anybody.

// Fitting is one piece of the little house on the page.
type Fitting struct {
	Piece string `json:"piece"`
}

// Validate refuses the one piece that has no place, which is the point of it.
func (f Fitting) Validate() error {
	bad := borgo.Invalid{}
	switch f.Piece {
	case "wall", "roof", "door":
	case "chimney":
		bad["piece"] = "this house has no fireplace"
	default:
		bad["piece"] = "no such piece"
	}
	return bad.OrNil()
}

// Fitted is the answer to a piece that was let in.
type Fitted struct {
	Piece string `json:"piece"`
}

var fitLimit = borgo.Limit(60, time.Minute, nil)

// Fit takes most of a second to answer, on purpose: the page has shown the
// piece long before.
//
//borgo:route POST /api/fit
func Fit(w http.ResponseWriter, r *http.Request) {
	if !within(fitLimit, w, r) {
		return
	}
	select {
	case <-time.After(900 * time.Millisecond):
	case <-r.Context().Done():
		return
	}
	f, err := borgo.BindValid[Fitting](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusOK, Fitted{Piece: f.Piece})
}

// Cut is one piece coming off the bench. N goes up by one each time, so a
// reader can see that none is missing.
type Cut struct {
	N    int    `json:"n"`
	Wood string `json:"wood"`
}

const benchTopic = "bench"

// when somebody last opened the line, in Unix seconds: nothing is cut for an
// empty room
var lastReader atomic.Int64

func init() {
	// the last minute of the bench is kept: who comes back within it is sent
	// what was missed, in order
	borgo.Keep(benchTopic, borgo.KeepOptions{Events: 90, For: time.Minute})
	// the one topic a page of this site may listen to, and nobody may write to
	borgo.CanSubscribe(func(r *http.Request, topic string) bool {
		if topic != benchTopic {
			return false
		}
		lastReader.Store(time.Now().Unix())
		return true
	})
	borgo.CanPublish(func(*http.Request, string) bool { return false })
	go func() {
		woods := [...]string{"wall", "roof", "hill", "leaf", "shade"}
		n := 0
		for range time.Tick(900 * time.Millisecond) {
			if time.Now().Unix()-lastReader.Load() > 15*60 {
				continue
			}
			n++
			_ = borgo.Push("bench", "cut", Cut{N: n, Wood: woods[n*7%len(woods)]})
		}
	}()
}
