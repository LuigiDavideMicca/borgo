package mail

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/smtp"
	"net/textproto"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// Security is how an SMTP connection is kept private.
type Security string

const (
	// StartTLS begins in the clear and turns to TLS before anything is
	// said: port 587, and 25. A server that does not offer it is not
	// spoken to - a letter is never sent in the clear because somebody on
	// the way took the offer out. The zero Security is StartTLS
	StartTLS Security = "starttls"
	// TLS is TLS from the first byte: port 465
	TLS Security = "tls"
	// Plain is no TLS at all: a relay on this machine, a container beside
	// this one, a catcher on a developer's laptop. A password is sent on it
	// only to this machine, which is net/smtp's rule
	Plain Security = "plain"
)

// SMTP sends through a mail server. The zero value of every field but Addr
// is a choice that holds: TLS by STARTTLS and required, thirty seconds for
// the whole of one send.
type SMTP struct {
	// "smtp.example.org:587"
	Addr string
	// StartTLS when empty
	Security Security
	// AUTH PLAIN with these, when Username is set; only ever over TLS, or
	// to this machine
	Username, Password string
	// the sender of a Message that names none
	From string
	// how long one Send may take, the connection, the TLS and the server's
	// last answer included: thirty seconds when unset
	Timeout time.Duration
	// what the server's certificate is checked against: its host name,
	// with the machine's roots, when nil
	TLSConfig *tls.Config
	// how this machine names itself to the server: "localhost" when empty
	LocalName string
}

// Usable says what is wrong with the settings, or nil: at boot, before the
// first letter finds out.
func (s *SMTP) Usable() error {
	if _, _, err := net.SplitHostPort(s.Addr); err != nil {
		return fmt.Errorf("mail: the SMTP address %q is not host:port", s.Addr)
	}
	switch s.Security {
	case "", StartTLS, TLS, Plain:
	default:
		return fmt.Errorf("mail: the SMTP security %q is none of starttls, tls and plain", s.Security)
	}
	if s.From != "" {
		if _, err := address("From", s.From); err != nil {
			return err
		}
	}
	return nil
}

// Send composes the message and hands it to the server. ErrInvalid for a
// message that cannot be sent, ErrRejected for a refusal the server will
// repeat (a 5xx answer); anything else - the server away, a 4xx - is worth
// another try.
func (s *SMTP) Send(ctx context.Context, m Message) error {
	if err := s.Usable(); err != nil {
		return err
	}
	e, err := Compose(withFrom(ctx, m, s.From))
	if err != nil {
		return err
	}
	timeout := s.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	host, _, _ := net.SplitHostPort(s.Addr)

	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", s.Addr)
	if err != nil {
		return fmt.Errorf("mail: reach %s: %w", s.Addr, err)
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	conn.SetDeadline(deadline)
	// a context that is cancelled before its deadline ends the send too:
	// net/smtp knows no context, and a closed connection is what it hears
	done := make(chan struct{})
	defer close(done)
	// it is handed the connection that was dialled: conn is assigned again
	// below for TLS from the first byte, and a goroutine that read the
	// variable would race with that
	go func(raw net.Conn) {
		select {
		case <-ctx.Done():
			raw.Close()
		case <-done:
		}
	}(conn)

	tlsConfig := s.TLSConfig.Clone()
	if tlsConfig == nil {
		tlsConfig = &tls.Config{}
	}
	if tlsConfig.ServerName == "" {
		tlsConfig.ServerName = host
	}
	if tlsConfig.MinVersion == 0 {
		tlsConfig.MinVersion = tls.VersionTLS12
	}
	if s.Security == TLS {
		secure := tls.Client(conn, tlsConfig)
		if err := secure.HandshakeContext(ctx); err != nil {
			return fmt.Errorf("mail: TLS with %s: %w", s.Addr, err)
		}
		conn = secure
	}
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		return said("greeting", err)
	}
	defer c.Close()
	name := s.LocalName
	if name == "" {
		name = "localhost"
	}
	if err := c.Hello(name); err != nil {
		return said("EHLO", err)
	}
	if s.Security == "" || s.Security == StartTLS {
		if ok, _ := c.Extension("STARTTLS"); !ok {
			return fmt.Errorf("mail: %s does not offer STARTTLS, and the letter is not sent in the clear: set Security to mail.TLS for a port that speaks TLS at once, or to mail.Plain for a relay on this machine", s.Addr)
		}
		if err := c.StartTLS(tlsConfig); err != nil {
			return fmt.Errorf("mail: STARTTLS with %s: %w", s.Addr, err)
		}
	}
	if s.Username != "" {
		// PlainAuth itself refuses a connection that is neither TLS nor to
		// this machine
		if err := c.Auth(smtp.PlainAuth("", s.Username, s.Password, host)); err != nil {
			return said("AUTH", err)
		}
	}
	if err := c.Mail(e.From); err != nil {
		return said("MAIL FROM", err)
	}
	for _, to := range e.To {
		if err := c.Rcpt(to); err != nil {
			return said("RCPT TO", err)
		}
	}
	w, err := c.Data()
	if err != nil {
		return said("DATA", err)
	}
	if _, err := w.Write(e.Data); err != nil {
		return said("the message", err)
	}
	if err := w.Close(); err != nil {
		return said("the end of the message", err)
	}
	// the server has the letter: a goodbye that fails is not a letter that did
	c.Quit()
	return nil
}

// said is a step's error: one the server will repeat when it answered 5xx.
// What a server answers names the mailbox it refused, and this error is
// what a log and a dead job keep: the answer goes through jobs.Scrub, which
// leaves of a mailbox its domain
func said(step string, err error) error {
	var answer *textproto.Error
	if errors.As(err, &answer) {
		if answer.Code >= 500 && answer.Code < 600 {
			return fmt.Errorf("%w: %s: %d %s", ErrRejected, step, answer.Code, jobs.Scrub(answer.Msg))
		}
		return fmt.Errorf("mail: %s: %d %s", step, answer.Code, jobs.Scrub(answer.Msg))
	}
	return fmt.Errorf("mail: %s: %w", step, err)
}
