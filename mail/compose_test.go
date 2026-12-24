package mail

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	netmail "net/mail"
	"strings"
	"testing"
)

func parse(t testing.TB, raw []byte) *netmail.Message {
	t.Helper()
	msg, err := netmail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("what was composed does not read as a message: %v\n%s", err, raw)
	}
	return msg
}

func bodyOf(t testing.TB, header func(string) string, r io.Reader) string {
	t.Helper()
	switch header("Content-Transfer-Encoding") {
	case "quoted-printable":
		r = quotedprintable.NewReader(r)
	case "base64":
		r = base64.NewDecoder(base64.StdEncoding, r)
	}
	raw, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func parts(t testing.TB, contentType string, r io.Reader) (string, []*multipart.Part, []string) {
	t.Helper()
	kind, params, err := mime.ParseMediaType(contentType)
	if err != nil {
		t.Fatalf("%q: %v", contentType, err)
	}
	mr := multipart.NewReader(r, params["boundary"])
	var out []*multipart.Part
	var bodies []string
	for {
		p, err := mr.NextRawPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(p)
		out = append(out, p)
		bodies = append(bodies, string(raw))
	}
	return kind, out, bodies
}

func TestATextLetterIsOnePartQuotedPrintable(t *testing.T) {
	e, err := Compose(Message{From: "Ada <ada@example.org>", To: []string{"bob@example.com"}, Subject: "Hello", Text: "Ciao, è ora.\nSecond line.\n"})
	if err != nil {
		t.Fatal(err)
	}
	if e.From != "ada@example.org" || len(e.To) != 1 || e.To[0] != "bob@example.com" {
		t.Fatalf("the envelope: %+v", e)
	}
	msg := parse(t, e.Data)
	if got := msg.Header.Get("From"); got != `"Ada" <ada@example.org>` {
		t.Errorf("From: %q", got)
	}
	if msg.Header.Get("To") != "<bob@example.com>" || msg.Header.Get("Subject") != "Hello" || msg.Header.Get("Mime-Version") != "1.0" {
		t.Errorf("%v", msg.Header)
	}
	if _, err := msg.Header.Date(); err != nil {
		t.Errorf("Date: %v", err)
	}
	if id := msg.Header.Get("Message-Id"); !strings.HasPrefix(id, "<") || !strings.HasSuffix(id, "@example.org>") {
		t.Errorf("Message-ID: %q", id)
	}
	if ct := msg.Header.Get("Content-Type"); ct != "text/plain; charset=utf-8" {
		t.Errorf("Content-Type: %q", ct)
	}
	if got := bodyOf(t, msg.Header.Get, msg.Body); got != "Ciao, è ora.\r\nSecond line.\r\n" {
		t.Errorf("the body: %q", got)
	}
	// on the wire every line ends CRLF, and none is bare
	if strings.Contains(strings.ReplaceAll(string(e.Data), "\r\n", ""), "\n") || strings.Contains(strings.ReplaceAll(string(e.Data), "\r\n", ""), "\r") {
		t.Errorf("a bare CR or LF:\n%q", e.Data)
	}
}

func TestTextAndHTMLAreAlternativesAndAttachmentsAreMixed(t *testing.T) {
	m := Message{
		From: "ada@example.org", To: []string{"Bob <bob@example.com>", "eve@example.com"}, Cc: []string{"cc@example.com"},
		Bcc: []string{"hidden@example.com"}, ReplyTo: "reply@example.org", Subject: "Fattura n° 12 – città",
		Text: "plain", HTML: "<p>rich é</p>",
		Headers:     map[string]string{"List-Unsubscribe": "<https://example.org/u/1>", "X-Campaign": "più"},
		Attachments: []Attachment{{Name: "fattura n°12.pdf", ContentType: "application/pdf", Data: bytes.Repeat([]byte{0, 1, 2, 250}, 300)}, {Name: "notes.txt", Data: []byte("hi")}},
	}
	e, err := Compose(m)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(e.To, " "); got != "bob@example.com eve@example.com cc@example.com hidden@example.com" {
		t.Errorf("the envelope's recipients: %q", got)
	}
	if bytes.Contains(e.Data, []byte("hidden@example.com")) {
		t.Error("a blind copy is named in the message")
	}
	msg := parse(t, e.Data)
	dec := new(mime.WordDecoder)
	if s, _ := dec.DecodeHeader(msg.Header.Get("Subject")); s != m.Subject {
		t.Errorf("Subject: %q", s)
	}
	if s, _ := dec.DecodeHeader(msg.Header.Get("X-Campaign")); s != "più" || msg.Header.Get("List-Unsubscribe") != "<https://example.org/u/1>" {
		t.Errorf("the app's headers: %v", msg.Header)
	}
	if msg.Header.Get("Reply-To") != "<reply@example.org>" || msg.Header.Get("Cc") != "<cc@example.com>" || msg.Header.Get("Bcc") != "" {
		t.Errorf("%v", msg.Header)
	}
	kind, mixed, bodies := parts(t, msg.Header.Get("Content-Type"), msg.Body)
	if kind != "multipart/mixed" || len(mixed) != 3 {
		t.Fatalf("%s with %d parts", kind, len(mixed))
	}
	akind, alt, abodies := parts(t, mixed[0].Header.Get("Content-Type"), strings.NewReader(bodies[0]))
	if akind != "multipart/alternative" || len(alt) != 2 {
		t.Fatalf("%s with %d parts", akind, len(alt))
	}
	// the plain one first: a reader shows the last it can
	if alt[0].Header.Get("Content-Type") != "text/plain; charset=utf-8" || alt[1].Header.Get("Content-Type") != "text/html; charset=utf-8" {
		t.Errorf("%v %v", alt[0].Header, alt[1].Header)
	}
	if got := bodyOf(t, alt[1].Header.Get, strings.NewReader(abodies[1])); got != "<p>rich é</p>" {
		t.Errorf("html: %q", got)
	}
	if mixed[1].Header.Get("Content-Type") != "application/pdf" || mixed[1].FileName() != "fattura n°12.pdf" {
		t.Errorf("the attachment: %v %q", mixed[1].Header, mixed[1].FileName())
	}
	if got := bodyOf(t, mixed[1].Header.Get, strings.NewReader(bodies[1])); got != string(m.Attachments[0].Data) {
		t.Error("the attachment does not come back as it was")
	}
	for _, line := range strings.Split(bodies[1], "\r\n") {
		if len(line) > 76 {
			t.Fatalf("a base64 line of %d", len(line))
		}
	}
	if ct := mixed[2].Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Errorf("a type guessed from the name: %q", ct)
	}
}

