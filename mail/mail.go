// Package mail sends letters: the confirmation of an address, a password
// reset, a receipt, an invitation. A Message is what is said and to whom; a
// Mailer sends one. The transports are Mailers - SMTP for any mail server,
// HTTP for a provider with an API, Dir for a developer's machine, where a
// letter is a file to open - and so is Queue, which hands the letter to
// package jobs to be sent after the request, tried again when the server
// is away, and kept, dead, when it will never go.
//
// A letter is made of what visitors type: a name, a subject, an address. So
// every field that becomes a header is refused when it holds a line break -
// the way a contact form is made to write to the whole world - and every
// address is read by net/mail and written back by it, never copied.
//
// It is the standard library alone. borgo's core does not send mail and
// does not import this package: an app that sends none carries none of it.
package mail

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	netmail "net/mail"
	"net/textproto"
	"path"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Mailer sends one message. Every transport is one, and so are Queue and
// mailtest's Recorder: the code that writes a letter is handed a Mailer and
// does not know which.
type Mailer interface {
	Send(ctx context.Context, m Message) error
}

// Message is one letter.
type Message struct {
	// who it is from: "ada@example.org" or "Ada <ada@example.org>". One
	// address. When empty, the transport's own From
	From string `json:"from,omitempty"`
	// who it is to, one address each, in either spelling. At least one in
	// To, Cc and Bcc together
	To  []string `json:"to,omitempty"`
	Cc  []string `json:"cc,omitempty"`
	Bcc []string `json:"bcc,omitempty"`
	// where an answer goes, when not to From
	ReplyTo string `json:"replyTo,omitempty"`
	Subject string `json:"subject"`
	// the letter in plain text, and in HTML: one of the two at least. With
	// both, a reader shows the one it prefers
	Text string `json:"text,omitempty"`
	HTML string `json:"html,omitempty"`
	// more headers: List-Unsubscribe, X-Entity-Ref-ID. Not the ones a
	// Message has a field for, nor the ones borgo writes
	Headers     map[string]string `json:"headers,omitempty"`
	Attachments []Attachment      `json:"attachments,omitempty"`
}

// Attachment is a file sent with a letter.
type Attachment struct {
	// as the reader will see it: a name, not a path
	Name string `json:"name"`
	// "application/pdf"; when empty, what the name's extension says, or
	// application/octet-stream
	ContentType string `json:"contentType,omitempty"`
	Data        []byte `json:"data"`
}

var (
	// ErrInvalid is a message that cannot be sent as it is: no sender, no
	// recipient, no body, something that is not an address, a line break
	// where a header would be written. Trying again changes nothing.
	ErrInvalid = errors.New("mail: the message cannot be sent as it is")
	// ErrRejected is a server's or a provider's refusal for good: an
	// address that does not exist, a sender it will not take. Trying again
	// would be refused again; Queue makes such a letter dead at once.
	ErrRejected = errors.New("mail: refused, and would be again")
)

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, args...))
}

// Envelope is a message as it goes on the wire.
type Envelope struct {
	// the sender's address alone, and every recipient's, blind copies
	// included: what SMTP is told, apart from what the message says
	From string
	To   []string
	// the message: headers and body, lines ended CRLF, no Bcc among them
	Data []byte
}

// what borgo writes itself: a Message's Headers may not name one
var reserved = map[string]bool{
	"From": true, "To": true, "Cc": true, "Bcc": true, "Reply-To": true, "Subject": true, "Date": true,
	"Message-Id": true, "Mime-Version": true, "Content-Type": true, "Content-Transfer-Encoding": true,
	"Content-Disposition": true, "Sender": true, "Return-Path": true, "Received": true,
}

// clean says whether s may be written into a header: no line break, which
// would end the header and begin another of the writer's choosing, and no
// other control character, which no header has a use for
func clean(s string) bool {
	if !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r < 0x20 && r != '\t' || r == 0x7f || r == 0x85 || r == 0x2028 || r == 0x2029 {
			return false
		}
	}
	return true
}

// address reads one address and nothing else: what a visitor typed into the
// "your email" field is one mailbox, or it is refused
func address(what, s string) (*netmail.Address, error) {
	if !clean(s) || strings.ContainsRune(s, '\t') {
		return nil, invalid("%s holds a control character", what)
	}
	a, err := netmail.ParseAddress(s)
	if err != nil {
		return nil, invalid("%s is not an address", what)
	}
	// net/mail takes a quoted local part with anything in it; a mailbox with
	// a space or an angle bracket is nobody's, and is not put on the wire
	if !clean(a.Address) || !clean(a.Name) || strings.ContainsAny(a.Address, " \t<>(),;:\\\"") || strings.Count(a.Address, "@") != 1 || len(a.Address) > 254 {
		return nil, invalid("%s is not an address that can be written to", what)
	}
	return a, nil
}

func addresses(what string, list []string) ([]*netmail.Address, error) {
	out := make([]*netmail.Address, 0, len(list))
	for _, s := range list {
		a, err := address(what, s)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, nil
}

func tokenName(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-') {
			return false
		}
	}
	return true
}

