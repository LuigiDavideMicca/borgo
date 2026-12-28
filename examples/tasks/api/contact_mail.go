package api

import (
	"bytes"
	"context"
	"crypto/tls"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"strconv"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	_ "github.com/jackc/pgx/v5/stdlib"

	"tasks/env"
)

// smtpMailer sends the site's letters through one mail server, over
// STARTTLS. From and To are the site's own addresses: what a visitor wrote
// goes in Reply-To and in the body, never in the envelope.
type smtpMailer struct {
	Host     string
	Port     int
	Username string
	Password string
	From     string
	To       string
	// nil is a net.Dialer; a test reaches its own server under the Host it names
	dial func(ctx context.Context, network, addr string) (net.Conn, error)
}

func (m smtpMailer) run(ctx context.Context, j jobs.Job) error {
	var l contactLetter
	if err := json.Unmarshal([]byte(j.Payload), &l); err != nil {
		return jobs.Permanent(err)
	}
	msg, err := contactMail(m.From, m.To, j.Key, l, time.Now())
	if err != nil {
		return jobs.Permanent(err)
	}
	return m.deliver(ctx, msg)
}

// a header value carries no line break of the visitor's, written or encoded;
// the only ones in the letter's head are the folds written here
func headerSafe(values ...string) error {
	for _, v := range values {
		if strings.ContainsFunc(v, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
			return fmt.Errorf("a header would carry a control character: %q", v)
		}
		if lineSeparator(v) || strings.Contains(v, "=?") {
			return fmt.Errorf("a header would carry a line separator or an encoded word of the visitor's: %q", v)
		}
	}
	return nil
}

// an encoded-word is at most 75 characters, and a header line 998: between
// two words, a line break and a space, which a reader takes away again
func fold(v string) string { return strings.ReplaceAll(v, "?= =?", "?=\r\n =?") }

func contactMail(from, to, key string, l contactLetter, now time.Time) ([]byte, error) {
	if err := headerSafe(from, to, key, l.Name, l.Email); err != nil {
		return nil, err
	}
	domain := from[strings.LastIndexByte(from, '@')+1:]
	headers := [][2]string{
		{"From", from},
		{"To", to},
		{"Reply-To", fold((&mail.Address{Name: l.Name, Address: l.Email}).String())},
		{"Subject", fold(mime.QEncoding.Encode("utf-8", "Contact form: "+l.Name))},
		{"Date", now.Format(time.RFC1123Z)},
		// the job's key: a letter sent twice, by a run that died after the
		// server took it, is one letter to a client that reads this
		{"Message-ID", "<" + key + "@" + domain + ">"},
		{"MIME-Version", "1.0"},
		{"Content-Type", "text/plain; charset=utf-8"},
		{"Content-Transfer-Encoding", "quoted-printable"},
	}
	var b bytes.Buffer
	for _, h := range headers {
		b.WriteString(h[0] + ": " + h[1] + "\r\n")
	}
	b.WriteString("\r\n")
	body := quotedprintable.NewWriter(&b)
	text := strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(l.Message)
	if _, err := fmt.Fprintf(body, "%s <%s> wrote:\n\n%s\n", l.Name, l.Email, text); err != nil {
		return nil, err
	}
	if err := body.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func loopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (m smtpMailer) deliver(ctx context.Context, msg []byte) error {
	dial := m.dial
	if dial == nil {
		dial = (&net.Dialer{}).DialContext
	}
	conn, err := dial(ctx, "tcp", net.JoinHostPort(m.Host, strconv.Itoa(m.Port)))
	if err != nil {
		return err
	}
	defer conn.Close()
	// net/smtp takes no context: the run's end closes the connection
	defer context.AfterFunc(ctx, func() { conn.Close() })()
	c, err := smtp.NewClient(conn, m.Host)
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.Hello(m.From[strings.LastIndexByte(m.From, '@')+1:]); err != nil {
		return smtpError(err)
	}
	if ok, _ := c.Extension("STARTTLS"); ok {
		if err := c.StartTLS(&tls.Config{ServerName: m.Host, MinVersion: tls.VersionTLS12}); err != nil {
			return err
		}
	} else if !loopback(m.Host) {
		// fails closed: a server that does not offer it, or a network that took the offer out
		return errors.New("the mail server offers no STARTTLS: nothing was sent in the clear")
	}
	if m.Username != "" {
		if err := c.Auth(smtp.PlainAuth("", m.Username, m.Password, m.Host)); err != nil {
			return smtpError(err)
		}
	}
	if err := c.Mail(m.From); err != nil {
		return smtpError(err)
	}
	if err := c.Rcpt(m.To); err != nil {
		return smtpError(err)
	}
	w, err := c.Data()
	if err != nil {
		return smtpError(err)
	}
	if _, err := w.Write(msg); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return smtpError(err)
	}
	return c.Quit()
}

