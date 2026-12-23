package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"

	"github.com/LuigiDavideMicca/borgo"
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

var auth = borgo.Auth[Me]{}
var things = map[string]Thing{}

func failJSON(w http.ResponseWriter, status int, msg string) {
	borgo.JSON(w, status, Refusal{Error: msg})
}

// --- session

// A: optional session, then the ok reused for a map read
//
//borgo:route GET /api/a-okreused
func aOkReused(w http.ResponseWriter, r *http.Request) {
	me, ok := borgo.GetSession[Me](r)
	if ok {
		log.Print(me.ID)
	}
	t, ok := things[r.PathValue("id")]
	if !ok {
		failJSON(w, 404, "none")
		return
	}
	borgo.JSON(w, 200, t)
}

func currentUser(r *http.Request) (string, bool) {
	me, ok := borgo.GetSession[Me](r)
	if !ok {
		return "", false
	}
	return fmt.Sprint(me.ID), true
}

// B: a lookup helper returns without a session; the route goes on
//
//borgo:route GET /api/b-helperoptional
func bHelper(w http.ResponseWriter, r *http.Request) {
	name := "guest"
	if u, ok := currentUser(r); ok {
		name = u
	}
	borgo.JSON(w, 200, Thing{Name: name})
}

func session(r *http.Request) (Me, bool) { return borgo.GetSession[Me](r) }

// C: refused through a one-line wrapper
//
//borgo:route GET /api/c-wrapped
func cWrapped(w http.ResponseWriter, r *http.Request) {
	me, ok := session(r)
	if !ok {
		failJSON(w, 401, "sign in")
		return
	}
	borgo.JSON(w, 200, me)
}

// D: !ok not first of the ||
//
//borgo:route GET /api/d-orsecond
func dOr(w http.ResponseWriter, r *http.Request) {
	me, ok := borgo.GetSession[Me](r)
	if r.PathValue("id") == "" || !ok {
		failJSON(w, 401, "sign in")
		return
	}
	borgo.JSON(w, 200, me)
}

// E: if ok {...} else { refuse; return }
//
//borgo:route GET /api/e-else
func eElse(w http.ResponseWriter, r *http.Request) {
	if me, ok := borgo.GetSession[Me](r); ok {
		borgo.JSON(w, 200, me)
	} else {
		failJSON(w, 401, "sign in")
		return
	}
}

func secret(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, 200, Thing{}) }

// F: Authed called in a handler
//
//borgo:route GET /api/f-authedcalled
func fAuthed(w http.ResponseWriter, r *http.Request) { borgo.Authed(secret)(w, r) }

var guarded = borgo.Authed(secret)

// who answers a guest too
//
//borgo:route GET /api/h-guest200
func hGuest(w http.ResponseWriter, r *http.Request) {
	me, ok := borgo.GetSession[Me](r)
	if !ok {
		borgo.JSON(w, 200, Me{})
		return
	}
	borgo.JSON(w, 200, me)
}

// --- status and types

// I: the Error method of borgo's own error types
//
//borgo:route POST /api/i-errormethod
func iErr(w http.ResponseWriter, r *http.Request) {
	err := errors.New("x")
	var inv borgo.Invalid
	if errors.As(err, &inv) {
		log.Print(inv.Error())
		borgo.JSON(w, 200, Thing{Name: "kept as a draft"})
		return
	}
	w.WriteHeader(204)
}

// J: a handler of the app's around LoginHandler, one refusal of its own
//
//borgo:route POST /api/j-login
func jLogin(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Bot") != "" {
		failJSON(w, 403, "no")
		return
	}
	auth.LoginHandler(w, r)
}

//borgo:route POST /api/j2-login
func j2Login(w http.ResponseWriter, r *http.Request) { auth.LoginHandler(w, r) }

// J3: refusal by JSON, success raw
//
//borgo:route GET /api/j3-raw
func j3(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("x") == "" {
		failJSON(w, 404, "no")
		return
	}
	io.WriteString(w, `{"name":"x"}`)
}

// K: a deferred write
//
//borgo:route GET /api/k-defer
func kDefer(w http.ResponseWriter, r *http.Request) {
	defer io.WriteString(w, "</html>")
	w.WriteHeader(201)
	io.WriteString(w, "<html>")
}

//borgo:route GET /api/k2-deferrefusal
func k2(w http.ResponseWriter, r *http.Request) {
	defer func() { borgo.WriteJSON(w, 200, Thing{}) }()
	w.WriteHeader(202)
}

