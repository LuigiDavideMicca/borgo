# A contact form

A form anyone may fill in, which sends its owner a letter: the page and its action, a Go route that decides what is a message and what is not, and a [job](jobs.md) that sends the letter by mail, retried until the mail server takes it. It works with JavaScript off, keeps the message no longer than it takes to send it, and gives a bot nothing to aim at but a limit. The example app has all of it running, [`pages/contact.tsx`](../examples/tasks/pages/contact.tsx) and [`api/contact.go`](../examples/tasks/api/contact.go) beside [`api/contact_mail.go`](../examples/tasks/api/contact_mail.go), and the e2e drives it with JavaScript on and off.

The pieces that are borgo's: the [form action](pages-and-routing.md#form-actions), `borgo.Bind` and `borgo.Invalid`, `borgo.Limit`, and package `jobs`. The parts that are yours: a database for the queue - Postgres, or SQLite ([the queue on SQLite](jobs.md#on-sqlite)) - and a mail server that will relay for your own address.

**The page.** A [server page](pages-and-routing.md#server-pages) that sends no code: the browser posts the form itself. It has a hidden id the loader makes, so that the same form sent twice is one letter, and a field people never see:

```tsx
import { ApiError, CsrfField, redirect, type ActionContext, type LoaderContext } from "borgo-framework";

type Values = { name: string; email: string; message: string };
type Sent = { fields?: Record<string, string>; error?: string; values?: Values };

export const hydrate = false;

export async function loader({ request }: LoaderContext) {
  return { submission: crypto.randomUUID(), sent: new URL(request.url).searchParams.get("sent") === "1" };
}

export async function action({ request, api }: ActionContext): Promise<Sent | Response> {
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? "");
  const values = { name: field("name"), email: field("email"), message: field("message") };
  try {
    await api("POST /api/contact", { body: { ...values, website: field("website"), submission: field("submission") } });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 422) return { fields: error.fields(), values };
    if (error.status === 413) return { error: "The message is too long to send.", values };
    if (error.status === 429) return { error: "Too many messages from your address: try again in an hour.", values };
    return { error: "The message was not sent: try again in a moment.", values };
  }
  return redirect("/contact?sent=1");
}

export default function Contact({ submission, sent, actionData }: { submission: string; sent: boolean; actionData?: Sent }) {
  if (sent) return <p>Thank you: your message is on its way.</p>;
  const fields = actionData?.fields ?? {};
  return (
    <form method="post">
      <CsrfField />
      <input type="hidden" name="submission" value={submission} />
      <input name="name" aria-label="Name" aria-invalid={!!fields.name} defaultValue={actionData?.values?.name} autoComplete="name" required />
      {fields.name && <p className="error" role="alert">{fields.name}</p>}
      <input name="email" type="email" aria-label="Email" aria-invalid={!!fields.email} defaultValue={actionData?.values?.email} autoComplete="email" required />
      {fields.email && <p className="error" role="alert">{fields.email}</p>}
      <textarea name="message" aria-label="Message" aria-invalid={!!fields.message} defaultValue={actionData?.values?.message} required />
      {fields.message && <p className="error" role="alert">{fields.message}</p>}
      <div className="contact-trap" aria-hidden="true">
        <label>
          Leave this empty <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <button>Send</button>
      {(actionData?.error ?? fields.submission) && <p className="error" role="alert">{actionData?.error ?? fields.submission}</p>}
    </form>
  );
}
```

```scss
// off the page for people; there for a bot that reads the markup
.contact-trap {
  position: absolute;
  left: -10000px;
  width: 1px;
  height: 1px;
  overflow: hidden;
}
```

With JavaScript on the form is sent in place and the redirect is a client navigation; with it off the browser posts, the action runs the same, and the redirect is a page load. The redirect is what makes a reload of the thank-you page harmless; the id is what makes a second click, or a retry after a dropped connection, harmless. The trap goes along to the api as it came: the page does not decide what a bot is, because a bot can post to `/api/contact` without the page. The api looks at it after the other fields, so a bot gets the answer a person with the same fields gets - a `422` for a wrong one - and cannot find the trap by comparing answers.

**The route.** Everything a message has to be is checked here, where a client that skips the page meets it too:

```go
type ContactMessage struct {
	Name       string `json:"name"`
	Email      string `json:"email"`
	Message    string `json:"message"`
	Website    string `json:"website"`    // the trap
	Submission string `json:"submission"` // the form's id
}

var submissionShape = regexp.MustCompile(`^[A-Za-z0-9-]{16,64}$`)

func hasControl(s, allowed string) bool {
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
	if a, err := mail.ParseAddress(email); err != nil || a.Name != "" || a.Address != email || len(email) > 254 || !ascii(email) || strings.Contains(email, "=?") {
		bad["email"] = "an address we can answer, like name@example.com"
	}
	message := strings.TrimSpace(m.Message)
	if message == "" || browserLength(m.Message) > 5000 || hasControl(message, "\r\n\t") {
		bad["message"] = "a message, up to 5000 characters"
	}
	if !submissionShape.MatchString(m.Submission) {
		bad["submission"] = "the form is out of date: reload the page and send it again"
	}
	return bad.OrNil()
}

// what the job is given: what the visitor wrote, and nothing else about them
type contactLetter struct {
	Name    string `json:"name"`
	Email   string `json:"email"`
	Message string `json:"message"`
}

var (
	contactDB    *sql.DB
	contactQueue *jobs.Queue
	// five messages an hour from one address
	contactLimit = borgo.Limit(5, time.Hour, nil)
)

func sendContact(w http.ResponseWriter, r *http.Request) {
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
	// is, so the answer does not point at the trap
	if m.Website != "" {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	payload, err := json.Marshal(contactLetter{strings.TrimSpace(m.Name), strings.TrimSpace(m.Email), strings.TrimSpace(m.Message)})
	if err == nil {
		// false for an id already enqueued: the same letter, answered the same
		_, err = contactQueue.Enqueue(r.Context(), contactDB, "contact-mail", "contact-"+m.Submission, string(payload))
	}
	if err != nil {
		borgo.Log(r).Error("contact: enqueue", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "the message was not sent: try again in a moment"})
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func init() {
	borgo.Handle("POST /api/contact", contactLimit(sendContact))
}
```

**The letter.** Built by hand, because every header of it is a place a visitor's text could become a header of its own. The rules: the envelope - who it is from, who it goes to - is the site's alone, so the form cannot be used to send mail to anybody else; the visitor's address is in `Reply-To`, so answering is one click; no header value carries a control character, a Unicode line separator (U+2028, U+2029, which some mail libraries read as a line break once decoded) or an encoded word (`=?…?=`, which a mail client decodes into whatever it spells, a line break included), checked again here whatever the route let through; and what is not ASCII is encoded, which also keeps a long name inside the 998 characters a line may have.

```go
// smtpMailer sends through one mail server over STARTTLS. From and To are
// the site's own addresses, from the environment, never from the form.
type smtpMailer struct {
	Host, Username, Password string
	Port                     int
	From, To                 string
}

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

// between two encoded words a line break and a space, which a reader takes away again
func fold(v string) string { return strings.ReplaceAll(v, "?= =?", "?=\r\n =?") }

func contactMail(from, to, key string, l contactLetter, now time.Time) ([]byte, error) {
	if err := headerSafe(from, to, key, l.Name, l.Email); err != nil {
		return nil, err
	}
	domain := from[strings.LastIndexByte(from, '@')+1:]
	var b bytes.Buffer
	for _, h := range [][2]string{
		{"From", from},
		{"To", to},
		{"Reply-To", fold((&mail.Address{Name: l.Name, Address: l.Email}).String())},
		{"Subject", fold(mime.QEncoding.Encode("utf-8", "Contact form: "+l.Name))},
		{"Date", now.Format(time.RFC1123Z)},
		// the job's key: a letter sent twice is one letter to a client that reads this
		{"Message-ID", "<" + key + "@" + domain + ">"},
		{"MIME-Version", "1.0"},
		{"Content-Type", "text/plain; charset=utf-8"},
		{"Content-Transfer-Encoding", "quoted-printable"},
	} {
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

func (m smtpMailer) deliver(ctx context.Context, msg []byte) error {
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(m.Host, strconv.Itoa(m.Port)))
	if err != nil {
		return err
	}
	defer conn.Close()
	// net/smtp takes no context: the end of the run closes the connection
	defer context.AfterFunc(ctx, func() { conn.Close() })()
	c, err := smtp.NewClient(conn, m.Host)
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.Hello(m.From[strings.LastIndexByte(m.From, '@')+1:]); err != nil {
		return smtpError(err)
	}
	if ok, _ := c.Extension("STARTTLS"); !ok {
		// fails closed: a server that does not offer it, or a network that took the offer out
		return errors.New("the mail server offers no STARTTLS: nothing was sent in the clear")
	}
	if err := c.StartTLS(&tls.Config{ServerName: m.Host, MinVersion: tls.VersionTLS12}); err != nil {
		return err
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

// a 5xx is the server's last word - no such mailbox, a login refused - and
// would be heard again; a 4xx and a dropped connection say try later
func smtpError(err error) error {
	var reply *textproto.Error
	if errors.As(err, &reply) && reply.Code >= 500 {
		return jobs.Permanent(err)
	}
	return err
}
```

**The queue.** Started in `main` with the rest of the app, on the Postgres whose table [jobs](jobs.md#the-table) describes:

```go
func startContact(ctx context.Context, conn *sql.DB, mailer smtpMailer) error {
	contactDB, contactQueue = conn, jobs.New(conn)
	// a dead letter keeps the message for an admin to retry: a week, not thirty days
	contactQueue.KeepDead = 7 * 24 * time.Hour
	contactQueue.Register(jobs.Kind{
		Name:       "contact-mail",
		Attempts:   10,          // a mail server down for two to four hours is waited out
		Backoff:    time.Minute, // then 2, 4, 8 ... minutes
		MaxBackoff: time.Hour,
		Timeout:    30 * time.Second,
		Run:        mailer.run,
	})
	return contactQueue.Start(ctx)
}
```

The mail server and the two addresses come from the environment, declared in `env.ts` so that a missing one refuses the boot by name; the password is never in the code or the repository:

```ts no-check
// env.ts, server:
DATABASE_URL: { type: "url" },
SMTP_HOST: {},
SMTP_PORT: { type: "port", default: 587 },
SMTP_USERNAME: {},
SMTP_PASSWORD: {},
CONTACT_FROM: {}, // an address of your own domain, which the mail server may send for
CONTACT_TO: {},   // where the letters go
```

```go no-check
e := env.Must()
mailer := smtpMailer{Host: e.SMTP_HOST, Port: e.SMTP_PORT, Username: e.SMTP_USERNAME, Password: e.SMTP_PASSWORD, From: e.CONTACT_FROM, To: e.CONTACT_TO}
if err := startContact(context.Background(), conn, mailer); err != nil {
	log.Fatal(err)
}
borgo.Serve()
```

**Sending through a provider's HTTP API instead.** Most transactional mail services take a letter as a `POST` with a token in a header, and that is the whole of `deliver`: a `http.NewRequestWithContext(ctx, ...)` with the token from the environment, the same three addresses, and the provider's own encoding of them instead of the headers above. Two things carry over. HTTP says final and temporary the other way round from SMTP: a `4xx` is a request that will be refused again, `jobs.Permanent`, except `408` and `429`, which are try later, as a `5xx` is. And if the provider takes an idempotency key, give it the job's key: a run that died after the provider took the letter is then not a second letter.

What to know about it:

- **Port 587 with STARTTLS, which is required.** Without it the letter is refused before anything is sent, so a password never crosses the network in the clear and neither does the message; a certificate that does not verify for `SMTP_HOST` is refused the same way. The example app lets a mail server on loopback off this rule, for its tests. Port 465, TLS from the first byte, is `tls.Dial` in place of the dialer and no `StartTLS`.
- **Not an open relay.** The recipient is `CONTACT_TO` and the sender `CONTACT_FROM`, whatever the form says; the visitor's address appears in `Reply-To` and in the body, and the route has refused it if it was not one address alone. Sending *as* the visitor - their address in `From` - is what an open relay looks like, and the receiving server's DMARC check would put it in spam besides.
- **A line break is never a header.** The route refuses a control character or an encoded word in the name and the address, and `contactMail` refuses both again in every header value it writes, so a hole in one is not a hole. Nothing in a message ends the letter early either: a line that is a lone dot is sent doubled by `net/smtp`, as SMTP requires, and read back as one.
- **Once per form, at least once per letter.** The key, `contact-<the form's id>`, makes a resent form the same job: [`Enqueue`](jobs.md#enqueue-with-the-change-that-causes-it) writes nothing the second time. A run that dies after the mail server took the letter and before the job was marked done sends it again on the retry; the `Message-ID` is the job's key, which is what a mail client that drops duplicates reads.
- **What gets through the trap.** The hidden field stops the bots that fill every field they find. The limit, five an hour per address (an IPv6 address counted by its /64), is what is left for the rest, and it counts the bots the trap caught too. A determined sender with many addresses gets five letters an hour from each: for that, a challenge - a proof-of-work or a provider's captcha checked in `sendContact` - goes before `Enqueue`. The limit is per instance: [more than one](more-than-one-instance.md#limits-counted-in-memory). `borgo.Limit` costs the route its generated types, which this route does not miss: its one caller is the action.
- **A browser's autofill.** Some fill a field named `website` for a visitor who saved one, and the visitor is then thanked and nothing is sent. `autoComplete="off"` keeps most of them off it; a name no form uses for anything real keeps the rest.

**What is kept, and for how long.** The message is in the `borgo_jobs` row until it is sent; then the queue empties the payload and keeps the key for a week, so that the same form sent again in that time is still one letter. A letter the mail server never takes is dead after its ten attempts, two to four hours after the first, and is kept with its message for an admin to read the error and retry, a week here; seal the payload ([what a job carries](jobs.md#what-a-job-carries)) to keep it out of a backup in readable form. Nothing else is stored: no table of messages, and the limit's count of addresses is kept in the process's memory, never written down, and let go of once the hour it counts is over, or sooner if the process restarts. What the access log keeps, with `BORGO_ACCESS_LOG=1`, is a line for the post to `/contact`, or to `/api/contact` from a client that skips the page, with the client's address, and no field of the form. The letter itself then lives in a mailbox, for as long as you keep it: that is the retention to state on the privacy page, beside the form. The example app says under its form what happens to a message, which is the least a visitor is owed.
