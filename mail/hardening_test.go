package mail

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// a server that refuses a letter names who it was to, and what a transport
// returns is what gets logged and kept beside a dead job: the mailbox is
// not in it
func TestARefusalDoesNotCarryTheMailbox(t *testing.T) {
	for name, answer := range map[string]string{
		"for good": "550 5.1.1 <bob@example.com>: Recipient address rejected: User unknown",
		"for now":  "451 4.7.1 <bob@example.com>: greylisted, try later",
	} {
		s, _ := serve(t, &server{noStartTLS: true, answers: map[string]string{"RCPT": answer}})
		err := (&SMTP{Addr: s.addr(), Security: Plain}).Send(context.Background(), letter)
		if err == nil || errors.Is(err, ErrRejected) != (name == "for good") {
			t.Fatalf("%s: %v", name, err)
		}
		if strings.Contains(err.Error(), "bob@") || !strings.Contains(err.Error(), answer[:3]) || !strings.Contains(err.Error(), "example.com") {
			t.Errorf("%s: the error is %q", name, err)
		}
	}
	// a provider's API says it too
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnprocessableEntity)
		w.Write([]byte(`{"error":"bob@example.com is on the suppression list"}`))
	}))
	defer api.Close()
	err := (&HTTP{Provider: JSON{URL: api.URL}}).Send(context.Background(), letter)
	if !errors.Is(err, ErrRejected) || strings.Contains(err.Error(), "bob@") || !strings.Contains(err.Error(), "suppression") {
		t.Errorf("the provider's refusal is %q", err)
	}
}

// an address may be written in ways a parser less careful than net/mail
// reads as two - a comment with a comma in it, an unquoted name with one.
// What a provider is sent is the address as it was understood here, written
// again: the one Compose checked, and not another reading of the same text
func TestAProviderIsSentTheAddressAsItWasParsed(t *testing.T) {
	var got jsonLetter
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &got)
	}))
	defer api.Close()
	m := Message{
		From:    "noreply@example.org (The app, really)",
		To:      []string{"bob@example.com (Bob, eve@attacker.example)", "  carol@example.com "},
		Cc:      []string{"Dan <dan@example.com>"},
		Bcc:     []string{"erin@example.com (x, y)"},
		ReplyTo: "help@example.org (Help, desk)",
		Subject: "s", Text: "t",
	}
	if err := (&HTTP{Provider: JSON{URL: api.URL}}).Send(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	want := jsonLetter{
		From:    `"The app, really" <noreply@example.org>`,
		To:      []string{`"Bob, eve@attacker.example" <bob@example.com>`, "carol@example.com"},
		Cc:      []string{`"Dan" <dan@example.com>`},
		Bcc:     []string{`"x, y" <erin@example.com>`},
		ReplyTo: `"Help, desk" <help@example.org>`,
	}
	if got.From != want.From || strings.Join(got.To, "|") != strings.Join(want.To, "|") || strings.Join(got.Cc, "|") != strings.Join(want.Cc, "|") ||
		strings.Join(got.Bcc, "|") != strings.Join(want.Bcc, "|") || got.ReplyTo != want.ReplyTo {
		t.Fatalf("\ngot  %+v\nwant %+v", got, want)
	}
	// called on its own, with what is no address, it makes no request
	if _, err := (JSON{URL: api.URL}).Request(context.Background(), Message{From: "a@example.org", To: []string{"not an address"}}, Envelope{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("%v", err)
	}
}

// a send over TLS from the first byte is ended by its context like any
// other: the connection that is closed is the one that was dialled, under
// the TLS. (The race this guards - the goroutine reading a variable the
// send assigns again - is one only the race detector shows.)
func TestCancellingEndsASendOverImplicitTLS(t *testing.T) {
	s, config := serve(t, &server{implicit: true, hang: "MAIL"})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- (&SMTP{Addr: s.addr(), Security: TLS, TLSConfig: config, Timeout: 10 * time.Second}).Send(ctx, letter)
	}()
	for i := 0; i < 400 && !strings.Contains(s.said(), "MAIL"); i++ {
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("a cancelled send went through")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the send outlived its context")
	}
}

// a queued letter is in the jobs table, whole, until it is sent: a queue
// that keeps it as it is says so, once, the first time it is given one
func TestAQueueThatIsNotSealedSaysSo(t *testing.T) {
	var log bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
	defer slog.SetDefault(old)
	m := Message{To: []string{"bob@example.com"}, Subject: "s", Text: "t"}

	q := jobs.New(nil)
	open := Queue(q, &written{n: 1}, &sent{}, QueueOptions{})
	if open.Sealed() {
		t.Fatal("a queue with no Seal says it is sealed")
	}
	for i := 0; i < 3; i++ {
		if err := open.Send(context.Background(), m); err != nil {
			t.Fatal(err)
		}
	}
	if n := strings.Count(log.String(), "level=WARN"); n != 1 || !strings.Contains(log.String(), "Seal") || !strings.Contains(log.String(), "kind=mail") {
		t.Fatalf("%d warnings: %s", n, log.String())
	}
	// a worker that only runs letters says it too
	log.Reset()
	worker := Queue(jobs.New(nil), &written{n: 1}, &sent{}, QueueOptions{Kind: "letters"})
	raw, _ := json.Marshal(m)
	worker.run(context.Background(), jobs.Job{Payload: string(raw)})
	worker.run(context.Background(), jobs.Job{Payload: string(raw)})
	if n := strings.Count(log.String(), "level=WARN"); n != 1 || !strings.Contains(log.String(), "kind=letters") {
		t.Fatalf("%d warnings from a worker: %s", n, log.String())
	}

	log.Reset()
	q = jobs.New(nil)
	q.Seal = func(_, _, p string) (string, error) { return "sealed:" + p, nil }
	q.Open = func(_, _, p string) (string, error) { return strings.TrimPrefix(p, "sealed:"), nil }
	sealed := Queue(q, &written{n: 1}, &sent{}, QueueOptions{})
	if !sealed.Sealed() {
		t.Fatal("a queue with Seal and Open says it is not sealed")
	}
	if err := sealed.Send(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	if log.Len() != 0 {
		t.Fatalf("a sealed queue warned: %s", log.String())
	}
}