// a 5xx is the server's final word - a mailbox that does not exist, a login
// refused - and trying again would hear it again; a 4xx says try later
func smtpError(err error) error {
	var reply *textproto.Error
	if errors.As(err, &reply) && reply.Code >= 500 {
		return jobs.Permanent(err)
	}
	return err
}

const contactKind = "contact-mail"

// bareAddress is an address alone, without a name: the envelope's
func bareAddress(v string) bool {
	a, err := mail.ParseAddress(v)
	return err == nil && a.Name == "" && a.Address == v && ascii(v)
}

// StartContact gives the contact form its queue when DATABASE_URL is set,
// and refuses the boot when the rest of what sending needs is not.
func StartContact(ctx context.Context) error {
	e := env.Must()
	if e.DATABASE_URL == nil {
		return nil
	}
	var missing []string
	for name, v := range map[string]*string{"SMTP_HOST": e.SMTP_HOST, "CONTACT_FROM": e.CONTACT_FROM, "CONTACT_TO": e.CONTACT_TO} {
		if v == nil {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("contact: DATABASE_URL is set, and the form cannot send without %s", strings.Join(missing, ", "))
	}
	if !bareAddress(*e.CONTACT_FROM) || !bareAddress(*e.CONTACT_TO) {
		return errors.New("contact: CONTACT_FROM and CONTACT_TO are each one address, like site@example.com")
	}
	mailer := smtpMailer{Host: *e.SMTP_HOST, Port: e.SMTP_PORT, From: *e.CONTACT_FROM, To: *e.CONTACT_TO}
	if e.SMTP_USERNAME != nil {
		mailer.Username = *e.SMTP_USERNAME
	}
	if e.SMTP_PASSWORD != nil {
		mailer.Password = *e.SMTP_PASSWORD
	}
	pg, err := sql.Open("pgx", *e.DATABASE_URL)
	if err != nil {
		return err
	}
	if err := migrateJobs(ctx, pg); err != nil {
		return err
	}
	queue := jobs.New(pg)
	// a dead letter keeps the message for an admin to retry: a week, not thirty days
	queue.KeepDead = 7 * 24 * time.Hour
	queue.Register(jobs.Kind{
		Name:       contactKind,
		Attempts:   10, // a mail server down for two to four hours is waited out
		Backoff:    time.Minute,
		MaxBackoff: time.Hour,
		Timeout:    30 * time.Second,
		Run:        mailer.run,
	})
	if err := queue.Start(ctx); err != nil {
		return err
	}
	contactOutbox = func(ctx context.Context, key, payload string) (bool, error) {
		return queue.Enqueue(ctx, pg, contactKind, key, payload)
	}
	return nil
}

// the example's one migration on this database: an app with its own runner
// copies jobs.Schema into a file of it instead
func migrateJobs(ctx context.Context, pg *sql.DB) error {
	var exists bool
	if err := pg.QueryRowContext(ctx, `select to_regclass('borgo_jobs') is not null`).Scan(&exists); err != nil {
		return fmt.Errorf("contact: the database at DATABASE_URL cannot be read: %w", err)
	}
	if exists {
		return nil
	}
	_, err := pg.ExecContext(ctx, jobs.Schema)
	return err
}
