package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	netmail "net/mail"
	"net/url"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// Provider is a mail service with an HTTP API, as HTTP speaks to one: it
// turns a message into the request that service wants. The answer is read
// by HTTP, the same for all: 2xx is sent.
type Provider interface {
	// e is m composed: for a service that takes the message whole
	Request(ctx context.Context, m Message, e Envelope) (*http.Request, error)
}

// HTTP sends through a Provider.
type HTTP struct {
	Provider Provider
	// the sender of a Message that names none
	From string
	// a client with a fifteen-second timeout that follows no redirect, when
	// nil: a request that carries a key is not sent wherever it is told
	Client *http.Client
}

var defaultClient = &http.Client{
	Timeout:       15 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// Send composes the message - so that what SMTP would refuse this refuses
// too - and makes the provider's request. 2xx is sent. 408, 425, 429 and
// 5xx are worth another try; any other answer is ErrRejected.
func (h *HTTP) Send(ctx context.Context, m Message) error {
	if h.Provider == nil {
		return errors.New("mail: an HTTP transport with no Provider")
	}
	m = withFrom(ctx, m, h.From)
	e, err := Compose(m)
	if err != nil {
		return err
	}
	req, err := h.Provider.Request(ctx, m, e)
	if err != nil {
		return err
	}
	client := h.Client
	if client == nil {
		client = defaultClient
	}
	res, err := client.Do(req.WithContext(ctx))
	if err != nil {
		// the address may carry a key: the error names the host alone
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("mail: reach %s: %w", req.URL.Host, err)
	}
	defer res.Body.Close()
	// what the provider says is for a log, and is cut: nothing it answers
	// is worth a megabyte - and scrubbed, since it names who the letter was to
	said, _ := io.ReadAll(io.LimitReader(res.Body, 512))
	said = []byte(jobs.Scrub(string(said)))
	switch {
	case res.StatusCode >= 200 && res.StatusCode < 300:
		return nil
	case res.StatusCode == 408 || res.StatusCode == 425 || res.StatusCode == 429 || res.StatusCode >= 500:
		return fmt.Errorf("mail: %s answered %d: %s", req.URL.Host, res.StatusCode, bytes.TrimSpace(said))
	}
	return fmt.Errorf("%w: %s answered %d: %s", ErrRejected, req.URL.Host, res.StatusCode, bytes.TrimSpace(said))
}

// JSON is a Provider for a service that takes a letter as one JSON object,
// posted with a bearer token: from, to, cc, bcc, reply_to, subject, text,
// html, headers, and attachments as {filename, content, content_type} with
// the content in base64. Several services take this shape or one near it;
// for one that does not, a Provider is one method.
type JSON struct {
	// where the object is posted: https, or http to this machine
	URL string
	// sent as "Authorization: Bearer <Token>"
	Token string
}

type jsonLetter struct {
	From        string            `json:"from"`
	To          []string          `json:"to,omitempty"`
	Cc          []string          `json:"cc,omitempty"`
	Bcc         []string          `json:"bcc,omitempty"`
	ReplyTo     string            `json:"reply_to,omitempty"`
	Subject     string            `json:"subject"`
	Text        string            `json:"text,omitempty"`
	HTML        string            `json:"html,omitempty"`
	Headers     map[string]string `json:"headers,omitempty"`
	Attachments []jsonFile        `json:"attachments,omitempty"`
}

type jsonFile struct {
	Filename    string `json:"filename"`
	Content     string `json:"content"`
	ContentType string `json:"content_type,omitempty"`
}

// Request is Provider's.
func (p JSON) Request(ctx context.Context, m Message, _ Envelope) (*http.Request, error) {
	u, err := url.Parse(p.URL)
	if err != nil || u.Host == "" || (u.Scheme != "https" && !(u.Scheme == "http" && loopback(u.Hostname()))) {
		return nil, errors.New("mail: the provider's URL is https, or http to this machine")
	}
	letter := jsonLetter{Subject: m.Subject, Text: m.Text, HTML: m.HTML, Headers: m.Headers}
	// every address is sent as it was parsed, written again - never the
	// text it was parsed from, which the provider's parser may read as
	// something else: a comment with a comma in it is two recipients to one
	// that splits on commas
	one := func(what, s string) string {
		if s == "" || err != nil {
			return ""
		}
		var a *netmail.Address
		if a, err = address(what, s); err != nil {
			return ""
		}
		if a.Name == "" {
			return a.Address
		}
		return a.String()
	}
	list := func(what string, in []string) []string {
		var out []string
		for _, s := range in {
			out = append(out, one(what, s))
		}
		return out
	}
	letter.From, letter.ReplyTo = one("From", m.From), one("Reply-To", m.ReplyTo)
	letter.To, letter.Cc, letter.Bcc = list("To", m.To), list("Cc", m.Cc), list("Bcc", m.Bcc)
	if err != nil {
		return nil, err
	}
	for _, a := range m.Attachments {
		letter.Attachments = append(letter.Attachments, jsonFile{Filename: a.Name, Content: base64.StdEncoding.EncodeToString(a.Data), ContentType: a.ContentType})
	}
	raw, err := json.Marshal(letter)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.URL, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if p.Token != "" {
		req.Header.Set("Authorization", "Bearer "+p.Token)
	}
	return req, nil
}

func loopback(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}
