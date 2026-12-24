package borgo

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type pageRow struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

func TestAPageIsWrittenWithItemsAlwaysAnArray(t *testing.T) {
	for _, c := range []struct {
		page Page[pageRow]
		want string
	}{
		{Page[pageRow]{}, `{"items":[]}`},
		{Page[pageRow]{Items: []pageRow{{1, "a"}}, Next: "c.t"}, `{"items":[{"id":1,"name":"a"}],"next":"c.t"}`},
	} {
		raw, err := json.Marshal(c.page)
		if err != nil || string(raw) != c.want {
			t.Errorf("%s, %v; want %s", raw, err, c.want)
		}
		// through an any and inside a struct, as borgo.JSON hands it over
		raw, _ = json.Marshal(map[string]any{"p": c.page})
		if want := `{"p":` + c.want + `}`; string(raw) != want {
			t.Errorf("%s; want %s", raw, want)
		}
		var back Page[pageRow]
		if err := json.Unmarshal([]byte(c.want), &back); err != nil || back.Next != c.page.Next || len(back.Items) != len(c.page.Items) {
			t.Errorf("read back %+v, %v", back, err)
		}
	}
}

func TestACursorOpensOnlyAsItWasSealed(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("k", 40))
	t.Setenv("SESSION_SECRET_PREVIOUS", "")
	type position struct {
		At string `json:"at"`
		ID int    `json:"id"`
	}
	cursor, err := NewCursor(position{"2026-12-24", 41})
	if err != nil {
		t.Fatal(err)
	}
	if strings.ContainsAny(string(cursor), "+/= ") || !strings.Contains(string(cursor), ".") {
		t.Errorf("a cursor goes in a query as it is: %q", cursor)
	}
	var got position
	if ok, err := cursor.Open(&got); !ok || err != nil || got != (position{"2026-12-24", 41}) {
		t.Fatalf("%+v %v %v", got, ok, err)
	}
	// the same position seals the same: a cursor is a function of it and the key
	if again, _ := NewCursor(position{"2026-12-24", 41}); again != cursor {
		t.Errorf("%q and %q", cursor, again)
	}

	body, tag, _ := strings.Cut(string(cursor), ".")
	other, _ := NewCursor(position{"2026-12-24", 42})
	otherBody, _, _ := strings.Cut(string(other), ".")
	for name, bad := range map[string]Cursor{
		"another position under this tag": Cursor(otherBody + "." + tag),
		"a changed tag":                   Cursor(body + "." + tag[:len(tag)-1] + "A"),
		"no tag":                          Cursor(body),
		"an empty tag":                    Cursor(body + "."),
		"cut short":                       cursor[:len(cursor)-3],
		"not base64":                      Cursor("!!!." + tag),
		"anything":                        "1",
	} {
		kept := position{"kept", 7}
		if ok, err := bad.Open(&kept); ok || !errors.Is(err, ErrCursor) {
			t.Errorf("%s: opened, %v", name, err)
		}
		if kept != (position{"kept", 7}) {
			t.Errorf("%s: the position was written to: %+v", name, kept)
		}
	}

	// no cursor is the first page, and no error
	if ok, err := Cursor("").Open(&got); ok || err != nil {
		t.Errorf("the empty cursor: %v %v", ok, err)
	}
	// sealed here, and not a position of this list
	text, _ := NewCursor("a string")
	if ok, err := text.Open(&got); ok || !errors.Is(err, ErrCursor) {
		t.Errorf("a cursor of another list: %v %v", ok, err)
	}
}