func sendSwitch(w http.ResponseWriter, status int, v any) {
	switch status {
	case http.StatusNoContent:
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

//borgo:route GET /api/l-switch
func lSwitch(w http.ResponseWriter, r *http.Request) { sendSwitch(w, 201, Thing{}) }

type gz struct {
	http.ResponseWriter
	io.Writer
}

func (g gz) Write(b []byte) (int, error) { return g.Writer.Write(b) }

func send(w http.ResponseWriter, v Thing)    { json.NewEncoder(w).Encode(v) }
func sendR(w http.ResponseWriter, v Refusal) { json.NewEncoder(w).Encode(v) }

// M: a promoted WriteHeader
//
//borgo:route GET /api/m-promoted
func mPromoted(w http.ResponseWriter, r *http.Request) {
	g := gz{w, w}
	if r.PathValue("x") == "" {
		g.WriteHeader(404)
		sendR(g, Refusal{})
		return
	}
	g.WriteHeader(201)
	send(g, Thing{})
}

func reply(w http.ResponseWriter, status int, msg string) {
	if status >= 400 {
		borgo.JSON(w, status, Refusal{Error: msg})
		return
	}
	borgo.JSON(w, status, Thing{Name: msg})
}

// N: the branch never taken
//
//borgo:route GET /api/n-branch
func nBranch(w http.ResponseWriter, r *http.Request) { reply(w, 200, "x") }

// O: explicit instantiation
func other[T any](w http.ResponseWriter, v T) { borgo.JSON(w, 200, Refusal{}) }

//borgo:route GET /api/o-explicit
func oExplicit(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("x") == "" {
		other[int](w, 1)
		return
	}
	borgo.JSON(w, 200, Thing{})
}

type crud[T any] struct{}

func (c *crud[T]) list(w http.ResponseWriter, r *http.Request) {
	if _, ok := borgo.GetSession[Me](r); !ok {
		failJSON(w, 401, "no")
		return
	}
	borgo.JSON(w, 200, Thing{})
}

var c = &crud[Thing]{}

//borgo:route GET /api/p-genmethod
func pGen(w http.ResponseWriter, r *http.Request) { c.list(w, r) }

type srv struct{}

func (s srv) out(w http.ResponseWriter, status, n int) { w.WriteHeader(status) }

// Q: method expression
//
//borgo:route GET /api/q-methodexpr
func qExpr(w http.ResponseWriter, r *http.Request) { srv.out(srv{}, w, 201, 204) }

func retry(w http.ResponseWriter, n int) {
	if n > 0 {
		retry(w, n-1)
		return
	}
	w.WriteHeader(201)
}

//borgo:route GET /api/r-recursive
func rRec(w http.ResponseWriter, r *http.Request) {
	retry(w, 3)
	io.WriteString(w, "x")
}

// S: labels, select, loops, goto
//
//borgo:route GET /api/s-flow
func sFlow(w http.ResponseWriter, r *http.Request) {
	ch := make(chan int)
outer:
	for i := range 3 {
		select {
		case <-ch:
			break outer
		case <-r.Context().Done():
			return
		default:
			switch {
			case i == 1:
				continue outer
			case i == 2:
				fallthrough
			default:
				break
			}
		}
	}
	w.WriteHeader(202)
	w.Write(nil)
}

//borgo:route GET /api/t-queryset
func tQuery(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	q["page"] = []string{"2"}
	get := func(n string) string { return q.Get(n) }
	_ = get("size")
	http.Redirect(w, r, "/x?"+strings.TrimSpace(q.Encode()), 302)
}

type Box[T any] struct {
	V T `json:"v"`
}

func pack[U any](u U) any { return Box[U]{u} }

var packed = borgo.Auth[Me]{Principal: pack}

type Named struct{ X int }

func ptr(u Me) any {
	if u.ID == 0 {
		return (*Named)(nil)
	}
	return map[string]int{}
}

var pointed = borgo.Auth[Me]{Principal: ptr}
var _ = context.Background

func init() {
	borgo.Handle("GET /api/g-authedvar", guarded)
	borgo.Handle("GET /api/p2-genmethod", c.list)
	borgo.Handle("POST /api/u-packed", packed.LoginHandler)
	borgo.Handle("POST /api/u-pointed", pointed.LoginHandler)
}

func whoErr(r *http.Request) (*Me, error) {
	me, ok := borgo.GetSession[Me](r)
	if !ok {
		return nil, errors.New("nobody")
	}
	return &me, nil
}

//borgo:route GET /api/v-lookuperr
func vErr(w http.ResponseWriter, r *http.Request) {
	me, err := whoErr(r)
	if err != nil {
		failJSON(w, 401, "sign in")
		return
	}
	borgo.JSON(w, 200, *me)
}

func whoPtr(r *http.Request) *Me {
	if me, ok := borgo.GetSession[Me](r); ok {
		return &me
	}
	return nil
}

//borgo:route GET /api/v2-lookupptr
func vPtr(w http.ResponseWriter, r *http.Request) {
	me := whoPtr(r)
	if me == nil {
		http.Error(w, "sign in", 401)
		return
	}
	borgo.JSON(w, 200, *me)
}

//borgo:route GET /api/v3-lookupptr-optional
func vPtrOpt(w http.ResponseWriter, r *http.Request) {
	if me := whoPtr(r); me != nil {
		log.Print(me.ID)
	}
	borgo.JSON(w, 200, Thing{})
}

// the refusal after the if
//
//borgo:route GET /api/v4-after
func vAfter(w http.ResponseWriter, r *http.Request) {
	if me, ok := borgo.GetSession[Me](r); ok {
		borgo.JSON(w, 200, me)
		return
	}
	failJSON(w, 401, "sign in")
}

func need(w http.ResponseWriter, r *http.Request, status int) (Me, bool) {
	me, ok := borgo.GetSession[Me](r)
	if !ok {
		failJSON(w, status, "sign in")
		return me, false
	}
	return me, true
}

//borgo:route GET /api/v5-helperrefuses
func vNeed(w http.ResponseWriter, r *http.Request) {
	me, ok := need(w, r, 401)
	if !ok {
		return
	}
	borgo.JSON(w, 200, me)
}

func mapped(r *http.Request) (Thing, bool) {
	me, _ := borgo.GetSession[Me](r)
	t, ok := things[fmt.Sprint(me.ID)]
	return t, ok
}

// an ok that is not the session's
//
//borgo:route GET /api/v6-otherok
func vOther(w http.ResponseWriter, r *http.Request) {
	t, ok := mapped(r)
	if !ok {
		failJSON(w, 404, "none")
		return
	}
	borgo.JSON(w, 200, t)
}

//borgo:route GET /api/v7-recover
func vRecover(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if recover() != nil {
			failJSON(w, 500, "oops")
		}
	}()
	borgo.JSON(w, 200, Thing{})
}
