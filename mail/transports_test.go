package mail

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

func TestHTTPPostsTheLetterAndReadsTheAnswer(t *testing.T) {
	var got jsonLetter
	var auth string
	status := 200
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &got)
		if r.URL.Path == "/elsewhere" {
			t.Error("a redirect was followed, the key with it")
		}
		if status == 302 {
			w.Header().Set("Location", "/elsewhere")
		}
		w.WriteHeader(status)
		io.WriteString(w, `{"message":"said by the provider"}`)
	}))
	defer srv.Close()
	h := &HTTP{Provider: JSON{URL: srv.URL + "/emails", Token: "key-123"}, From: "noreply@example.org"}
	m := Message{To: []string{"bob@example.com"}, Subject: "s", Text: "t", HTML: "<p>t</p>", Attachments: []Attachment{{Name: "a.txt", Data: []byte("hi")}}}
	if err := h.Send(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	if auth != "Bearer key-123" || got.From != "noreply@example.org" || got.To[0] != "bob@example.com" || got.HTML != "<p>t</p>" ||
		len(got.Attachments) != 1 || got.Attachments[0].Content != "aGk=" || got.Attachments[0].Filename != "a.txt" {
		t.Errorf("%q %+v", auth, got)
	}
	for code, permanent := range map[int]bool{400: true, 401: true, 404: true, 422: true, 302: true, 408: false, 429: false, 500: false, 503: false} {
		status = code
		err := h.Send(context.Background(), m)
		if err == nil || errors.Is(err, ErrRejected) != permanent {
			t.Errorf("%d: %v", code, err)
		}
		if strings.Contains(err.Error(), "key-123") || strings.Contains(err.Error(), "/emails") {
			t.Errorf("%d: the error carries the key or the path: %v", code, err)
		}
	}
	// what SMTP would refuse, this refuses, before a request is made
	status = 200
	got = jsonLetter{}
	bad := m
	bad.Subject = "x\nBcc: eve@example.com"
	if err := h.Send(context.Background(), bad); !errors.Is(err, ErrInvalid) || got.Subject != "" {
		t.Errorf("%v %+v", err, got)
	}
	for _, u := range []string{"http://example.org/emails", "ftp://x/y", "://", ""} {
		if err := (&HTTP{Provider: JSON{URL: u}, From: "a@example.org"}).Send(context.Background(), m); err == nil {
			t.Errorf("%q was posted to", u)
		}
	}
	if err := (&HTTP{}).Send(context.Background(), m); err == nil {
		t.Error("no provider")
	}
	srv.Close()
	if err := h.Send(context.Background(), m); err == nil || errors.Is(err, ErrRejected) || strings.Contains(err.Error(), "/emails") {
		t.Errorf("a provider that is away: %v", err)
	}
}

func TestDirWritesALetterAFile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "outbox")
	d := Dir{Path: dir, From: "dev@example.org"}
	for i := 0; i < 3; i++ {
		if err := d.Send(context.Background(), Message{To: []string{"bob@example.com"}, Bcc: []string{"Hidden <hidden@example.com>"}, Subject: "s", Text: "the words"}); err != nil {
			t.Fatal(err)
		}
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.eml"))
	all, _ := os.ReadDir(dir)
	if len(files) != 3 || len(all) != 3 {
		t.Fatalf("%d letters among %d files", len(files), len(all))
	}
	raw, _ := os.ReadFile(files[0])
	msg := parse(t, raw)
	if msg.Header.Get("X-Borgo-Bcc") != "hidden@example.com" || msg.Header.Get("From") != "<dev@example.org>" || msg.Header.Get("Subject") != "s" {
		t.Errorf("%v", msg.Header)
	}
	bad := Message{To: []string{"bob@example.com\nBcc: x@y.z"}, Subject: "s", Text: "t"}
	if err := d.Send(context.Background(), bad); !errors.Is(err, ErrInvalid) {
		t.Errorf("%v", err)
	}
	if err := (Dir{}).Send(context.Background(), bad); err == nil {
		t.Error("no path")
	}
}

type sent struct {
	m   []Message
	err error
}

func (s *sent) Send(_ context.Context, m Message) error {
	if s.err != nil {
		return s.err
	}
	s.m = append(s.m, m)
	return nil
}

// an executor that keeps what it is asked to write
type written struct {
	args [][]any
	n    int64
}

func (w *written) ExecContext(_ context.Context, _ string, args ...any) (sql.Result, error) {
	w.args = append(w.args, args)
	return driver.RowsAffected(w.n), nil
}

