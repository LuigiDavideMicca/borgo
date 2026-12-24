package mail

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"math/big"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

// a mail server for the tests, on this machine: it speaks enough SMTP to be
// sent a letter, and says what it was told
type server struct {
	t        *testing.T
	ln       net.Listener
	cert     tls.Certificate
	implicit bool
	// what it offers and how it answers
	noStartTLS bool
	answers    map[string]string // a command's first word -> the answer instead of 250
	hang       string            // a command it never answers

	mu       sync.Mutex
	commands []string
	data     string
	secure   bool
}

func certificate(t *testing.T) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "127.0.0.1"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IsCA: true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, _ := x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(leaf)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, pool
}

func serve(t *testing.T, s *server) (*server, *tls.Config) {
	t.Helper()
	cert, pool := certificate(t)
	s.t, s.cert = t, cert
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s.ln = ln
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go s.talk(conn)
		}
	}()
	return s, &tls.Config{RootCAs: pool}
}

func (s *server) addr() string { return s.ln.Addr().String() }

func (s *server) said() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.commands, " | ")
}

func (s *server) talk(conn net.Conn) {
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(20 * time.Second))
	if s.implicit {
		secure := tls.Server(conn, &tls.Config{Certificates: []tls.Certificate{s.cert}})
		if secure.Handshake() != nil {
			return
		}
		conn = secure
		s.mu.Lock()
		s.secure = true
		s.mu.Unlock()
	}
	r := bufio.NewReader(conn)
	say := func(line string) { conn.Write([]byte(line + "\r\n")) }
	say("220 test ESMTP")
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		word := strings.ToUpper(strings.SplitN(line, " ", 2)[0])
		s.mu.Lock()
		s.commands = append(s.commands, line)
		secure := s.secure
		s.mu.Unlock()
		if word == s.hang {
			time.Sleep(15 * time.Second)
			return
		}
		if answer, ok := s.answers[word]; ok {
			say(answer)
			continue
		}
		switch word {
		case "EHLO":
			if !secure && !s.noStartTLS {
				say("250-test")
				say("250-STARTTLS")
			} else {
				say("250-test")
			}
			say("250 AUTH PLAIN")
		case "STARTTLS":
			say("220 go on")
			upgraded := tls.Server(conn, &tls.Config{Certificates: []tls.Certificate{s.cert}})
			if upgraded.Handshake() != nil {
				return
			}
			conn, r = upgraded, bufio.NewReader(upgraded)
			s.mu.Lock()
			s.secure = true
			s.mu.Unlock()
		case "AUTH":
			say("235 welcome")
		case "DATA":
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
				b.WriteString(strings.TrimPrefix(l, "."))
			}
			s.mu.Lock()
			s.data = b.String()
			s.mu.Unlock()
			say("250 queued")
		case "QUIT":
			say("221 bye")
			return
		default:
			say("250 ok")
		}
	}
}

var letter = Message{From: "Ada <ada@example.org>", To: []string{"bob@example.com"}, Bcc: []string{"hidden@example.com"}, Subject: "Hello",
	Text: "one\n.two, a line that begins with a dot\n"}

func TestSMTPSendsOverSTARTTLSWithItsPassword(t *testing.T) {
	s, roots := serve(t, &server{})
	smtp := &SMTP{Addr: s.addr(), Username: "user", Password: "pass", TLSConfig: roots}
	if err := smtp.Send(context.Background(), letter); err != nil {
		t.Fatal(err)
	}
	said := s.said()
	auth := "AUTH PLAIN " + base64.StdEncoding.EncodeToString([]byte("\x00user\x00pass"))
	for _, want := range []string{"STARTTLS | EHLO localhost | " + auth, "MAIL FROM:<ada@example.org>", "RCPT TO:<bob@example.com> | RCPT TO:<hidden@example.com> | DATA"} {
		if !strings.Contains(said, want) {
			t.Errorf("the server was not told %q:\n%s", want, said)
		}
	}
	if !strings.Contains(s.data, "Subject: Hello\r\n") || !strings.Contains(s.data, "\r\n.two, a line") || strings.Contains(s.data, "hidden@") {
		t.Errorf("the message as the server got it:\n%q", s.data)
	}
}

func TestSMTPNeverFallsBackToTheClear(t *testing.T) {
	// a server - or somebody between - that does not offer STARTTLS
	s, roots := serve(t, &server{noStartTLS: true})
	smtp := &SMTP{Addr: s.addr(), Username: "user", Password: "pass", TLSConfig: roots}
	err := smtp.Send(context.Background(), letter)
	if err == nil || !strings.Contains(err.Error(), "STARTTLS") {
		t.Fatalf("%v", err)
	}
	if said := s.said(); strings.Contains(said, "AUTH") || strings.Contains(said, "MAIL") {
		t.Errorf("a password or a letter went out in the clear: %s", said)
	}
	// and a certificate nobody vouches for is not spoken to
	s2, _ := serve(t, &server{})
	err = (&SMTP{Addr: s2.addr(), Username: "user", Password: "pass"}).Send(context.Background(), letter)
	if err == nil || strings.Contains(s2.said(), "AUTH") || strings.Contains(s2.said(), "MAIL") {
		t.Errorf("a server with an unknown certificate was sent to: %v, %s", err, s2.said())
	}
}

