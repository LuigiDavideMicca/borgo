package mail

import (
	"context"
	"errors"
)

// Renderer is the hook for letters written as components: it turns the name
// of a template and its props into the bodies of a message. Nothing in borgo
// implements it yet - in this release a body is a string the app makes, with
// html/template or by hand. It is here so that the code which sends a letter
// can already be written against it: the render engine's implementation,
// which draws a React component to HTML and to text, will be one of these.
type Renderer interface {
	RenderMail(ctx context.Context, template string, props any) (Rendered, error)
}

// Rendered is what a Renderer makes of a template: a subject when the
// template sets one, and the letter in text, in HTML, or both.
type Rendered struct {
	Subject string
	Text    string
	HTML    string
}

// SendTemplate renders template with props and sends m with what came of
// it: the bodies always, the subject when m has none of its own.
func SendTemplate(ctx context.Context, mailer Mailer, r Renderer, template string, props any, m Message) error {
	if mailer == nil || r == nil {
		return errors.New("mail: SendTemplate needs a Mailer and a Renderer")
	}
	out, err := r.RenderMail(ctx, template, props)
	if err != nil {
		return err
	}
	m.Text, m.HTML = out.Text, out.HTML
	if m.Subject == "" {
		m.Subject = out.Subject
	}
	return mailer.Send(ctx, m)
}