func TestQueueEnqueuesALetterAndItsRunSendsIt(t *testing.T) {
	q := jobs.New(nil)
	db := &written{n: 1}
	transport := &sent{}
	mailer := Queue(q, db, transport, QueueOptions{})
	m := Message{To: []string{"bob@example.com"}, Subject: "s", Text: "t", Attachments: []Attachment{{Name: "a.bin", Data: []byte{0, 255}}}}
	if err := mailer.Send(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	if err := mailer.Send(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	if len(db.args) != 2 || db.args[0][0] != "mail" || db.args[0][1] == db.args[1][1] || len(db.args[0][1].(string)) != 32 {
		t.Fatalf("%v", db.args)
	}
	payload := db.args[0][2].(string)
	if err := mailer.run(context.Background(), jobs.Job{Payload: payload}); err != nil {
		t.Fatal(err)
	}
	if len(transport.m) != 1 || transport.m[0].Subject != "s" || string(transport.m[0].Attachments[0].Data) != "\x00\xff" || transport.m[0].From != "" {
		t.Fatalf("%+v", transport.m)
	}
	// with a key, in the executor it is given: the same key twice is one letter
	tx := &written{n: 1}
	if fresh, err := mailer.SendKeyed(context.Background(), tx, "invite-7", m); err != nil || !fresh || tx.args[0][1] != "invite-7" || len(db.args) != 2 {
		t.Fatalf("%v %v %v", fresh, err, tx.args)
	}
	tx.n = 0
	if fresh, err := mailer.SendKeyed(context.Background(), tx, "invite-7", m); err != nil || fresh {
		t.Fatalf("%v %v", fresh, err)
	}
	tx.n = 1
	at := time.Now().Add(time.Hour)
	if fresh, err := mailer.SendAt(context.Background(), tx, "remind-7", m, at); err != nil || !fresh || len(tx.args[2]) != 4 {
		t.Fatalf("%v %v %v", fresh, err, tx.args)
	}
	// a letter that could never be sent is refused now, not left to die
	bad := m
	bad.Subject = "x\r\nBcc: eve@example.com"
	if err := mailer.Send(context.Background(), bad); !errors.Is(err, ErrInvalid) || len(db.args) != 2 {
		t.Fatalf("%v, %d written", err, len(db.args))
	}
}

func TestQueueMakesARefusalForGoodADeadLetterAtOnce(t *testing.T) {
	transport := &sent{}
	mailer := Queue(jobs.New(nil), &written{n: 1}, transport, QueueOptions{Kind: "letters"})
	raw, _ := json.Marshal(Message{To: []string{"bob@example.com"}, Subject: "s", Text: "t"})
	for err, permanent := range map[error]bool{
		errors.New("dial tcp: connection refused"): false,
		ErrRejected: true,
		ErrInvalid:  true,
	} {
		transport.err = err
		got := mailer.run(context.Background(), jobs.Job{Payload: string(raw)})
		if got == nil || jobs.IsPermanent(got) != permanent {
			t.Errorf("%v: %v", err, got)
		}
	}
	if err := mailer.run(context.Background(), jobs.Job{Payload: "not json"}); !jobs.IsPermanent(err) {
		t.Errorf("a job that holds no message: %v", err)
	}
	func() {
		defer func() {
			if recover() == nil {
				t.Error("a Queue with no transport")
			}
		}()
		Queue(jobs.New(nil), &written{}, nil, QueueOptions{})
	}()
}

type fixed Rendered

func (f fixed) RenderMail(_ context.Context, template string, props any) (Rendered, error) {
	if template != "welcome" {
		return Rendered{}, errors.New("no such template")
	}
	return Rendered(f), nil
}

func TestSendTemplateFillsTheBodiesFromTheRenderer(t *testing.T) {
	out := &sent{}
	r := fixed{Subject: "Welcome", Text: "hi", HTML: "<p>hi</p>"}
	if err := SendTemplate(context.Background(), out, r, "welcome", nil, Message{To: []string{"b@example.com"}}); err != nil {
		t.Fatal(err)
	}
	if err := SendTemplate(context.Background(), out, r, "welcome", nil, Message{To: []string{"b@example.com"}, Subject: "Mine"}); err != nil {
		t.Fatal(err)
	}
	if out.m[0].Subject != "Welcome" || out.m[0].HTML != "<p>hi</p>" || out.m[1].Subject != "Mine" {
		t.Errorf("%+v", out.m)
	}
	if err := SendTemplate(context.Background(), out, r, "nope", nil, Message{}); err == nil || len(out.m) != 2 {
		t.Errorf("%v", err)
	}
	if SendTemplate(context.Background(), nil, r, "welcome", nil, Message{}) == nil || SendTemplate(context.Background(), out, nil, "welcome", nil, Message{}) == nil {
		t.Error("no mailer, no renderer")
	}
}
