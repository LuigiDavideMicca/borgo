package borgo

import (
	"crypto/sha256"
	"encoding/hex"
	"math"
	"net/http"
	"slices"
	"strconv"
	"sync/atomic"
	"time"
)

// How often one client may open a websocket. The limits of realtime_cap.go
// count sockets held; nothing counted sockets opened and closed again, and
// each handshake is the app's CanSubscribe once per topic - a query each, in
// an app that keeps membership in a database. One ordinary account opening
// and closing sockets of 32 topics, 40 at a time, made 28 handshakes a
// second, and every other user's api calls went from 20 ms to 600 (I7 of the
// attack round of 1.5.0).
//
// Two counts, each a window of a minute, checked before a place among the
// sockets is taken and before any topic is judged:
//
//   - per client address (ByClient: an IPv6 /64 as one), generous, since an
//     office behind one NAT reconnects all its sockets at once after a
//     deploy, and an address holds a thousand (realtime_cap.go):
//     BORGO_WS_HANDSHAKES_PER_CLIENT, 1200 a minute;
//   - per session, when the handshake carries one that verifies: a person's
//     tabs, each with a socket per subscribe(), all redialling together
//     after a restart: BORGO_WS_HANDSHAKES_PER_SESSION, 120 a minute. Two a
//     second against the report's twenty-eight.
//
// Past either, 429 with Retry-After for the rest of the window: the
// browser's socket fails to open and borgo's client redials later. 0 turns
// a count off. A handshake refused for its shape (no topics, a bad origin)
// is not counted: it costs no check of the app's.

const (
	defaultWsHandshakesPerClient  = 1200
	defaultWsHandshakesPerSession = 120
	wsHandshakeWindow             = time.Minute
)

type wsHandshakeRate struct {
	client, session *attemptLimiter
	refused         atomic.Int64
}

var wsHandshakes = newWsHandshakeRateFromEnv()

func newWsHandshakeRateFromEnv() *wsHandshakeRate {
	perClient, _ := connCapFromEnv("BORGO_WS_HANDSHAKES_PER_CLIENT", defaultWsHandshakesPerClient)
	perSession, _ := connCapFromEnv("BORGO_WS_HANDSHAKES_PER_SESSION", defaultWsHandshakesPerSession)
	return newWsHandshakeRate(handshakeCap(perClient), handshakeCap(perSession), time.Now)
}

// handshakeCap is a count read from the environment as an int: a value past
// what an int holds on every platform (a 32-bit build's) is as good as no
// limit, so it is held at the largest such int rather than wrapped round to a
// small or negative one.
func handshakeCap(n int64) int {
	if n < 0 {
		return 0
	}
	if n > math.MaxInt32 {
		return math.MaxInt32
	}
	return int(n)
}

func newWsHandshakeRate(perClient, perSession int, now func() time.Time) *wsHandshakeRate {
	book := func(most int) *attemptLimiter {
		return &attemptLimiter{most: most, per: wsHandshakeWindow, now: now, book: map[string]*attemptWindow{}}
	}
	return &wsHandshakeRate{client: book(perClient), session: book(perSession)}
}

// take counts one handshake of the request's client and session, or says
// how long they must wait. A handshake refused by one count is not counted
// by the other: the session's own allowance is not spent by its address's
// refusals.
func (h *wsHandshakeRate) take(r *http.Request) time.Duration {
	if h.client.most > 0 {
		if wait := h.client.take(ByClient(r)); wait > 0 {
			h.refused.Add(1)
			return wait
		}
	}
	if h.session.most > 0 {
		if data, ok := sessionData(r); ok {
			// by the session's bytes, hashed: the principal and, for a
			// cookie, the millisecond it was written, which tells one
			// person's devices apart, and the visitors of an app whose
			// session names nobody. Nothing of it is kept
			if _, as := sessionAs(r); !as {
				if envelope, ok := verifiedEnvelope(r); ok {
					data = strconv.AppendInt(slices.Clone(data), envelope.Iat, 10)
				}
			}
			sum := sha256.Sum256(data)
			if wait := h.session.take(hex.EncodeToString(sum[:16])); wait > 0 {
				h.client.forgive(ByClient(r))
				h.refused.Add(1)
				return wait
			}
		}
	}
	return 0
}

// refuse answers 429 with the wait, in whole seconds and at least one
func (h *wsHandshakeRate) refuse(w http.ResponseWriter, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(max(1, int((wait+time.Second-1)/time.Second))))
	http.Error(w, "too many websocket handshakes from this client, retry later", http.StatusTooManyRequests)
}
