package dbtest

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/mail"
	"github.com/LuigiDavideMicca/borgo/v2/mail/mailtest"
)

// A letter through the queue, on both backends: sent after it is enqueued,
// tried again when the transport is away, dead at once when it was refused
// for good, and never in the table once it is sent.
func TestALetterGoesThroughTheQueue(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		db := withJobs(t, b)
		q := quick(db, b)
		var tries atomic.Int32
		out := &mailtest.Recorder{From: "noreply@example.org"}
		out.Fail = func(m mail.Message) error {
			switch {
			case m.Subject == "flaky" && tries.Add(1) < 3:
				return errors.New("dial tcp 203.0.113.7:587: connection refused")
			case m.Subject == "gone":
				return fmt.Errorf("%w: RCPT TO: 550 no such user <nobody@example.com>", mail.ErrRejected)
			}
			return nil
		}
		mailer := mail.Queue(q, db, out, mail.QueueOptions{Backoff: time.Millisecond, MaxBackoff: time.Millisecond})
		ctx := context.Background()
		letter := func(subject string) mail.Message {
			return mail.Message{To: []string{"bob@example.com"}, Subject: subject, Text: "the words of " + subject}
		}
		start(t, q)
		if err := mailer.Send(ctx, letter("plain")); err != nil {
			t.Fatal(err)
		}
		tx, err := db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if fresh, err := mailer.SendKeyed(ctx, tx, "flaky-1", letter("flaky")); err != nil || !fresh {
			t.Fatalf("%v %v", fresh, err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		q.Wake()
		if fresh, err := mailer.SendKeyed(ctx, db, "flaky-1", letter("flaky")); err != nil || fresh {
			t.Fatalf("the same letter twice: %v %v", fresh, err)
		}
		mailer.SendKeyed(ctx, db, "gone-1", letter("gone"))
		if _, err := mailer.SendAt(ctx, db, "later-1", letter("later"), time.Now().Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		eventually(t, "the flaky letter is sent at its third try", func() bool { return read(t, b, db, "mail", "flaky-1").state == "done" })
		eventually(t, "the refused letter is dead", func() bool { return read(t, b, db, "mail", "gone-1").state == "dead" })
		eventually(t, "two letters are out", func() bool { return len(out.Sent()) == 2 })
		if r := read(t, b, db, "mail", "flaky-1"); r.attempts != 3 || r.payload != "" {
			t.Fatalf("sent, the letter is kept as %+v", r)
		}
		// refused for good: one try, and what the server said without the address
		gone := read(t, b, db, "mail", "gone-1")
		if gone.attempts != 1 || !strings.Contains(gone.lastError, "550") || strings.Contains(gone.lastError, "nobody@") {
			t.Fatalf("%+v", gone)
		}
		if later := read(t, b, db, "mail", "later-1"); later.state != "ready" || later.attempts != 0 {
			t.Fatalf("a letter for later: %+v", later)
		}
		subjects := map[string]bool{}
		for _, m := range out.Sent() {
			subjects[m.Subject] = true
		}
		if !subjects["plain"] || !subjects["flaky"] {
			t.Fatalf("%v", subjects)
		}
		d, _, _ := q.Get(ctx, idOf(t, b, db, "mail", "flaky-1"))
		if len(d.History) != 2 || d.State != jobs.StateDone {
			t.Fatalf("%+v", d)
		}
	})
}
