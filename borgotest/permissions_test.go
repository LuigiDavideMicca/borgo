package borgotest_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/borgotest"
)

var (
	list  = borgo.NewAction("tasks.list")
	erase = borgo.NewActionOn("tasks.delete")
)

func init() {
	borgo.HandlePermissions(func(_ context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
		if resource == "broken" {
			return true, errors.New("the database is down")
		}
		user, ok := borgo.SubjectAs[me](who)
		return ok && (action == list || resource == fmt.Sprint(user.UserID)), nil
	}, list, erase)
}

// what a test reports, without failing this one
type heard struct {
	testing.TB
	said []string
}

func (h *heard) Helper() {}
func (h *heard) Errorf(format string, args ...any) {
	h.said = append(h.said, fmt.Sprintf(format, args...))
}

func TestWhoMayDoWhat(t *testing.T) {
	ada := me{UserID: 7}
	borgotest.Allowed(t, ada, list)
	borgotest.Allowed(t, ada, erase, "7")
	borgotest.Denied(t, ada, erase, "8")
	borgotest.Denied(t, nil, list)

	for name, c := range map[string]struct {
		ask  func(testing.TB)
		want string
	}{
		"allowed, and is not":        {func(t testing.TB) { borgotest.Allowed(t, ada, erase, "8") }, "may not tasks.delete 8, and should"},
		"denied, and is not":         {func(t testing.TB) { borgotest.Denied(t, ada, erase, "7") }, "may tasks.delete 7, and should not"},
		"denied by an error":         {func(t testing.TB) { borgotest.Denied(t, ada, erase, "broken") }, "by an error, not by a decision: the database is down"},
		"allowed beside an error":    {func(t testing.TB) { borgotest.Allowed(t, ada, erase, "broken") }, "could not be decided"},
		"denied for want of an id":   {func(t testing.TB) { borgotest.Denied(t, ada, erase) }, "by an error, not by a decision"},
		"an action nobody declared":  {func(t testing.TB) { borgotest.Denied(t, ada, borgo.NewAction("tasks.lst")) }, "the app declares no such action"},
		"nobody, who should be able": {func(t testing.TB) { borgotest.Allowed(t, nil, list) }, "a visitor who is not signed in may not"},
	} {
		h := &heard{TB: t}
		c.ask(h)
		if len(h.said) != 1 || !strings.Contains(h.said[0], c.want) {
			t.Errorf("%s: said %q, want %q", name, h.said, c.want)
		}
	}
	// the form for many has to say the same
	borgo.HandlePermissionsEach(func(_ context.Context, _ borgo.Subject, _ borgo.Action, ids []string) ([]bool, error) {
		out := make([]bool, len(ids))
		for i, id := range ids {
			out[i] = id != "8" || wider
		}
		return out, nil
	})
	borgotest.Allowed(t, ada, erase, "7")
	borgotest.Denied(t, ada, erase, "8")
	wider = true
	h := &heard{TB: t}
	borgotest.Denied(h, ada, erase, "8")
	if len(h.said) != 1 || !strings.Contains(h.said[0], "the one about many") {
		t.Errorf("two decisions that differ: said %q", h.said)
	}
}

var wider bool