// Compose checks a message and writes it as it is sent. Every transport
// begins here, so a message one refuses all refuse, with ErrInvalid; it is
// exported for a Provider that takes a message whole, and for a test that
// wants to read what would go out.
func Compose(m Message) (Envelope, error) {
	from, err := address("From", m.From)
	if m.From == "" {
		return Envelope{}, invalid("no From, and the transport was given none")
	}
	if err != nil {
		return Envelope{}, err
	}
	to, err := addresses("To", m.To)
	if err != nil {
		return Envelope{}, err
	}
	cc, err := addresses("Cc", m.Cc)
	if err != nil {
		return Envelope{}, err
	}
	bcc, err := addresses("Bcc", m.Bcc)
	if err != nil {
		return Envelope{}, err
	}
	if len(to)+len(cc)+len(bcc) == 0 {
		return Envelope{}, invalid("nobody to send it to")
	}
	if !clean(m.Subject) {
		return Envelope{}, invalid("the Subject holds a line break or a control character")
	}
	if m.Text == "" && m.HTML == "" {
		return Envelope{}, invalid("neither Text nor HTML")
	}
	if !utf8.ValidString(m.Text) || !utf8.ValidString(m.HTML) {
		return Envelope{}, invalid("a body that is not UTF-8")
	}

	var b bytes.Buffer
	header(&b, "From", from.String())
	if len(to) > 0 {
		header(&b, "To", list(to))
	}
	if len(cc) > 0 {
		header(&b, "Cc", list(cc))
	}
	if m.ReplyTo != "" {
		reply, err := address("ReplyTo", m.ReplyTo)
		if err != nil {
			return Envelope{}, err
		}
		header(&b, "Reply-To", reply.String())
	}
	header(&b, "Subject", mime.QEncoding.Encode("utf-8", strings.Join(strings.Fields(m.Subject), " ")))
	header(&b, "Date", time.Now().Format(time.RFC1123Z))
	id := make([]byte, 16)
	rand.Read(id)
	domain := from.Address[strings.LastIndexByte(from.Address, '@')+1:]
	header(&b, "Message-ID", "<"+hex.EncodeToString(id)+"@"+domain+">")
	header(&b, "MIME-Version", "1.0")

	names := make([]string, 0, len(m.Headers))
	for name := range m.Headers {
		names = append(names, name)
	}
	sort.Strings(names)
	seen := map[string]bool{}
	for _, name := range names {
		canonical := textproto.CanonicalMIMEHeaderKey(name)
		if !tokenName(name) {
			return Envelope{}, invalid("a header's name is letters, digits and '-'")
		}
		if reserved[canonical] {
			return Envelope{}, invalid("the header %s is written from the message's own fields", canonical)
		}
		if seen[canonical] {
			return Envelope{}, invalid("the header %s is there twice", canonical)
		}
		seen[canonical] = true
		value := m.Headers[name]
		if !clean(value) {
			return Envelope{}, invalid("the header %s holds a line break or a control character", canonical)
		}
		header(&b, name, mime.QEncoding.Encode("utf-8", strings.Join(strings.Fields(value), " ")))
	}

	attached, err := attachments(m.Attachments)
	if err != nil {
		return Envelope{}, err
	}
	if err := body(&b, m, attached); err != nil {
		return Envelope{}, err
	}

	e := Envelope{From: from.Address, Data: b.Bytes()}
	for _, group := range [][]*netmail.Address{to, cc, bcc} {
		for _, a := range group {
			e.To = append(e.To, a.Address)
		}
	}
	return e, nil
}

func list(as []*netmail.Address) string {
	out := make([]string, len(as))
	for i, a := range as {
		out[i] = a.String()
	}
	return strings.Join(out, ", ")
}

// header writes one header, folded at its spaces so that no line is longer
// than a mail server takes (998 bytes; 78 is what is asked). The value was
// checked: it holds no line break of its own
func header(b *bytes.Buffer, name, value string) {
	line := name + ":"
	for _, word := range strings.Split(value, " ") {
		if word == "" {
			continue
		}
		if len(line)+1+len(word) > 78 && len(line) > len(name)+1 {
			b.WriteString(line + "\r\n")
			line = ""
		}
		// a word with no space in it for a thousand bytes cannot be folded,
		// and is cut into lines a server takes: only an address or a token
		// that long gets here, and neither is one anybody can use
		for len(line)+1+len(word) > 990 {
			cut := 990 - len(line) - 1
			for cut > 0 && !utf8.RuneStart(word[cut]) {
				cut--
			}
			b.WriteString(line + " " + word[:cut] + "\r\n")
			line, word = "", word[cut:]
		}
		line += " " + word
	}
	b.WriteString(line + "\r\n")
}

type attached struct {
	header textproto.MIMEHeader
	data   []byte
}

