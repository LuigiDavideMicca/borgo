package borgo

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
)

// A list a page at a time. Every app with a list longer than a screen
// writes the same three things: a limit with bounds, a position the client
// hands back to get the next page, and a response that says whether there
// is one. Page, Cursor and Paging are those three, in one shape, so the
// TypeScript side can walk any list of any app the same way (pages() in
// borgo-framework).
//
// The position is the app's: the id of the last row, a timestamp and an id,
// whatever the query orders by. What borgo adds is that the client cannot
// read it or change it - a Cursor is the position, sealed.

// Page is one page of a list: its items, and the cursor of the page after
// it, empty on the last.
//
//	borgo.JSON(w, http.StatusOK, borgo.Page[Task]{Items: tasks, Next: next})
//
// It is written {"items":[...],"next":"..."}: items is an array even when
// there are none - never the null of a nil slice - and next is left out of
// the last page. borgogen types it so: { items: Array<Task>; next?: string }.
type Page[T any] struct {
	Items []T
	Next  Cursor
}

// MarshalJSON writes the page as the bridge types it
func (p Page[T]) MarshalJSON() ([]byte, error) {
	items := p.Items
	if items == nil {
		items = []T{}
	}
	return json.Marshal(struct {
		Items []T    `json:"items"`
		Next  Cursor `json:"next,omitempty"`
	}{items, p.Next})
}

