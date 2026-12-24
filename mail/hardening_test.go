package mail

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
