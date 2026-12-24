package mail

import (
	"context"
	"errors"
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
