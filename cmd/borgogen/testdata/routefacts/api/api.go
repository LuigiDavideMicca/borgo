package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/routefacts/paging"
)

type Me struct {
	ID    int  `json:"id"`
	Admin bool `json:"admin"`
}

type Message struct {
	Text string `json:"text"`
}

type Created struct {
	ID int `json:"id"`
}

var auth = &borgo.Auth[Me]{}

var files = &borgo.Uploads{Dir: "files"}

// fail answers a refusal: its status is the caller's
func fail(w http.ResponseWriter, status int, msg string) {
	borgo.JSON(w, status, map[string]string{"error": msg})
}

// answer writes v with the status its caller hands it
func answer[T any](w http.ResponseWriter, status int, v T) {
	borgo.JSON(w, status, v)
}

// me is the session, refused with a 401 when there is none
func me(w http.ResponseWriter, r *http.Request) (Me, bool) {
	who, ok := borgo.GetSession[Me](r)
	if !ok {
		fail(w, http.StatusUnauthorized, "sign in to continue")
		return Me{}, false
	}
	return who, true
}

// history lists the messages before a point.
//
// A page at a time.
//
//borgo:route GET /api/messages
func history(w http.ResponseWriter, r *http.Request) {
	if _, ok := me(w, r); !ok {
		return
	}
	q := r.URL.Query()
	_ = q.Get("before")
	_ = q["around"]
	_ = q.Has("pinned")
	_ = paging.Int(r, "limit", 50)
	_ = r.FormValue("thread")
	borgo.JSON(w, http.StatusOK, []Message{})
}

//borgo:route POST /api/messages
func post(w http.ResponseWriter, r *http.Request) {
	who, ok := borgo.GetSession[Me](r)
	if !ok || !who.Admin {
		fail(w, http.StatusNotFound, "no such page")
		return
	}
	// a form value of a POST is the body's, not the query's
	_ = r.FormValue("draft")
	if r.URL.Query().Get("dry") != "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	answer(w, http.StatusCreated, Created{ID: 1})
}

// anybody: a session read, and nobody refused without one
//
//borgo:route GET /api/hello
func hello(w http.ResponseWriter, r *http.Request) {
	if who, ok := borgo.GetSession[Me](r); ok {
		fmt.Fprintf(w, "hello %d", who.ID)
		return
	}
	io.WriteString(w, "hello")
}

//borgo:route GET /api/go
func goTo(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, "/elsewhere", http.StatusSeeOther)
}

//borgo:route GET /api/files/{key}
func download(w http.ResponseWriter, r *http.Request) {
	files.Serve(w, r, borgo.Stored{Key: r.PathValue("key")})
}

//borgo:route GET /scim/v2/Users
func scimUsers(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
		w.Header().Set("WWW-Authenticate", `Bearer realm="scim"`)
		fail(w, http.StatusUnauthorized, "no token")
		return
	}
	json.NewEncoder(w).Encode([]Message{})
}

//borgo:route DELETE /api/messages/{id}
func remove(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}

func secret(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Message{Text: "only for some"})
}

func init() {
	borgo.Handle("GET /api/secret", borgo.Authed(secret))
	borgo.Handle("POST /api/login", auth.LoginHandler)
	borgo.Handle("POST /api/logout", auth.LogoutHandler)
	borgo.Handle("GET /api/closure", func(w http.ResponseWriter, r *http.Request) {
		_ = r.URL.Query().Get("x")
		w.Write([]byte("ok"))
	})
}
