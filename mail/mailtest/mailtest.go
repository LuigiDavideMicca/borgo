// Package mailtest is a mail.Mailer for an app's tests: it sends nothing and
// keeps every letter it was handed, for the test to read - who it was to,
// what it said, the link in it.
package mailtest

import (
	"context"
	"regexp"
	"sync"

	"github.com/LuigiDavideMicca/borgo/v2/mail"
)

// Recorder keeps what it is sent. The zero value is ready; it is safe to use
// from several goroutines.
type Recorder struct {
	// the sender of a Message that names none, as a transport has one:
	// "test@example.org" when empty
	From string
	// when set, asked before each letter is kept: what it returns is what
	// Send returns, and the letter is not kept. For the test of what an app
	// does when its mail server is away
	Fail func(m mail.Message) error

	mu   sync.Mutex
	sent []mail.Message
}

// Send is mail.Mailer's. A message a transport would refuse is refused here
// with the same error: a test passes only with a letter that could be sent.
func (r *Recorder) Send(_ context.Context, m mail.Message) error {
	if m.From == "" {
		m.From = r.From
	}
	if m.From == "" {
		m.From = "test@example.org"
	}
	if _, err := mail.Compose(m); err != nil {
		return err
	}
	if r.Fail != nil {
		if err := r.Fail(m); err != nil {
			return err
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sent = append(r.sent, m)
	return nil
}

// Sent is every letter so far, the first first.
func (r *Recorder) Sent() []mail.Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]mail.Message(nil), r.sent...)
}

// To is the letters that name the address in To, Cc or Bcc, as it was
// written there.
func (r *Recorder) To(address string) []mail.Message {
	var out []mail.Message
letters:
	for _, m := range r.Sent() {
		for _, group := range [][]string{m.To, m.Cc, m.Bcc} {
			for _, a := range group {
				if a == address {
					out = append(out, m)
					continue letters
				}
			}
		}
	}
	return out
}

// Last is the latest letter, and false when there is none.
func (r *Recorder) Last() (mail.Message, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.sent) == 0 {
		return mail.Message{}, false
	}
	return r.sent[len(r.sent)-1], true
}

// Reset forgets every letter.
func (r *Recorder) Reset() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sent = nil
}

var link = regexp.MustCompile(`https?://[^\s"'<>]+`)

// Links is every http and https address in a letter's text, then in its
// HTML, in the order they are written: the confirmation link a test follows.
func Links(m mail.Message) []string {
	return append(link.FindAllString(m.Text, -1), link.FindAllString(m.HTML, -1)...)
}
