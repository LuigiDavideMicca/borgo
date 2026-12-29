package mailtest

import (
	"context"
	"errors"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/mail"
)

func TestTheRecorderKeepsWhatCouldBeSent(t *testing.T) {
	var r Recorder
	ctx := context.Background()
	if _, ok := r.Last(); ok {
		t.Error("a letter before any")
	}
	m := mail.Message{To: []string{"bob@example.com"}, Cc: []string{"bob@example.com"}, Subject: "Confirm", Text: "Open https://app.example/confirm?t=abc now.", HTML: `<a href="https://app.example/confirm?t=abc">here</a>`}
	if err := r.Send(ctx, m); err != nil {
		t.Fatal(err)
	}
	r.Send(ctx, mail.Message{To: []string{"eve@example.com"}, Subject: "Other", Text: "x"})
	if len(r.Sent()) != 2 || len(r.To("bob@example.com")) != 1 || len(r.To("nobody@example.com")) != 0 {
		t.Errorf("%+v", r.Sent())
	}
	last, _ := r.Last()
	if last.Subject != "Other" || last.From != "test@example.org" {
		t.Errorf("%+v", last)
	}
	if links := Links(r.Sent()[0]); len(links) != 2 || links[0] != "https://app.example/confirm?t=abc" || links[1] != links[0] {
		t.Errorf("%q", links)
	}
	// what a transport would refuse is refused, and not kept
	if err := r.Send(ctx, mail.Message{To: []string{"bob@example.com"}, Subject: "x\nBcc: eve@example.com", Text: "t"}); !errors.Is(err, mail.ErrInvalid) || len(r.Sent()) != 2 {
		t.Errorf("%v", err)
	}
	away := errors.New("the mail server is away")
	r.Fail = func(mail.Message) error { return away }
	if err := r.Send(ctx, m); !errors.Is(err, away) || len(r.Sent()) != 2 {
		t.Errorf("%v", err)
	}
	r.Reset()
	if len(r.Sent()) != 0 {
		t.Error("not forgotten")
	}
}
