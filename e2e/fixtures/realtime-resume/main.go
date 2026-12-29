package main

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// the session: the account it belongs to, which ReaderKey reads
type Me struct {
	UserID string `json:"userID"`
}

type message struct {
	N int `json:"n"`
}

var (
	mu      sync.Mutex
	members = map[string]bool{}
	sent    int
)

func member(user string) bool {
	mu.Lock()
	defer mu.Unlock()
	return members[user]
}

func setMember(user string, in bool) {
	mu.Lock()
	defer mu.Unlock()
	members[user] = in
}

func init() {
	borgo.Keep("room:*", borgo.KeepOptions{Events: 256, For: 10 * time.Minute})
	borgo.ReaderKey(func(me Me) string { return me.UserID })
	borgo.CanSubscribe(func(r *http.Request, topic string) bool {
		me, ok := borgo.GetSession[Me](r)
		return ok && topic == "room:1" && member(me.UserID)
	})

	// signs the browser in as ?user=, and lets that account into the room
	borgo.Handle("GET /api/login", func(w http.ResponseWriter, r *http.Request) {
		user := r.URL.Query().Get("user")
		setMember(user, true)
		if err := borgo.SetSession(w, Me{UserID: user}, time.Hour); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		borgo.JSON(w, http.StatusOK, Me{UserID: user})
	})

	// pushes ?n= events to the room, numbered on from the last: answers the
	// first and the last number it sent
	borgo.Handle("GET /api/push", func(w http.ResponseWriter, r *http.Request) {
		n, _ := strconv.Atoi(r.URL.Query().Get("n"))
		mu.Lock()
		from := sent + 1
		sent += n
		to := sent
		mu.Unlock()
		for i := from; i <= to; i++ {
			if err := borgo.Push("room:1", "message", message{N: i}); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
		}
		borgo.JSON(w, http.StatusOK, map[string]int{"from": from, "to": to})
	})

	// ?user= out of the room, as docs/realtime.md says to: stored first, then
	// every token of the account ends
	borgo.Handle("GET /api/remove", func(w http.ResponseWriter, r *http.Request) {
		user := r.URL.Query().Get("user")
		setMember(user, false)
		if err := borgo.ForgetReaders(user); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		borgo.JSON(w, http.StatusOK, map[string]bool{"removed": true})
	})

	// ?user= let in again
	borgo.Handle("GET /api/admit", func(w http.ResponseWriter, r *http.Request) {
		setMember(r.URL.Query().Get("user"), true)
		borgo.JSON(w, http.StatusOK, map[string]bool{"admitted": true})
	})
}

func main() {
	borgo.Serve()
}
