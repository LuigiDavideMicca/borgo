package borgotest_test

import (
	"fmt"
	"net/http"
	"runtime"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/borgotest"
)

type me struct {
	UserID int64 `json:"userId"`
}

type task struct {
	Title string `json:"title"`
	Owner int64  `json:"owner"`
}

// an app's handler, as an app writes one
func createTask(w http.ResponseWriter, r *http.Request) {
	who, ok := borgo.GetSession[me](r)
	if !ok {
		borgo.JSON(w, http.StatusUnauthorized, map[string]string{"error": "sign in"})
		return
	}
	in, err := borgo.Bind[task](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	if r.PathValue("list") == "locked" {
		panic("a list nobody should reach")
	}
	in.Owner = who.UserID
	borgo.JSON(w, http.StatusCreated, in)
}

func TestAHandlerIsCalledAsAPageCallsIt(t *testing.T) {
	h := http.HandlerFunc(createTask)

	// nobody signed in
	borgotest.Do(t, h, borgotest.Request(t, "POST /api/lists/home/tasks", task{Title: "x"})).Status(t, http.StatusUnauthorized)

	// somebody is, and the body arrives as json
	var made task
	borgotest.Do(t, h, borgotest.As(borgotest.Request(t, "POST /api/lists/home/tasks", task{Title: "write the docs"}), me{UserID: 7})).
		Status(t, http.StatusCreated).JSON(t, &made)
	if made.Title != "write the docs" || made.Owner != 7 {
		t.Fatalf("%+v", made)
	}

	// no body: Bind refuses it as it does in production
	borgotest.Do(t, h, borgotest.As(borgotest.Request(t, "POST /api/lists/home/tasks", nil), me{UserID: 7})).Status(t, http.StatusUnsupportedMediaType)

	// path values, without a mux; and a panic answers 500 through borgo's own chain
	locked := borgotest.SetPath(borgotest.As(borgotest.Request(t, "POST /api/lists/locked/tasks", task{Title: "x"}), me{UserID: 7}), "list", "locked")
	borgotest.Do(t, h, locked).Status(t, http.StatusInternalServerError)

	// through a mux, the pattern fills them
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/lists/{list}/tasks", createTask)
	borgotest.Do(t, mux, borgotest.As(borgotest.Request(t, "POST /api/lists/locked/tasks", task{Title: "x"}), me{UserID: 7})).Status(t, http.StatusInternalServerError)
}

func TestACookieAHandlerSetIsRead(t *testing.T) {
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	signIn := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := borgo.SetSession(w, me{UserID: 3}, 3600_000_000_000); err != nil {
			t.Error(err)
		}
		w.WriteHeader(http.StatusNoContent)
	})
	a := borgotest.Do(t, signIn, borgotest.Request(t, "POST /api/login", nil)).Status(t, http.StatusNoContent)
	c := a.Cookie("borgo_session")
	if c == nil || !c.HttpOnly || c.Value == "" {
		t.Fatalf("the session cookie: %+v", c)
	}
	if a.Cookie("nothing") != nil {
		t.Error("a cookie nobody set was found")
	}
}

func TestInvalidatedIsTheTagsOfTheCall(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := borgo.InvalidateTags(w, r, "tasks", " people ", "tasks"); err != nil {
			t.Error(err)
		}
		w.WriteHeader(http.StatusCreated)
	})
	borgotest.Do(t, h, borgotest.Request(t, "POST /api/tasks", nil)).Status(t, http.StatusCreated).Invalidated(t, "people", "tasks")
	quiet := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
	borgotest.Do(t, quiet, borgotest.Request(t, "POST /api/tasks", nil)).Invalidated(t)

	fails := &failing{TB: t}
	done := make(chan struct{})
	go func() {
		defer close(done)
		borgotest.Do(t, h, borgotest.Request(t, "POST /api/tasks", nil)).Invalidated(fails, "tasks")
	}()
	<-done
	if !strings.Contains(fails.said, `["people" "tasks"], want ["tasks"]`) {
		t.Fatalf("a tag too many was let through: %q", fails.said)
	}
}

// a test that notes its failure and ends its goroutine, as a real one does
type failing struct {
	testing.TB
	said string
}

func (f *failing) Helper() {}
func (f *failing) Fatalf(format string, args ...any) {
	f.said = fmt.Sprintf(format, args...)
	runtime.Goexit()
}