// UnmarshalJSON reads a page as MarshalJSON writes it, for a Go client of
// the same api and for tests
func (p *Page[T]) UnmarshalJSON(raw []byte) error {
	var in struct {
		Items []T    `json:"items"`
		Next  Cursor `json:"next"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return err
	}
	p.Items, p.Next = in.Items, in.Next
	return nil
}

// PageOf makes the page of a query that asked for one row more than the
// limit, which is how a list knows there is a next page without counting:
// the first limit rows are the page, and when there was one more, the cursor
// of the next page is the position of the last row kept.
//
//	rows := tasksAfter(after, q.Limit+1)
//	page, err := borgo.PageOf(rows, q.Limit, func(last Task) any { return last.ID })
func PageOf[T any](rows []T, limit int, position func(last T) any) (Page[T], error) {
	if limit < 1 || len(rows) <= limit {
		return Page[T]{Items: rows}, nil
	}
	rows = rows[:limit]
	next, err := NewCursor(position(rows[limit-1]))
	if err != nil {
		return Page[T]{}, err
	}
	return Page[T]{Items: rows, Next: next}, nil
}

// Cursor is a position in a list, sealed: the JSON of whatever the app
// orders by, with an HMAC over it. A client holds it and hands it back; it
// cannot change it into another position - a row it was never shown, an
// offset of a billion - because a cursor borgo did not seal does not open.
// It is a string on the wire, so it sits in a query (Paging) and in a body
// read with Bind alike:
//
//	type Search struct {
//		Text   string       `json:"text"`
//		Cursor borgo.Cursor `json:"cursor"`
//	}
//
// Sealed is not secret: the position is encoded, not encrypted, and a
// client that decodes the base64 reads it. Do not put in a cursor what the
// client may not know.
type Cursor string

// ErrCursor is what Open returns for a cursor borgo did not seal: changed,
// cut short, or sealed under a key this process does not hold.
var ErrCursor = errors.New("borgo: the cursor is not one this api gave out")

// NewCursor seals a position. The position is anything encoding/json
// writes: an id, a struct of the columns the list is ordered by.
func NewCursor(position any) (Cursor, error) {
	raw, err := json.Marshal(position)
	if err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(raw)
	return Cursor(body + "." + cursorTag(cursorKeys()[0], body)), nil
}

// Open reads the position of a cursor into the value position points at,
// and reports whether there was one: the empty cursor is the first page,
// which has no position, and is no error. A cursor that was not sealed here
// is ErrCursor, and position is left as it was.
//
//	var after struct{ ID int }
//	if _, err := q.Cursor.Open(&after); err != nil { ... 400 ... }
func (c Cursor) Open(position any) (bool, error) {
	if c == "" {
		return false, nil
	}
	body, tag, ok := strings.Cut(string(c), ".")
	if !ok {
		return false, ErrCursor
	}
	sealed := false
	for _, key := range cursorKeys() {
		if hmac.Equal([]byte(tag), []byte(cursorTag(key, body))) {
			sealed = true
			break
		}
	}
	if !sealed {
		return false, ErrCursor
	}
	raw, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return false, ErrCursor
	}
	if err := json.Unmarshal(raw, position); err != nil {
		// sealed, and not a position of this list: a cursor of another route
		return false, ErrCursor
	}
	return true, nil
}

func cursorTag(key []byte, body string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(body))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

var (
	cursorMu sync.Mutex
	// the key of a process that has no SESSION_SECRET, made at its first cursor
	cursorOwn []byte
	// the keys last derived, and the environment they were derived from
	cursorFrom  string
	cursorKeyed [][]byte
)

// cursorKeys are the keys a cursor is sealed and opened with: the first
// seals, every one opens. With a SESSION_SECRET they are derived from it and
// from the keys of SESSION_SECRET_PREVIOUS, by an HMAC of a label of the
// cursor's own - so a cursor is never a session's signature, nor the other
// way - and a cursor survives a restart, a rotation of the secret, and is
// read by every instance that shares it. An app with no secret - no
// sessions, no auth - still pages: its key is made at the first cursor and
// lives as long as the process, which is said once.
func cursorKeys() [][]byte {
	secret, previous := os.Getenv("SESSION_SECRET"), os.Getenv("SESSION_SECRET_PREVIOUS")
	cursorMu.Lock()
	defer cursorMu.Unlock()
	if len(secret) < sessionSecretMinLen {
		if cursorOwn == nil {
			cursorOwn = make([]byte, 32)
			if _, err := rand.Read(cursorOwn); err != nil {
				panic("borgo: no random bytes for a cursor key: " + err.Error())
			}
			log.Print("borgo: SESSION_SECRET is not set (or under 32 bytes), so cursors are sealed with a key of this process: they end with it, and another instance does not read them. Set SESSION_SECRET for cursors that outlive a restart")
		}
		return [][]byte{cursorOwn}
	}
	if from := secret + "\x00" + previous; from != cursorFrom || cursorKeyed == nil {
		keys := [][]byte{deriveCursorKey(secret)}
		for _, old := range previousSecrets() {
			keys = append(keys, deriveCursorKey(old))
		}
		cursorFrom, cursorKeyed = from, keys
	}
	return cursorKeyed
}

func deriveCursorKey(secret string) []byte {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("borgo cursor v1"))
	return mac.Sum(nil)
}

// PageQuery is what a list route was asked for: how many, and from where.
type PageQuery struct {
	// between 1 and the route's most; the route's usual when none was asked
	Limit  int
	Cursor Cursor
}

// Paging reads the page a request asks for from its query: limit, a whole
// number between 1 and most - usual when left out - and cursor, the Next of
// the page before, absent for the first. A limit outside its bounds is not
// clamped: it is an error to answer, as BindError does, with a 400 that
// names the bounds, so a client asking for a million rows learns that it
// did not get them.
//
//	q, err := borgo.Paging(r, 20, 100)
//	if err != nil {
//		borgo.BindError(w, err)
//		return
//	}
//
// It panics when usual and most are not 1 <= usual <= most: the route's own
// mistake, at its first request.
func Paging(r *http.Request, usual, most int) (PageQuery, error) {
	if usual < 1 || most < usual {
		panic("borgo.Paging: want 1 <= usual <= most, got usual " + strconv.Itoa(usual) + " and most " + strconv.Itoa(most))
	}
	query := r.URL.Query()
	limit, err := PageLimit(query.Get("limit"), usual, most)
	if err != nil {
		return PageQuery{}, err
	}
	return PageQuery{Limit: limit, Cursor: Cursor(query.Get("cursor"))}, nil
}

// PageLimit is the limit of Paging for a value read elsewhere - a field of
// a body, a header: "" is usual, a whole number between 1 and most is
// itself, and anything else is the 400 Paging answers.
func PageLimit(asked string, usual, most int) (int, error) {
	if asked == "" {
		return usual, nil
	}
	limit, err := strconv.Atoi(asked)
	if err != nil || limit < 1 || limit > most {
		return 0, Refuse(http.StatusBadRequest, map[string]string{"error": "limit must be a whole number between 1 and " + strconv.Itoa(most)})
	}
	return limit, nil
}

// BadCursor is the answer for a cursor that did not open: a 400 as
// BindError writes one. The same body whatever was wrong with it.
func BadCursor(w http.ResponseWriter) {
	writeJSON(w, http.StatusBadRequest, map[string]string{"error": "cursor is not one this api gave out"})
}
