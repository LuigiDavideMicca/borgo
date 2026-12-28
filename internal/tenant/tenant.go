// Package tenant is the one place that says under which name something of a
// tenant's is kept (docs/design/tenancy.md): every key borgo writes in an app
// with //borgo:tenant is made of Scope, so no store of borgo's builds one of
// its own. Package borgo decides the tenant and puts it in the context; the
// packages beside it - jobs, storage, mail, account - read it here.
package tenant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
)

// T is a tenant as it was decided. Nobody writes to one once it is in a
// context: a request, its render and its api calls share it.
type T struct {
	ID string
	// https://acme.example.com, with no path; "" for the name it is asked under
	Origin string
	// Origin is not the app's word: it is the name this request asked for
	ByHost bool
	// what the app returned, for Go; and the public half as the browser gets it
	Public, Private any
	PublicJSON      json.RawMessage
	// css custom properties, in order of name
	Theme    [][2]string
	MailFrom string
	// the name it was looked up by, "" for one found by id, and how many
	// times a tenant had been forgotten when it was asked for
	Host string
	Age  uint64
	// what package borgo keeps for as long as this answer of the lookup lives
	Memo any
}

var (
	// ErrNone is the refusal of whatever needs a tenant and was given a
	// context that has none.
	ErrNone = errors.New("borgo: this app has tenants, and the context names none: hand on the request's own (r.Context()), or say for whom with borgo.InTenant - or, for work that is on purpose of no one tenant, borgo.AcrossTenants")
	// ErrNoFinder is the refusal of work for a tenant named by its id, in an
	// app that cannot say whether there is still one of that id
	ErrNoFinder = errors.New("borgo: a tenant was named by its id, and the app has no function under //borgo:tenant-by-id to find it with: one that was removed would be worked for as if it were still there [BORGO_E7014]")
	// ErrOne is the refusal of what works for one tenant and was asked across them
	ErrOne = errors.New("borgo: this works for one tenant, and the context is across them: name one with borgo.InTenant")
)

var on atomic.Bool

// On says whether the app has tenants: //borgo:tenant registered its function.
func On() bool { return on.Load() }

// Set is package borgo's, and a test's.
func Set(is bool) { on.Store(is) }

type key struct{}

type held struct {
	t *T
	// why the work is across tenants, "" when it is not
	across string
}

// With is ctx for work of t.
func With(ctx context.Context, t *T) context.Context {
	return context.WithValue(ctx, key{}, held{t: t})
}

// Across is ctx for work that is of no one tenant on purpose.
func Across(ctx context.Context, why string) context.Context {
	return context.WithValue(ctx, key{}, held{across: why})
}

// From is the tenant of ctx, nil for none and for work across them.
func From(ctx context.Context) *T {
	if !on.Load() {
		return nil
	}
	h, _ := ctx.Value(key{}).(held)
	return h.t
}

// IsAcross says whether ctx was declared to be across tenants.
func IsAcross(ctx context.Context) bool {
	h, _ := ctx.Value(key{}).(held)
	return h.across != ""
}

// Key is the context key itself, for a context that hides every other value.
func Key(k any) bool { _, is := k.(key); return is }

const (
	prefix = "tenant:"
	// what is kept of no tenant on purpose: * is in no id
	everybody = prefix + "*/"
)

// ScopeOf is the scope of an id.
func ScopeOf(id string) string { return prefix + id + "/" }

// Scope is what every key written under ctx starts with: "" in an app with no
// tenants, "tenant:<id>/" for one, "tenant:*/" across them, ErrNone otherwise.
func Scope(ctx context.Context) (string, error) {
	if !on.Load() {
		return "", nil
	}
	h, _ := ctx.Value(key{}).(held)
	switch {
	case h.t != nil:
		return ScopeOf(h.t.ID), nil
	case h.across != "":
		return everybody, nil
	}
	return "", ErrNone
}

// Split takes a key apart: the id it is of, "*" for one of nobody's on
// purpose, "" for one with no scope, and the key as it was before.
func Split(k string) (id, rest string) {
	tail, ok := strings.CutPrefix(k, prefix)
	if !ok {
		return "", k
	}
	id, rest, ok = strings.Cut(tail, "/")
	if !ok || (id != "*" && Refusal(id) != "") {
		return "", k
	}
	return id, rest
}

// Resume is ctx for the work a stored key was written for: what Scope read,
// put back. byID finds the tenant again.
func Resume(ctx context.Context, id string, byID func(context.Context, string) (*T, error)) (context.Context, error) {
	switch {
	case id == "":
		return ctx, nil
	case !on.Load():
		return nil, fmt.Errorf("borgo: this is the work of the tenant %q, and this process knows no tenants: it was not built with the app's //borgo:tenant", id)
	case id == "*":
		return Across(ctx, "queued across tenants"), nil
	}
	if byID == nil {
		return nil, ErrNoFinder
	}
	t, err := byID(ctx, id)
	if err != nil {
		return nil, err
	}
	return With(ctx, t), nil
}

// ByID is how a tenant is found by its id, set by package borgo: the app's
// //borgo:tenant-by-id, or nil.
var ByID atomic.Pointer[func(context.Context, string) (*T, error)]

// Finder is ByID as Resume takes it.
func Finder() func(context.Context, string) (*T, error) {
	if f := ByID.Load(); f != nil {
		return *f
	}
	return nil
}

// ErrGone is a tenant the app no longer has.
var ErrGone = errors.New("borgo: no such tenant")

const maxID = 64

// Refusal is why an id is not one, "" for one that is. An id is a part of
// cache keys, file names, topics and tags, on systems that fold case and keep
// names of their own for devices.
func Refusal(id string) string {
	if id == "" || len(id) > maxID {
		return "is 1 to 64 characters"
	}
	for i := 0; i < len(id); i++ {
		if c := id[i]; !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' && i > 0 && i < len(id)-1) {
			return "is lower-case letters, digits and hyphens, the first and the last no hyphen: a number, a uuid, a word"
		}
	}
	switch id {
	case "con", "prn", "aux", "nul":
		return "is a name Windows keeps for a device, and a tenant's files are in a folder of its id"
	}
	if len(id) == 4 && (id[:3] == "com" || id[:3] == "lpt") && id[3] >= '0' && id[3] <= '9' {
		return "is a name Windows keeps for a device, and a tenant's files are in a folder of its id"
	}
	return ""
}

// Folder is where the files of ctx are, "" for the whole store: an app with no
// tenants, and work across them, which sees every tenant's folder.
func Folder(ctx context.Context) (string, error) {
	if !on.Load() {
		return "", nil
	}
	h, _ := ctx.Value(key{}).(held)
	switch {
	case h.t != nil:
		return "tenants/" + h.t.ID + "/", nil
	case h.across != "":
		return "", nil
	}
	return "", ErrNone
}

type placedKey struct{}

// Placed marks ctx as one whose key already has its folder.
func Placed(ctx context.Context) context.Context {
	if !on.Load() {
		return ctx
	}
	return context.WithValue(ctx, placedKey{}, true)
}

// Place is Folder for a store, "" where whoever called it has put it there.
func Place(ctx context.Context) (string, error) {
	if !on.Load() {
		return "", nil
	}
	if done, _ := ctx.Value(placedKey{}).(bool); done {
		return "", nil
	}
	return Folder(ctx)
}

// Writer is an answer that knows which tenant it is for: borgo.SetSession is
// given no request.
type Writer interface{ BorgoTenant() *T }
