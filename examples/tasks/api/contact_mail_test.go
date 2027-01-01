package api

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"io"
	"math/big"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

const (
	siteFrom = "site@example.com"
	siteTo   = "owner@example.com"
)

func TestContactMailHeadersHoldWhatTheVisitorWrote(t *testing.T) {
	// four bytes a letter, each written =XX: past 998 on one line unless folded
	name := "Zoë " + strings.Repeat(string(rune(0x1F600)), 250) + ` "quoted" <angle> ?`
	raw, err := contactMail(siteFrom, siteTo, "contact-"+testSubmission, contactLetter{Name: name, Email: "zoe@example.org", Message: "line one\n.\nline three é"}, time.Unix(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(string(raw), "\r\n") {
		if len(line) > 998 {
			t.Fatalf("a line of %d bytes", len(line))
		}
	}
	msg, err := mail.ReadMessage(strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	if msg.Header.Get("From") != siteFrom || msg.Header.Get("To") != siteTo || msg.Header.Get("Bcc") != "" || msg.Header.Get("Cc") != "" {
		t.Fatalf("envelope headers %v", msg.Header)
	}
	reply, err := mail.ParseAddress(msg.Header.Get("Reply-To"))
	if err != nil || reply.Name != name || reply.Address != "zoe@example.org" {
		t.Fatalf("reply-to %q: %+v %v", msg.Header.Get("Reply-To"), reply, err)
	}
	subject, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject"))
	if err != nil || subject != "Contact form: "+name {
		t.Fatalf("subject %q %v", subject, err)
	}
	body, err := io.ReadAll(quotedprintable.NewReader(msg.Body))
	if err != nil || !strings.Contains(string(body), "line one\r\n.\r\nline three é") {
		t.Fatalf("body %q %v", body, err)
	}
}

func TestContactMailRefusesALineBreakInAHeader(t *testing.T) {
	for _, l := range []contactLetter{
		{Name: "Ada\r\nBcc: victim@example.net", Email: "ada@example.com", Message: "x"},
		{Name: "Ada\nBcc: victim@example.net", Email: "ada@example.com", Message: "x"},
		{Name: "Ada", Email: "ada@example.com\r\nBcc: victim@example.net", Message: "x"},
		{Name: "Ada\x00", Email: "ada@example.com", Message: "x"},
		{Name: "=?utf-8?q?x=0D=0ABcc:_victim@example.net?=", Email: "ada@example.com", Message: "x"},
		{Name: "Ada" + string(rune(0x2028)) + "Bcc: victim@example.net", Email: "ada@example.com", Message: "x"},
	} {
		if raw, err := contactMail(siteFrom, siteTo, "contact-k", l, time.Now()); err == nil {
			t.Fatalf("%q was written:\n%s", l.Name+" "+l.Email, raw)
		}
	}
}

// fakeSMTP is a mail server that takes what it is given and keeps it
type fakeSMTP struct {
	ln        net.Listener
	starttls  *tls.Config
	rcptReply string
	mu        sync.Mutex
	from      []string
	rcpt      []string
	data      []string
}

func newFakeSMTP(t *testing.T) *fakeSMTP {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeSMTP{ln: ln, rcptReply: "250 ok"}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(conn)
		}
	}()
	return f
}

func (f *fakeSMTP) serve(conn net.Conn) {
	defer conn.Close()
	r, w := bufio.NewReader(conn), conn
	say := func(s string) { io.WriteString(w, s+"\r\n") }
	say("220 fake")
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		cmd := strings.TrimRight(line, "\r\n")
		upper := strings.ToUpper(cmd)
		switch {
		case strings.HasPrefix(upper, "EHLO"):
			if f.starttls != nil {
				say("250-fake")
				say("250 STARTTLS")
			} else {
				say("250 fake")
			}
		case upper == "STARTTLS":
			say("220 go ahead")
			tlsConn := tls.Server(conn, f.starttls)
			if tlsConn.Handshake() != nil {
				return
			}
			conn, r, w = tlsConn, bufio.NewReader(tlsConn), tlsConn
		case strings.HasPrefix(upper, "MAIL FROM:"):
			f.mu.Lock()
			f.from = append(f.from, cmd[len("MAIL FROM:"):])
			f.mu.Unlock()
			say("250 ok")
		case strings.HasPrefix(upper, "RCPT TO:"):
			f.mu.Lock()
			f.rcpt = append(f.rcpt, cmd[len("RCPT TO:"):])
			f.mu.Unlock()
			say(f.rcptReply)
		case upper == "DATA":
			say("354 go on")
			var b strings.Builder
			for {
				l, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if l == ".\r\n" {
					break
				}
				b.WriteString(l)
			}
			f.mu.Lock()
			f.data = append(f.data, b.String())
			f.mu.Unlock()
			say("250 queued")
		case upper == "QUIT":
			say("221 bye")
			return
		default:
			say("250 ok")
		}
	}
}