func TestHTMLAloneIsSentAsHTML(t *testing.T) {
	e, err := Compose(Message{From: "a@example.org", To: []string{"b@example.com"}, Subject: "x", HTML: "<b>x</b>"})
	if err != nil {
		t.Fatal(err)
	}
	if ct := parse(t, e.Data).Header.Get("Content-Type"); ct != "text/html; charset=utf-8" {
		t.Errorf("%q", ct)
	}
}

func TestALongHeaderIsFoldedAndReadsBackWhole(t *testing.T) {
	long := strings.Repeat("parola lunghissima è ", 30)
	to := make([]string, 40)
	for i := range to {
		to[i] = "someone-with-a-long-name-" + strings.Repeat("x", i%7) + "@example.com"
	}
	e, err := Compose(Message{From: "a@example.org", To: to, Subject: long, Text: "x"})
	if err != nil {
		t.Fatal(err)
	}
	head, _, _ := bytes.Cut(e.Data, []byte("\r\n\r\n"))
	for _, line := range strings.Split(string(head), "\r\n") {
		if len(line) > 998 {
			t.Fatalf("a header line of %d bytes", len(line))
		}
	}
	msg := parse(t, e.Data)
	if s, _ := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject")); s != strings.TrimSpace(long) {
		t.Errorf("the subject came back as %q", s)
	}
	list, err := msg.Header.AddressList("To")
	if err != nil || len(list) != 40 {
		t.Errorf("%d recipients read back: %v", len(list), err)
	}
}

