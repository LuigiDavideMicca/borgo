package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/oidc"
)

type Me struct {
	ID int `json:"id"`
}

type Thing struct {
	Name string `json:"name"`
}

type Refusal struct {
	Error string `json:"error"`
}

var auth = &borgo.Auth[Me]{}

var sso = &oidc.Flow[Me]{}

// refuse writes a status and then its body, as piazza's does
func refuse(w http.ResponseWriter, status int, body Refusal) {
	raw, err := json.Marshal(body)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(status)
	w.Write(raw)
}

func fail(w http.ResponseWriter, status int, message string) {
	refuse(w, status, Refusal{Error: message})
}

// failJSON is the same through borgo.JSON, and formats its message
func failJSON(w http.ResponseWriter, status int, message string, args ...any) {
	borgo.JSON(w, status, Refusal{Error: message})
}

// failEncode writes the status, then encodes
func failEncode(w http.ResponseWriter, status int, message string) {
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(Refusal{Error: message})
}

// softened may answer another status than the one it is handed
func softened(w http.ResponseWriter, status int, message string) {
	if message == "" {
		status = http.StatusOK
	}
	borgo.JSON(w, status, Refusal{Error: message})
}

// send has a branch for a status that carries no body
func send(w http.ResponseWriter, status int, v any) {
	if status == http.StatusNoContent {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

//borgo:route GET /api/refused
func refused(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("x") == "" {
		fail(w, http.StatusForbidden, "no")
		return
	}
	w.WriteHeader(http.StatusCreated)
	w.Write([]byte("made"))
}

//borgo:route GET /api/headeronly
func headerOnly(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("If-None-Match") != "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	io.WriteString(w, "whole")
}

// sometimes writes a status on one path only: the body after it is a 200 on
// the other
//
//borgo:route GET /api/sometimes
func sometimes(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength > 0 {
		w.WriteHeader(http.StatusAccepted)
	}
	w.Write([]byte("ok"))
}

//borgo:route GET /api/buffered
func buffered(w http.ResponseWriter, r *http.Request) {
	var buf bytes.Buffer
	buf.WriteTo(w)
}

//borgo:route GET /api/encoder
func encoder(w http.ResponseWriter, r *http.Request) {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.Encode(Thing{})
}

//borgo:route GET /api/early
func early(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusEarlyHints)
	w.Write([]byte("ok"))
}

//borgo:route GET /api/send
func sending(w http.ResponseWriter, r *http.Request) {
	send(w, http.StatusCreated, Thing{})
}

//borgo:route GET /api/closure
func closure(w http.ResponseWriter, r *http.Request) {
	no := func(status int) {
		w.WriteHeader(status)
		w.Write([]byte("no"))
	}
	switch r.PathValue("x") {
	case "a":
		no(http.StatusConflict)
		return
	case "b":
		no(http.StatusAccepted)
		return
	}
	for range 3 {
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte("ok"))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

//borgo:route GET /api/typed
func typed(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("x") == "" {
		failJSON(w, http.StatusNotFound, "no %s", "x")
		return
	}
	if r.PathValue("y") == "" {
		failEncode(w, http.StatusConflict, "no y")
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{})
}

//borgo:route GET /api/unknownstatus
func unknownStatus(w http.ResponseWriter, r *http.Request) {
	status := http.StatusNotFound
	if r.ContentLength > 0 {
		status = http.StatusOK
	}
	if r.PathValue("x") == "" {
		failJSON(w, status, "no")
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{})
}

//borgo:route GET /api/softened
func softenedRoute(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("x") == "" {
		softened(w, http.StatusNotFound, "")
		return
	}
	borgo.JSON(w, http.StatusOK, Thing{})
}

// both hands one helper a success and a refusal: its body is an answer
//
//borgo:route GET /api/both
func both(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("x") == "" {
		failJSON(w, http.StatusNotFound, "no")
		return
	}
	failJSON(w, http.StatusOK, "fine")
}

// onlyrefusal answers a refusal alone: with nothing else to say, the type
// stays what it was
//
//borgo:route GET /api/onlyrefusal
func onlyRefusal(w http.ResponseWriter, r *http.Request) {
	failJSON(w, http.StatusNotFound, "no")
}

//borgo:route POST /api/logout
func logout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "x"})
	auth.LogoutHandler(w, r)
}

//borgo:route POST /api/login
func login(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength == 0 {
		fail(w, http.StatusTooManyRequests, "later")
		return
	}
	auth.LoginHandler(w, r)
}

//borgo:route POST /api/register
func register(w http.ResponseWriter, r *http.Request) {
	auth.RegisterHandler(w, r)
}

//borgo:route GET /api/sso/start
func start(w http.ResponseWriter, r *http.Request) {
	sso.Start(w, r)
}

//borgo:route GET /api/sso/callback
func callback(w http.ResponseWriter, r *http.Request) {
	sso.Callback(w, r)
}

// nested has a closure that calls another, and leaves a loop by its label
//
//borgo:route GET /api/nested
func nested(w http.ResponseWriter, r *http.Request) {
	enc := json.NewEncoder(w)
	write := func(status int) {
		w.WriteHeader(status)
		enc.Encode(Thing{})
	}
	refused := func() {
		write(http.StatusForbidden)
	}
found:
	for {
		switch r.ContentLength {
		case 0:
			break found
		}
		refused()
		return
	}
	w.WriteHeader(http.StatusAccepted)
	w.Write([]byte("ok"))
}

func init() {
	borgo.Handle("POST /api/sso/logout", sso.Logout)
	borgo.Handle("POST /api/sso/backchannel", sso.BackChannel)
}
