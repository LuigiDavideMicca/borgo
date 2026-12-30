package api

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// The form on the home page posts here. It exists to be got wrong: the
// answer to a bad form is borgo.Invalid, and the page shows each field what
// Go said about it.

// Arrival is somebody at the gate of the village.
type Arrival struct {
	Name string `json:"name"`
	From string `json:"from"`
}

// Validate is asked by borgo.BindValid after the body is decoded.
func (a Arrival) Validate() error {
	bad := borgo.Invalid{}
	name := strings.TrimSpace(a.Name)
	switch {
	case name == "":
		bad["name"] = "the gatekeeper needs a name"
	case utf8.RuneCountInString(name) > 40:
		bad["name"] = "forty letters at most: the register is narrow"
	case strings.ContainsAny(name, "<>{}"):
		bad["name"] = "letters, not brackets"
	}
	from := strings.TrimSpace(a.From)
	switch {
	case from == "":
		bad["from"] = "say where you come from"
	case utf8.RuneCountInString(from) > 40:
		bad["from"] = "forty letters at most"
	case strings.EqualFold(from, "vercel"):
		bad["from"] = "you can stay, but you host yourself here"
	}
	return bad.OrNil()
}

// Welcome is what the gate answers.
type Welcome struct {
	Message string `json:"message"`
	// Door is the house the visitor is given, 1 to 12.
	Door int `json:"door"`
}

// One visitor fills the form a few times; a script filling it hundreds of
// times a minute is answered 429 before the body is read.
var greetLimit = borgo.Limit(20, time.Minute, nil)

//borgo:route POST /api/greet
func Greet(w http.ResponseWriter, r *http.Request) {
	if !within(greetLimit, w, r) {
		return
	}
	a, err := borgo.BindValid[Arrival](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	name, from := strings.TrimSpace(a.Name), strings.TrimSpace(a.From)
	door := 1
	for _, c := range name + from {
		door = (door*31 + int(c)) % 12
	}
	borgo.JSON(w, http.StatusOK, Welcome{
		Message: "Benvenuto, " + name + ". Word from " + from + " travels fast: door " + itoa(door+1) + " is yours.",
		Door:    door + 1,
	})
}

func itoa(n int) string {
	if n >= 10 {
		return string(rune('0'+n/10)) + string(rune('0'+n%10))
	}
	return string(rune('0' + n))
}

// within reports whether r is inside limit, a borgo.Limit, and when it is
// not has already answered 429. The limit is applied inside the handler, not
// around it, so that borgogen still reads the route's types from its body.
func within(limit func(http.HandlerFunc) http.HandlerFunc, w http.ResponseWriter, r *http.Request) bool {
	ok := false
	limit(func(http.ResponseWriter, *http.Request) { ok = true })(w, r)
	return ok
}