func TestWhatCannotBeALetterIsRefused(t *testing.T) {
	ok := Message{From: "a@example.org", To: []string{"b@example.com"}, Subject: "s", Text: "t"}
	if _, err := Compose(ok); err != nil {
		t.Fatal(err)
	}
	change := func(f func(m *Message)) Message {
		m := ok
		m.Headers = map[string]string{}
		f(&m)
		return m
	}
	for name, m := range map[string]Message{
		"no sender":                    change(func(m *Message) { m.From = "" }),
		"no recipient":                 change(func(m *Message) { m.To = nil }),
		"no body":                      change(func(m *Message) { m.Text = "" }),
		"a sender that is no address":  change(func(m *Message) { m.From = "not an address" }),
		"two senders":                  change(func(m *Message) { m.From = "a@example.org, b@example.org" }),
		"a recipient that is a list":   change(func(m *Message) { m.To = []string{"b@example.com, c@example.com"} }),
		"LF in the subject":            change(func(m *Message) { m.Subject = "hi\nBcc: eve@example.com" }),
		"CR in the subject":            change(func(m *Message) { m.Subject = "hi\rBcc: eve@example.com" }),
		"CRLF in the subject":          change(func(m *Message) { m.Subject = "hi\r\nBcc: eve@example.com" }),
		"NUL in the subject":           change(func(m *Message) { m.Subject = "hi\x00" }),
		"LF in a recipient":            change(func(m *Message) { m.To = []string{"b@example.com\nBcc: eve@example.com"} }),
		"CRLF in a recipient's name":   change(func(m *Message) { m.To = []string{"\"Bob\r\nBcc: eve@example.com\" <b@example.com>"} }),
		"LF in the sender":             change(func(m *Message) { m.From = "a@example.org\nX: y" }),
		"LF in a copy":                 change(func(m *Message) { m.Cc = []string{"c@example.com\n"} }),
		"LF in a blind copy":           change(func(m *Message) { m.Bcc = []string{"c@example.com\r\nDATA"} }),
		"LF in the reply address":      change(func(m *Message) { m.ReplyTo = "r@example.org\nX: y" }),
		"LF in a header's value":       change(func(m *Message) { m.Headers["X-A"] = "v\r\nBcc: eve@example.com" }),
		"LF in a header's name":        change(func(m *Message) { m.Headers["X-A\nBcc"] = "v" }),
		"a colon in a header's name":   change(func(m *Message) { m.Headers["X-A: v\r\nBcc"] = "v" }),
		"a space in a header's name":   change(func(m *Message) { m.Headers["X A"] = "v" }),
		"an empty header name":         change(func(m *Message) { m.Headers[""] = "v" }),
		"a header borgo writes":        change(func(m *Message) { m.Headers["subject"] = "another" }),
		"a second Bcc as a header":     change(func(m *Message) { m.Headers["Bcc"] = "eve@example.com" }),
		"a second Content-Type":        change(func(m *Message) { m.Headers["content-type"] = "text/x" }),
		"an attachment with no name":   change(func(m *Message) { m.Attachments = []Attachment{{Data: []byte("x")}} }),
		"LF in an attachment's name":   change(func(m *Message) { m.Attachments = []Attachment{{Name: "a\r\nX: y.txt", Data: []byte("x")}} }),
		"a path as an attachment name": change(func(m *Message) { m.Attachments = []Attachment{{Name: "../a.txt", Data: []byte("x")}} }),
		"LF in an attachment's type": change(func(m *Message) {
			m.Attachments = []Attachment{{Name: "a", ContentType: "text/plain\r\nX: y", Data: []byte("x")}}
		}),
		"an attachment type that is none": change(func(m *Message) {
			m.Attachments = []Attachment{{Name: "a", ContentType: "nonsense", Data: []byte("x")}}
		}),
		"a space in the address":  change(func(m *Message) { m.To = []string{`"a b"@example.com`} }),
		"an angle in the address": change(func(m *Message) { m.To = []string{`"a>b"@example.com`} }),
	} {
		e, err := Compose(m)
		if !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v\n%s", name, err, e.Data)
		}
		if len(e.Data) != 0 || e.From != "" || len(e.To) != 0 {
			t.Errorf("%s: refused, and something was composed all the same", name)
		}
	}
}

