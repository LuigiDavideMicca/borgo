package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// ContactMessage is what pages/contact.tsx posts.
type ContactMessage struct {
	Name    string `json:"name"`
	Email   string `json:"email"`
	Message string `json:"message"`
	// the trap: hidden from people, filled by a bot that fills every field
	Website string `json:"website"`
	// minted by the page's loader: the same form sent twice is one letter
	Submission string `json:"submission"`
}

var submissionShape = regexp.MustCompile(`^[A-Za-z0-9-]{16,64}$`)

func hasControl(s string, allowed string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) && !strings.ContainsRune(allowed, r) })
}

// printable ascii: an address outside it needs SMTPUTF8 of every server on the way
func ascii(s string) bool {
	return !strings.ContainsFunc(s, func(r rune) bool { return r < 0x21 || r > 0x7e })
}

// U+2028 and U+2029: encoded in a header, and still a line break to a reader that decodes it
func lineSeparator(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.In(r, unicode.Zl, unicode.Zp) })
}

// as the browser's maxlength counts: in UTF-16 units, a line break once
func browserLength(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n - strings.Count(s, "\r\n")
}

func (m ContactMessage) Validate() error {
	bad := borgo.Invalid{}
	name := strings.TrimSpace(m.Name)
	// a line break would be a header of its own in the letter, and an encoded
	// word is read back by a mail client as text of the visitor's choosing
	if name == "" || utf8.RuneCountInString(name) > 100 || hasControl(name, "") || lineSeparator(name) || strings.Contains(name, "=?") {
		bad["name"] = "your name, on one line, up to 100 characters"
	}
	email := strings.TrimSpace(m.Email)
	if addr, err := mail.ParseAddress(email); err != nil || addr.Name != "" || addr.Address != email || len(email) > 254 || !ascii(email) || strings.Contains(email, "=?") {
		bad["email"] = "an address we can answer, like name@example.com"
	}
	message := strings.TrimSpace(m.Message)
	// a form posted without javascript sends each line break as two characters
	if message == "" || browserLength(m.Message) > 5000 || hasControl(message, "\r\n\t") {
		bad["message"] = "a message, up to 5000 characters"
	}
	if !submissionShape.MatchString(m.Submission) {
		bad["submission"] = "the form is out of date: reload the page and send it again"
	}
	return bad.OrNil()
}

// what the letter job is given: what the visitor wrote, and nothing else
// about them
type contactLetter struct {
	Name    string `json:"name"`
	Email   string `json:"email"`
	Message string `json:"message"`
}

// contactOutbox enqueues a letter under its key; nil when StartContact found
// no DATABASE_URL, and the form then says it is not set up here
var contactOutbox func(ctx context.Context, key, payload string) (bool, error)

// SendContact takes the form. Five messages an hour from one address, and a
// bot answered 202 counts too: the limit is on the directive, where borgogen
// mounts the handler inside borgo.Limit and still reads its types
//
//borgo:route POST /api/contact limit=5/1h
func SendContact(w http.ResponseWriter, r *http.Request) {
	m, err := borgo.Bind[ContactMessage](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	if err := m.Validate(); err != nil {
		borgo.BindError(w, err)
		return
	}
	// after the validation: a bot is answered as a person with the same fields
	// is, and the trap cannot be told from the other fields by its answer
	if m.Website != "" {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	if contactOutbox == nil {
		borgo.Error(w, http.StatusServiceUnavailable, map[string]string{"error": "the contact form is not set up here"})
		return
	}
	payload, err := json.Marshal(contactLetter{
		Name:    strings.TrimSpace(m.Name),
		Email:   strings.TrimSpace(m.Email),
		Message: strings.TrimSpace(m.Message),
	})
	if err == nil {
		_, err = contactOutbox(r.Context(), "contact-"+m.Submission, string(payload))
	}
	if err != nil {
		borgo.Log(r).Error("contact: enqueue", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "the message was not sent: try again in a moment"})
		return
	}
	// a second copy of a submission is answered as the first was: it is the same letter
	w.WriteHeader(http.StatusAccepted)
}