func attachments(list []Attachment) ([]attached, error) {
	out := make([]attached, 0, len(list))
	for _, a := range list {
		if a.Name == "" || !clean(a.Name) || strings.ContainsAny(a.Name, "/\\\t") || a.Name == "." || a.Name == ".." || len(a.Name) > 255 {
			return nil, invalid("an attachment's name is a file's name: no path, no line break, not empty")
		}
		kind := a.ContentType
		if kind == "" {
			kind = mime.TypeByExtension(path.Ext(a.Name))
		}
		if kind == "" {
			kind = "application/octet-stream"
		}
		if !clean(kind) {
			return nil, invalid("the type of the attachment %q holds a line break", a.Name)
		}
		media, params, err := mime.ParseMediaType(kind)
		if err != nil || !strings.Contains(media, "/") {
			return nil, invalid("the type of the attachment %q is not a media type", a.Name)
		}
		// written back by mime, not copied: what it could not read it does
		// not write
		kind = mime.FormatMediaType(media, params)
		disposition := mime.FormatMediaType("attachment", map[string]string{"filename": a.Name})
		if kind == "" || disposition == "" {
			return nil, invalid("the attachment %q cannot be named in a header", a.Name)
		}
		h := textproto.MIMEHeader{}
		h.Set("Content-Type", kind)
		h.Set("Content-Disposition", disposition)
		h.Set("Content-Transfer-Encoding", "base64")
		out = append(out, attached{h, a.Data})
	}
	return out, nil
}

func textPart(kind string) textproto.MIMEHeader {
	h := textproto.MIMEHeader{}
	h.Set("Content-Type", kind+"; charset=utf-8")
	h.Set("Content-Transfer-Encoding", "quoted-printable")
	return h
}

func quoted(text string) []byte {
	var b bytes.Buffer
	w := quotedprintable.NewWriter(&b)
	w.Write([]byte(text))
	w.Close()
	return b.Bytes()
}

// base64 in lines of 76, as a mail server wants them
func wrapped(data []byte) []byte {
	enc := base64.StdEncoding.EncodeToString(data)
	var b bytes.Buffer
	for len(enc) > 76 {
		b.WriteString(enc[:76] + "\r\n")
		enc = enc[76:]
	}
	b.WriteString(enc + "\r\n")
	return b.Bytes()
}

// body writes what follows the headers: one part when there is one thing to
// say, alternatives when the letter is in text and in HTML, and both inside
// a mixed part when files come with it
func body(b *bytes.Buffer, m Message, files []attached) error {
	both := m.Text != "" && m.HTML != ""
	// the words themselves, as one part or as alternatives
	words := func(head func(name, value string), out *bytes.Buffer) error {
		switch {
		case both:
			var inner bytes.Buffer
			w := multipart.NewWriter(&inner)
			head("Content-Type", "multipart/alternative; boundary="+w.Boundary())
			for _, p := range []struct{ kind, text string }{{"text/plain", m.Text}, {"text/html", m.HTML}} {
				part, err := w.CreatePart(textPart(p.kind))
				if err != nil {
					return err
				}
				part.Write(quoted(p.text))
			}
			w.Close()
			out.Write(inner.Bytes())
		case m.HTML != "":
			head("Content-Type", "text/html; charset=utf-8")
			head("Content-Transfer-Encoding", "quoted-printable")
			out.Write(quoted(m.HTML))
		default:
			head("Content-Type", "text/plain; charset=utf-8")
			head("Content-Transfer-Encoding", "quoted-printable")
			out.Write(quoted(m.Text))
		}
		return nil
	}
	if len(files) == 0 {
		var rest bytes.Buffer
		if err := words(func(name, value string) { b.WriteString(name + ": " + value + "\r\n") }, &rest); err != nil {
			return err
		}
		b.WriteString("\r\n")
		b.Write(rest.Bytes())
		return nil
	}
	var mixed bytes.Buffer
	w := multipart.NewWriter(&mixed)
	b.WriteString("Content-Type: multipart/mixed; boundary=" + w.Boundary() + "\r\n\r\n")
	first := textproto.MIMEHeader{}
	var rest bytes.Buffer
	if err := words(func(name, value string) { first.Set(name, value) }, &rest); err != nil {
		return err
	}
	part, err := w.CreatePart(first)
	if err != nil {
		return err
	}
	part.Write(rest.Bytes())
	for _, f := range files {
		part, err := w.CreatePart(f.header)
		if err != nil {
			return err
		}
		part.Write(wrapped(f.data))
	}
	w.Close()
	b.Write(mixed.Bytes())
	return nil
}

// withFrom is m with the transport's sender when it names none
//
// In an app with tenants the tenant's own MailFrom comes first, for a letter of
// a request, and for one of a queue, whose job has the tenant it was queued with.
func withFrom(ctx context.Context, m Message, from string) Message {
	if t := tenant.From(ctx); t != nil && t.MailFrom != "" {
		from = t.MailFrom
	}
	if m.From == "" {
		m.From = from
	}
	return m
}