func TestSMTPOverTLSFromTheFirstByte(t *testing.T) {
	s, roots := serve(t, &server{implicit: true})
	if err := (&SMTP{Addr: s.addr(), Security: TLS, TLSConfig: roots, From: "noreply@example.org"}).Send(context.Background(),
		Message{To: []string{"bob@example.com"}, Subject: "s", Text: "t"}); err != nil {
		t.Fatal(err)
	}
	if said := s.said(); strings.Contains(said, "STARTTLS") || !strings.Contains(said, "MAIL FROM:<noreply@example.org>") {
		t.Errorf("%s", said)
	}
}

func TestSMTPPlainIsForThisMachineAndSaysSo(t *testing.T) {
	s, _ := serve(t, &server{noStartTLS: true})
	if err := (&SMTP{Addr: s.addr(), Security: Plain}).Send(context.Background(), letter); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(s.said(), "STARTTLS") || s.data == "" {
		t.Errorf("%s", s.said())
	}
}

func TestSMTPTellsARefusalForGoodFromOneForNow(t *testing.T) {
	gone, _ := serve(t, &server{noStartTLS: true, answers: map[string]string{"RCPT": "550 5.1.1 no such user"}})
	err := (&SMTP{Addr: gone.addr(), Security: Plain}).Send(context.Background(), letter)
	if !errors.Is(err, ErrRejected) || !strings.Contains(err.Error(), "550") {
		t.Errorf("a 550: %v", err)
	}
	busy, _ := serve(t, &server{noStartTLS: true, answers: map[string]string{"MAIL": "451 4.3.0 try later"}})
	err = (&SMTP{Addr: busy.addr(), Security: Plain}).Send(context.Background(), letter)
	if err == nil || errors.Is(err, ErrRejected) || errors.Is(err, ErrInvalid) {
		t.Errorf("a 451: %v", err)
	}
	if busy.data != "" || gone.data != "" {
		t.Error("a refused letter was sent")
	}
}

func TestSMTPGivesUpOnAServerThatDoesNotAnswer(t *testing.T) {
	s, _ := serve(t, &server{noStartTLS: true, hang: "MAIL"})
	began := time.Now()
	err := (&SMTP{Addr: s.addr(), Security: Plain, Timeout: 300 * time.Millisecond}).Send(context.Background(), letter)
	if err == nil || time.Since(began) > 5*time.Second {
		t.Fatalf("%v after %v", err, time.Since(began))
	}
	if errors.Is(err, ErrRejected) {
		t.Errorf("a server that hangs is not one that refused: %v", err)
	}
	// and on the caller's word, before the timeout
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(200*time.Millisecond, cancel)
	began = time.Now()
	err = (&SMTP{Addr: s.addr(), Security: Plain, Timeout: time.Minute}).Send(ctx, letter)
	if err == nil || time.Since(began) > 5*time.Second {
		t.Fatalf("cancelled: %v after %v", err, time.Since(began))
	}
	// nobody listening
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	if err := (&SMTP{Addr: addr, Security: Plain, Timeout: 2 * time.Second}).Send(context.Background(), letter); err == nil || errors.Is(err, ErrRejected) {
		t.Errorf("nobody there: %v", err)
	}
}

func TestSMTPRefusesBeforeItConnects(t *testing.T) {
	s, _ := serve(t, &server{noStartTLS: true})
	bad := letter
	bad.Subject = "x\r\nBcc: eve@example.com"
	if err := (&SMTP{Addr: s.addr(), Security: Plain}).Send(context.Background(), bad); !errors.Is(err, ErrInvalid) {
		t.Errorf("%v", err)
	}
	inject := letter
	inject.To = []string{"bob@example.com>\r\nRCPT TO:<eve@example.com"}
	if err := (&SMTP{Addr: s.addr(), Security: Plain}).Send(context.Background(), inject); !errors.Is(err, ErrInvalid) {
		t.Errorf("%v", err)
	}
	time.Sleep(50 * time.Millisecond)
	if s.said() != "" {
		t.Errorf("the server heard of a letter that was refused: %s", s.said())
	}
	for _, unusable := range []*SMTP{{Addr: "no-port"}, {Addr: "h:25", Security: "ssl"}, {Addr: "h:25", From: "not an address"}} {
		if unusable.Usable() == nil || unusable.Send(context.Background(), letter) == nil {
			t.Errorf("%+v is usable", unusable)
		}
	}
	if err := (&SMTP{Addr: "smtp.example.org:587"}).Usable(); err != nil {
		t.Error(err)
	}
}