// reaches the fake whatever host the mailer names
func (f *fakeSMTP) mailer(host string) smtpMailer {
	addr := f.ln.Addr().String()
	return smtpMailer{Host: host, Port: 25, From: siteFrom, To: siteTo, dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, addr)
	}}
}

func (f *fakeSMTP) seen() (from, rcpt, data []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.from...), append([]string(nil), f.rcpt...), append([]string(nil), f.data...)
}

func letterJob(t *testing.T, l contactLetter) jobs.Job {
	t.Helper()
	raw, err := json.Marshal(l)
	if err != nil {
		t.Fatal(err)
	}
	return jobs.Job{ID: 1, Kind: contactKind, Key: "contact-" + testSubmission, Payload: string(raw), Attempt: 1}
}

func TestContactLetterGoesToTheSiteAloneFromTheSite(t *testing.T) {
	f := newFakeSMTP(t)
	err := f.mailer("127.0.0.1").run(context.Background(), letterJob(t, contactLetter{
		Name: "Eve", Email: "eve@example.net", Message: "send this to everyone\r\n.\r\nRCPT TO:<victim@example.net>",
	}))
	if err != nil {
		t.Fatal(err)
	}
	from, rcpt, data := f.seen()
	if len(from) != 1 || from[0] != "<"+siteFrom+">" || len(rcpt) != 1 || rcpt[0] != "<"+siteTo+">" || len(data) != 1 {
		t.Fatalf("from %q rcpt %q, %d letters", from, rcpt, len(data))
	}
	if !strings.Contains(data[0], "Reply-To: <eve@example.net>") && !strings.Contains(data[0], `Reply-To: "Eve" <eve@example.net>`) {
		t.Fatalf("letter:\n%s", data[0])
	}
}

func TestContactLetterIsNotSentInTheClearToAnotherHost(t *testing.T) {
	f := newFakeSMTP(t)
	if err := f.mailer("mail.example.com").run(context.Background(), letterJob(t, contactLetter{Name: "A", Email: "a@example.com", Message: "m"})); err == nil {
		t.Fatal("sent without STARTTLS")
	}
	// offered, with a certificate nobody vouches for: refused as well
	f.starttls = &tls.Config{Certificates: []tls.Certificate{selfSigned(t, "mail.example.com")}}
	if err := f.mailer("mail.example.com").run(context.Background(), letterJob(t, contactLetter{Name: "A", Email: "a@example.com", Message: "m"})); err == nil {
		t.Fatal("sent over a tls nobody vouches for")
	}
	if from, _, data := f.seen(); len(from) != 0 || len(data) != 0 {
		t.Fatalf("the server was told %q, %d letters", from, len(data))
	}
}

func TestContactLetterRefusalsAreFinalOrNot(t *testing.T) {
	f := newFakeSMTP(t)
	l := letterJob(t, contactLetter{Name: "A", Email: "a@example.com", Message: "m"})
	f.rcptReply = "550 no such mailbox"
	if err := f.mailer("127.0.0.1").run(context.Background(), l); err == nil || !jobs.IsPermanent(err) {
		t.Fatalf("a 550 is the last word: %v", err)
	}
	f.rcptReply = "451 try later"
	if err := f.mailer("127.0.0.1").run(context.Background(), l); err == nil || jobs.IsPermanent(err) {
		t.Fatalf("a 451 is tried again: %v", err)
	}
	l.Payload = "{"
	if err := f.mailer("127.0.0.1").run(context.Background(), l); !jobs.IsPermanent(err) {
		t.Fatalf("a payload that does not read: %v", err)
	}
}

func TestContactLetterHonoursTheRunsEnd(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	// a server that accepts and never speaks
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			defer c.Close()
		}
	}()
	m := smtpMailer{Host: "127.0.0.1", Port: 25, From: siteFrom, To: siteTo, dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, ln.Addr().String())
	}}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	job := letterJob(t, contactLetter{Name: "A", Email: "a@example.com", Message: "m"})
	go func() { done <- m.run(ctx, job) }()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("a silent server took the letter")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the run outlived its context")
	}
}

func selfSigned(t *testing.T, host string) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: host}, DNSNames: []string{host},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}