func TestACursorSurvivesARotationAndNotAnotherKey(t *testing.T) {
	old, current := strings.Repeat("o", 40), strings.Repeat("n", 40)
	t.Setenv("SESSION_SECRET", old)
	t.Setenv("SESSION_SECRET_PREVIOUS", "")
	cursor, _ := NewCursor(7)

	var id int
	t.Setenv("SESSION_SECRET", current)
	if ok, err := cursor.Open(&id); ok || !errors.Is(err, ErrCursor) {
		t.Errorf("opened under a key that never sealed it: %v", err)
	}
	t.Setenv("SESSION_SECRET_PREVIOUS", old)
	if ok, err := cursor.Open(&id); !ok || err != nil || id != 7 {
		t.Errorf("a cursor of the previous key: %d %v %v", id, ok, err)
	}
	// and what is sealed now is the current key's
	fresh, _ := NewCursor(7)
	if fresh == cursor {
		t.Error("sealed with the previous key")
	}
	// a cursor's key is not the session's: the tag is not an HMAC under the secret itself
	body, tag, _ := strings.Cut(string(fresh), ".")
	if tag == cursorTag([]byte(current), body) {
		t.Error("a cursor is signed with the session secret as it is")
	}
}

func TestCursorsWorkWithoutASecretForTheLifeOfTheProcess(t *testing.T) {
	t.Setenv("SESSION_SECRET", "")
	cursor, err := NewCursor(3)
	if err != nil {
		t.Fatal(err)
	}
	var id int
	if ok, err := cursor.Open(&id); !ok || err != nil || id != 3 {
		t.Errorf("%d %v %v", id, ok, err)
	}
	// a short secret is no secret, as for sessions
	t.Setenv("SESSION_SECRET", "short")
	if ok, _ := cursor.Open(&id); !ok {
		t.Error("the process's key changed with a secret too short to be one")
	}
}

func TestPagingReadsALimitWithinItsBounds(t *testing.T) {
	ask := func(query string) (PageQuery, error) {
		return Paging(httptest.NewRequest("GET", "/api/tasks"+query, nil), 20, 100)
	}
	for query, want := range map[string]PageQuery{
		"":                    {Limit: 20},
		"?limit=1":            {Limit: 1},
		"?limit=100&cursor=x": {Limit: 100, Cursor: "x"},
		"?cursor=a.b":         {Limit: 20, Cursor: "a.b"},
	} {
		if got, err := ask(query); err != nil || got != want {
			t.Errorf("%q: %+v %v, want %+v", query, got, err, want)
		}
	}
	for _, query := range []string{"?limit=0", "?limit=101", "?limit=-5", "?limit=ten", "?limit=1.5", "?limit=99999999999999999999"} {
		_, err := ask(query)
		var refusal *Refusal
		if !errors.As(err, &refusal) || refusal.Status != http.StatusBadRequest {
			t.Errorf("%q: %v", query, err)
			continue
		}
		// BindError answers it, with the bounds named
		w := httptest.NewRecorder()
		BindError(w, err)
		if w.Code != 400 || !strings.Contains(w.Body.String(), "between 1 and 100") {
			t.Errorf("%q: %d %s", query, w.Code, w.Body)
		}
	}
	defer func() {
		if recover() == nil {
			t.Error("a usual above the most is the route's mistake, and was let through")
		}
	}()
	Paging(httptest.NewRequest("GET", "/", nil), 50, 10)
}

func TestPageOfKeepsTheLimitAndSealsWhereTheNextBegins(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("k", 40))
	rows := []pageRow{{1, "a"}, {2, "b"}, {3, "c"}}
	position := func(last pageRow) any { return last.ID }

	// one more than the limit: there is a next page, from the last row kept
	page, err := PageOf(rows, 2, position)
	if err != nil || len(page.Items) != 2 || page.Next == "" {
		t.Fatalf("%+v %v", page, err)
	}
	var after int
	if ok, err := page.Next.Open(&after); !ok || err != nil || after != 2 {
		t.Errorf("next begins after %d: %v %v", after, ok, err)
	}
	// as many as the limit, or fewer: the last page
	for _, limit := range []int{3, 10} {
		if page, _ := PageOf(rows, limit, position); len(page.Items) != 3 || page.Next != "" {
			t.Errorf("limit %d: %+v", limit, page)
		}
	}
	if page, _ := PageOf([]pageRow(nil), 2, position); page.Next != "" {
		t.Errorf("%+v", page)
	}
	w := httptest.NewRecorder()
	BadCursor(w)
	if w.Code != 400 || !strings.Contains(w.Body.String(), `"error"`) {
		t.Errorf("%d %s", w.Code, w.Body)
	}
}