// whatever the app is handed by a visitor - a name, a subject, an address -
// the message either is refused or reads back as exactly the headers asked
// for: nothing a visitor writes becomes a header or a recipient of its own
func FuzzCompose(f *testing.F) {
	f.Add("Ada <ada@example.org>", "bob@example.com", "Hello", "X-Tag", "v", "body", "a.txt")
	f.Add("ada@example.org", "bob@example.com\r\nBcc: eve@example.com", "s", "X-A", "v", "b", "a")
	f.Add("ada@example.org", "bob@example.com", "s\r\nBcc: eve@example.com\r\n\r\nbody", "X-A", "v\nX-B: w", "b", "a")
	f.Add("ada@example.org", "\"x\r\n\" <bob@example.com>", "=?utf-8?q?=0D=0ABcc:_eve@example.com?=", "X-A\r\nBcc", "v", ".\r\n.\r\nMAIL FROM:<x@y>", "a\"; x=\"y")
	f.Add("a@b", "c@d", strings.Repeat("é", 400), "X-Long", strings.Repeat("w ", 600), "\r\n.\r\n", "né.pdf")
	f.Fuzz(func(t *testing.T, from, to, subject, name, value, body, file string) {
		m := Message{From: from, To: []string{to}, Subject: subject, Text: body, Headers: map[string]string{name: value},
			Attachments: []Attachment{{Name: file, Data: []byte(body)}}}
		e, err := Compose(m)
		if err != nil {
			if !errors.Is(err, ErrInvalid) {
				t.Fatalf("a refusal that is not ErrInvalid: %v", err)
			}
			return
		}
		rest := strings.ReplaceAll(string(e.Data), "\r\n", "")
		if strings.ContainsAny(rest, "\r\n") {
			t.Fatalf("a bare CR or LF in %q", e.Data)
		}
		msg, err := netmail.ReadMessage(bytes.NewReader(e.Data))
		if err != nil {
			t.Fatalf("does not read back: %v\n%q", err, e.Data)
		}
		allowed := map[string]bool{"From": true, "To": true, "Subject": true, "Date": true, "Message-Id": true, "Mime-Version": true,
			"Content-Type": true, "Content-Transfer-Encoding": true, netmail.Header{}.Get(""): false}
		for key, values := range msg.Header {
			if !allowed[key] && !strings.EqualFold(key, name) {
				t.Fatalf("a header nobody asked for: %q in %q", key, e.Data)
			}
			if len(values) != 1 {
				t.Fatalf("%q is there %d times", key, len(values))
			}
		}
		want, _ := netmail.ParseAddress(to)
		got, err := msg.Header.AddressList("To")
		if err != nil || len(got) != 1 || got[0].Address != want.Address || len(e.To) != 1 || e.To[0] != want.Address {
			t.Fatalf("the recipient %q became %v / %v (%v)", to, got, e.To, err)
		}
		// runs of spaces are folded to one, as a header's folding would leave them
		if s, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject")); err != nil || s != strings.Join(strings.Fields(subject), " ") {
			t.Fatalf("the subject %q became %q (%v)", subject, s, err)
		}
		if strings.ContainsAny(e.From, " \r\n<>") || strings.ContainsAny(e.To[0], " \r\n<>") {
			t.Fatalf("an envelope address that is more than an address: %q %q", e.From, e.To)
		}
	})
}
