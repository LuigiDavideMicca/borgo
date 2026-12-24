# Recipes

What this covers: what borgo deliberately does not ship, each built from what it does ship — a background job, a password reset by mail, a contact form, a route another origin may call, file storage that is not the local disk, being found by search engines, a staging copy of the app, counting visits, moving addresses, a site in several languages, fonts from Google Fonts, images from `next/image`, social cards, and widgets in Vue, Solid and Svelte. Each recipe says which parts are borgo's and which are yours.

## A background job

Since 1.4 work on a schedule is [`borgo.Cron`](cron.md): a spec, a name and a function, stopped with the server, run once across instances with a store. What follows is the shape underneath it, for a loop that is not a schedule - a watcher, a poller with a backoff of its own. A job is a goroutine started from `main`, and the one thing it needs from the framework is to know when the process is stopping. `borgo.Serve` owns the signals and tells nobody; `borgo.ServeContext` takes a context of yours, so the job and the server can share one.

```go
// every runs job at once and then every interval, until ctx ends. One run at
// a time: a run that outlasts the interval delays the next one, it does not
// overlap it.
func every(ctx context.Context, interval time.Duration, name string, job func(context.Context) error) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		runJob(ctx, name, job)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func runJob(ctx context.Context, name string, job func(context.Context) error) {
	// borgo recovers a handler that panics; a goroutine of yours is yours,
	// and a panic in it ends the process
	defer func() {
		if v := recover(); v != nil {
			log.Printf("%s: panicked: %v", name, v)
		}
	}()
	if err := job(ctx); err != nil && ctx.Err() == nil {
		log.Printf("%s: %v", name, err)
	}
}
```

`main` starts it, serves, and waits for the run in progress before it exits. It is not compiled here because it needs `os/signal`:

```go no-check
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// once the first signal has arrived, a second one ends the process:
	// what borgo.Serve does for a shutdown that takes too long
	go func() { <-ctx.Done(); stop() }()

	var jobs sync.WaitGroup
	jobs.Add(1)
	go func() {
		defer jobs.Done()
		every(ctx, time.Hour, "prune uploads", pruneUploads)
	}()

	// returns when ctx ends, after draining as Serve does
	if err := borgo.ServeContext(ctx); err != nil {
		log.Fatal(err)
	}
	stop()      // ServeContext also returns when its launcher died: end the jobs then too
	jobs.Wait() // the run in progress saw ctx end, and finishes or gives up
}
```

- **The job has to honour its context.** `jobs.Wait()` waits for as long as a run takes to notice that `ctx` ended; pass `ctx` to every query and outgoing call the job makes. The supervisor's stop grace covers the server's shutdown and the job's last run together.
- **It runs in every instance.** With [more than one](more-than-one-instance.md), each has its own ticker and the job runs once per instance per interval. Make the job safe to run twice, or let the database decide who runs it — a row claimed in a transaction, an advisory lock.
- **Under `borgo dev` it restarts with the binary**, on every Go change, and runs at once each time.
- **It is not a queue.** Nothing is kept between runs. Work that must survive a restart, be retried, or run once across instances belongs in [package `jobs`](jobs.md), a queue in Postgres or SQLite.

## Password reset by mail

Since 2.0 this is [package `account`](account.md), with the letters sent by [package `mail`](mail.md): use those. What follows is the same reset built by hand from the core alone - the hashing, the form validation and the limiter - for an app that wants no package for it, or wants to see what one does. The parts that are yours: a table of reset requests, and a way to send a message.

Three rules make a reset safe, and the code below keeps each:

- **The token is stored hashed.** A copy of the table must not open any account, so the table holds the SHA-256 of the token and the mail holds the token.
- **A token works once**, and stops working after half an hour.
- **Asking for a reset says nothing about who has an account.** The answer is the same for a username nobody has.

```go
// ResetStore is a table of yours, one row per request: the digest of a
// token, whose it is, and when it stops working.
type ResetStore interface {
	// Issue mints a token, stores its SHA-256, and returns the token.
	// "" and no error for a username nobody has.
	Issue(ctx context.Context, username string, expires time.Time) (token string, err error)
	// Redeem deletes the row a token names and reports whose it was: false
	// for a token it does not hold, or one past its time.
	Redeem(ctx context.Context, token string, now time.Time) (username string, ok bool, err error)
	SetPassword(ctx context.Context, username, hash string) error
}

var resets ResetStore

// sendResetMail is a PLACEHOLDER. borgo sends no mail: call your provider here.
func sendResetMail(ctx context.Context, username, link string) error { return nil }

type ResetRequest struct {
	Username string `json:"username"`
}

func requestReset(w http.ResponseWriter, r *http.Request) {
	body, err := borgo.Bind[ResetRequest](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	token, err := resets.Issue(r.Context(), body.Username, time.Now().Add(30*time.Minute))
	if err != nil {
		borgo.Log(r).Error("reset: issue", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again in a moment"})
		return
	}
	if token != "" {
		// your own address, never the request's Host header
		link := "https://app.example.com/reset?token=" + token
		if err := sendResetMail(r.Context(), body.Username, link); err != nil {
			borgo.Log(r).Error("reset: mail", "err", err)
		}
	}
	// the same answer whether or not the username exists
	w.WriteHeader(http.StatusAccepted)
}

type ResetForm struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

func (f ResetForm) Validate() error {
	bad := borgo.Invalid{}
	if f.Token == "" {
		bad["token"] = "the link is incomplete"
	}
	if len(f.Password) < 12 {
		bad["password"] = "at least 12 characters"
	}
	return bad.OrNil()
}

func completeReset(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindValid[ResetForm](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	// hashed before the token is spent, in one of the slots sign-in uses: a
	// request shed with 503 has not used up its link
	var hash string
	var hashErr error
	if !borgo.WithHashSlot(w, r, func() { hash, hashErr = borgo.DefaultHasher().Hash(form.Password) }) {
		return
	}
	if hashErr != nil {
		borgo.Log(r).Error("reset: hash", "err", hashErr)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again in a moment"})
		return
	}
	username, ok, err := resets.Redeem(r.Context(), form.Token, time.Now())
	if err == nil && ok {
		err = resets.SetPassword(r.Context(), username, hash)
	}
	switch {
	case err != nil:
		borgo.Log(r).Error("reset: complete", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again in a moment"})
	case !ok:
		// 422 {error, fields}, the shape the form already reads
		borgo.BindError(w, borgo.Invalid{"token": "this link has expired or was already used"})
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func init() {
	// three requests an hour from one client: each one is a mail somebody receives
	borgo.Handle("POST /api/password-reset", borgo.Limit(3, time.Hour, nil)(requestReset))
	borgo.Handle("POST /api/password-reset/complete", borgo.Limit(10, time.Hour, nil)(completeReset))
}
```

The store's two operations are where the first two rules live. They are yours and are not compiled here; the shape is:

```go no-check
// crypto/rand, crypto/sha256, encoding/base64, encoding/hex
func newToken() (token, digest string, err error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	token = base64.RawURLEncoding.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	return token, hex.EncodeToString(sum[:]), nil
}

// Redeem is one statement, so two requests with one token cannot both win:
//
//	delete from password_resets where digest = $1 and expires > $2 returning username
```

- **`Redeem` and `SetPassword` belong in one transaction** where the store has them: as written, a password that fails to save has still spent the link.
- **A token is 32 random bytes, so SHA-256 is enough.** A password needs a slow hash because it can be guessed; a random token cannot, and a plain digest lets the row be found by it.
- **A reset should end the sessions that came before it.** Record the moment in the cutoff your [`CheckSession`](auth-and-sessions.md#revoking-sessions) reads, as "log out everywhere" does: whoever knew the old password is otherwise still signed in.
- **The mail is sent on the request here**, which makes a request for a real account slower than one for nobody, and that difference can be measured. Hand the send to a [job](jobs.md) once the reset matters to somebody: enqueued with the request's row, it is retried when the mail provider is down, and the answer takes the same time either way.
- **Both routes are wrapped in `borgo.Limit`**, so borgogen leaves their types `unknown` and warns: [why](security.md#rate-limiting-a-route-borgolimit). The limit counts per instance.
- **The page that opens the link** reads `token` from its URL in a loader and posts it back with the new password; `error.fields()` on the `ApiError` holds what `Validate` or the expired link said.

## A contact form

A form anyone may fill in, which sends its owner a letter: the page and its action, a Go route that decides what is a message and what is not, and a [job](jobs.md) that sends the letter by mail, retried until the mail server takes it. It works with JavaScript off, keeps the message no longer than it takes to send it, and gives a bot nothing to aim at but a limit. The example app has all of it running, [`pages/contact.tsx`](../examples/tasks/pages/contact.tsx) and [`api/contact.go`](../examples/tasks/api/contact.go) beside [`api/contact_mail.go`](../examples/tasks/api/contact_mail.go), and the e2e drives it with JavaScript on and off.

The pieces that are borgo's: the [form action](pages-and-routing.md#form-actions), `borgo.Bind` and `borgo.Invalid`, `borgo.Limit`, and package `jobs`. The parts that are yours: a database for the queue - Postgres, or SQLite ([the queue on SQLite](jobs.md#on-sqlite)) - and a mail server that will relay for your own address.

**The page.** A form with a hidden id the loader makes, so that the same form sent twice is one letter, and a field people never see:

```tsx
import { ApiError, CsrfField, redirect, type ActionContext, type LoaderContext } from "borgo-framework";

type Values = { name: string; email: string; message: string };
type Sent = { fields?: Record<string, string>; error?: string; values?: Values };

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
      <input name="name" defaultValue={actionData?.values?.name} autoComplete="name" required />
      {fields.name && <p className="error">{fields.name}</p>}
      <input name="email" type="email" defaultValue={actionData?.values?.email} autoComplete="email" required />
      {fields.email && <p className="error">{fields.email}</p>}
      <textarea name="message" defaultValue={actionData?.values?.message} required />
      {fields.message && <p className="error">{fields.message}</p>}
      <div className="contact-trap" aria-hidden="true">
        <label>
          Leave this empty <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <button>Send</button>
      {(actionData?.error ?? fields.submission) && <p className="error">{actionData?.error ?? fields.submission}</p>}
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

## A route another origin may call

borgo sends no `Access-Control-*` header and answers no preflight. That is the stance, not an omission: a page from another origin cannot read a response from your api, and cannot send it a request a plain form could not send. The [CSRF check](security.md#csrf-protection) leans on exactly that — a cross-origin script cannot set the `X-CSRF-Token` header without an approval borgo does not give.

Some routes are meant for other origins: public data a partner's page fetches. Approve those routes and no others, by wrapping their handlers:

```go
// allowOrigin lets pages of one other origin read a route's answer
func allowOrigin(origin string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// the answer differs by who asks: a cache must not hand one to the other
		w.Header().Add("Vary", "Origin")
		if r.Header.Get("Origin") == origin {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			if r.Method == http.MethodOptions {
				// the preflight: what the real request may be
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
				w.Header().Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next(w, r)
	}
}

func listPrices(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, map[string]int{"basic": 9})
}

func init() {
	partner := func(h http.HandlerFunc) http.HandlerFunc { return allowOrigin("https://partner.example", h) }
	borgo.Handle("GET /api/public/prices", partner(listPrices))
	// a preflight is its own request, with its own method: without a route
	// for it the mux answers 405 and the browser stops there
	borgo.Handle("OPTIONS /api/public/prices", partner(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
}
```

- **Name origins; do not echo them.** Writing back whatever `Origin` arrived approves every site on the internet. `*` is the honest way to say "anyone" for data that is public.
- **Do not add `Access-Control-Allow-Credentials`.** The session cookie is `SameSite=Lax`, so a browser does not attach it to a cross-site `fetch` whatever the header says. From a sibling subdomain it would be attached, and that is the caller the CSRF check exists for: its unsafe requests carry your cookies and cannot produce the token, and they are answered `403` before your handler. A session does not cross origins in borgo. An api for other origins authenticates with a token of its own in a header, and then `Authorization` joins `Access-Control-Allow-Headers`.
- **A `POST` with a JSON body is always preflighted**, because `borgo.Bind` accepts no other content type and `application/json` is not one a form can send. Every route that takes one needs its `OPTIONS` twin.
- **The wrapper costs the route its generated types**, as any wrapper but `borgo.Authed` does. A route for other origins is not called through your own typed client, so that is seldom a loss.
- **This is about `fetch`.** A WebSocket is checked by its `Origin` against the server's own, with no list to add to: [realtime surface](security.md#realtime-surface).

## File storage beyond local disk

From 1.4, `borgo.Uploads` stores through a [`storage.Store`](storage.md) when its `Store` is set - a bucket of an S3-compatible service, with `storage.FromEnv()` - keeping the sniffing, the keys and the headers. Without one, it reads and writes files in `Dir`, and what can be changed is where `Dir` is:

```go
// every instance mounts the same share at this path
var shared = borgo.Uploads{
	Dir:   "/data/uploads",
	Types: []string{"image/png", "image/jpeg", "application/pdf"},
}
```

A network file system or a volume attached to every instance, mounted at the same path, is the whole change: `Save`, `SaveReader`, `Serve`, `ServePreview` and `Remove` work as on one disk. The files are created `0600` in a directory created `0700`, so every instance has to run as the same user.

For an object store `Uploads` does not drive - one with no S3 protocol - the app owns what `Uploads` decided for it. Here is the list, so that nothing on it is dropped by accident:

- **What the bytes are.** `Save` sniffs the content (`http.DetectContentType`) and refuses what `Types` does not list. The client's `Content-Type` is a claim.
- **The name they live under.** A random key, never the client's file name.
- **The headers a download goes out with.** The sniffed type with `X-Content-Type-Options: nosniff`; `Content-Disposition: attachment` for everything but PNG, JPEG, GIF and WebP; `Content-Security-Policy: default-src 'none'; sandbox`; `Cache-Control: private, no-cache`. An object served straight from a bucket carries whatever was set on the object, so these go on at upload time, or the app streams the object through a handler that sets them.
- **Who may download.** Already yours with `Uploads`, and still yours: a link to a bucket is not an authorization.

One arrangement keeps the first two: let `Save` take the upload as it does now — the file it writes is `Dir/<Key>` — then copy that file to the store under the same key and `Remove` the local one. The sniffed type and the size are in the `Stored` it returned. Serving is then entirely the app's, with the headers above.

## Being found: canonical addresses, robots, a sitemap, a feed

Four things a public site owes search engines and readers. The canonical address is a page's own `head`; the other three are files at the app root, on [their own page](sitemaps-and-feeds.md).

**The canonical address** of a page, and the same page in other languages, are [`links` in its `head`](pages-and-routing.md#the-page-head): written on the server, kept in step by client navigation.

```tsx
import type { Head } from "borgo-framework";

export const head = (props: { post: { slug: string; title: string } }): Head => ({
  title: props.post.title,
  lang: "en",
  links: [
    { rel: "canonical", href: `https://example.com/blog/${props.post.slug}` },
    { rel: "alternate", hreflang: "it", href: `https://example.com/it/blog/${props.post.slug}` },
  ],
});
```

Write the canonical address in full, with the scheme and the host people should arrive at: a path would be resolved against whichever host the page was reached by, which is the thing a canonical address exists to settle.

**`robots.txt`** is `robots.ts`, and it names the sitemap by itself:

```ts
// robots.ts
import { defineRobots } from "borgo-framework";

export const robots = defineRobots({ rules: { userAgent: "*", allow: "/", disallow: ["/account", "/api/"] } });
```

A `robots.txt` in `public/` still works, and is what a site without `robots.ts` serves; the build refuses the two together.

**A sitemap** is `sitemap.ts`: the pages without params are in it already, and `entries()` adds what is in the database, through the api, as a loader would. With `revalidate`, the go front keeps it, and the `RevalidateTag` that a new post fires drops it with the pages that list posts:

```ts
// sitemap.ts
import { defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({
  origin: "https://example.com",
  exclude: ["/login", "/register", "/account"],
  entries: async ({ api }) => {
    const { tasks } = await api("GET /api/tasks");
    return (tasks ?? []).map((task) => ({ path: `/tasks/${task.ID}` }));
  },
  revalidate: 3600,
  tags: ["tasks"],
});
```

With `indexNow: { key }` in it, `borgo indexnow` run after a deploy tells the engines that take part in [IndexNow](sitemaps-and-feeds.md#indexnow) which addresses changed.

On a site in several languages, every page of `pages/[lang]/` is listed once per language with its `hreflang` alternates, and an entry says which languages a post exists in - [in several languages](sitemaps-and-feeds.md#in-several-languages).

**A feed** is `feeds.ts`, RSS or Atom, linked from the head of every page: [feeds](sitemaps-and-feeds.md#feeds).

**`llms.txt`**, the index a language model reads, is `llms.ts`: a title, a summary and sections of links, from the api like the sitemap's entries - [llms.txt](sitemaps-and-feeds.md#llmstxt).

**From Next.js.** `app/sitemap.ts` returns `MetadataRoute.Sitemap`; its entries become `entries()` with `url` written as `path` - the origin is said once - and `alternates.languages` replaced by `languages`, since the addresses of each language are borgo's to compute from `i18n.ts`. A list of the static pages written by hand is not needed: they are listed already, and an entry for one replaces it with its `priority`. `app/robots.ts` moves as it is: the same `rules`, `sitemap` and `host`, and the same output. A route handler that writes RSS by hand - `app/[locale]/blog/rss.xml/route.ts` - becomes a declaration of `feeds.ts` with `path: "/[lang]/blog/rss.xml"`, its escaping and its CDATA borgo's; `export const dynamic = "force-static"` is `revalidate: "manual"`, computed once per build. A link the layout wrote to the feed is no longer needed. Next.js has no file for `llms.txt`: a route handler that writes it by hand, `app/llms.txt/route.ts`, becomes `llms.ts`, its sections what the handler listed and its markdown borgo's to escape.

## A staging copy of the app

A second instance of the same app, where a change is looked at before it reaches the real one: its own address, its own database, its own secrets, a password in front, and nothing a search engine lists. borgo's part is one setting, `BORGO_NOINDEX=1`; the rest is the deployment.

**The same image, run twice.** Each copy is a container of its own with its own volume or database, its own environment, and a port of its own on loopback for the proxy:

```yaml
services:
  app:
    image: ghcr.io/you/app:${APP_TAG:-latest}
    env_file: .env.production
    environment:
      DB_PATH: /data/app.db
    volumes:
      - data:/data
    ports:
      - "127.0.0.1:3000:3000"
    restart: unless-stopped

  staging:
    image: ghcr.io/you/app:${STAGING_TAG:-latest}
    env_file: .env.staging
    environment:
      DB_PATH: /data/app.db
      BORGO_NOINDEX: "1"
      # the same build: redirects.ts's hosts would send this copy's visitors
      # to the live names. Or leave canonical's to out and set BORGO_ORIGIN
      BORGO_HOSTS: "off"
    volumes:
      - staging-data:/data
    ports:
      - "127.0.0.1:3001:3000"
    restart: unless-stopped

volumes:
  data:
  staging-data:
```

What has to differ between the two environment files, and why:

- **The names it moves.** `redirects.ts`'s [hosts](pages-and-routing.md#hosts) are the build's, so the staging copy would send a visitor under a live name - or, with a `canonical` name, every visitor - to the live site. `BORGO_HOSTS=off` answers none of them on this copy. A `canonical` written without a `to` is `BORGO_ORIGIN` instead, which each copy sets to its own address, and then the staging copy keeps its moves, to its own name.
- **`SESSION_SECRET`.** With the same key a session cookie of one copy is a session on the other, and staging is where people try things.
- **The database.** Its own file, its own Postgres database (`DATABASE_URL`), never a second name for production's: a migration under test runs against it. Copy data across on purpose when you need it, with whatever in it that names real people taken out.
- **What reaches people.** Letters from staging go to you, not to the addresses in its data: a `CONTACT_TO` of your own, and a mail server that keeps what it is sent instead of delivering it - [Mailpit](https://mailpit.axllent.org) beside the container is one - or a provider's sandbox key. The same for push keys and webhooks.
- **`BORGO_PUBLIC_*` values are not in this list.** They are frozen into the client bundle at build ([environment](environment.md#where-the-values-come-from-honestly)), so one image carries one set: a copy that needs other client values needs its own build.

**Search engines.** `BORGO_NOINDEX=1` puts `X-Robots-Tag: noindex, nofollow` on every answer of the public port - pages, files of `public/`, the api, a redirect, a `404` - replacing one the app wrote, and answers `/robots.txt` with `Disallow: /` whatever `public/` holds, whose own file names the production sitemap. The two do different work. The header is what keeps a page out of an index, and an engine reads it only on a page it fetched; `Disallow` keeps the crawlers that read robots.txt - most search engines and the crawlers of AI companies - from fetching anything. An address on the copy that some other site links to can still be listed without its content, which is why the header is on everything and not only on pages. It is independent of `BORGO_SECURITY_HEADERS`, and `borgo export` does not apply it: a static copy is served by another server, which sets the header itself.

**A password in front.** `noindex` is a request, honoured by those who honour it; what keeps the copy to the people meant to see it is the proxy asking for a password before anything reaches the app:

```caddy
staging.example.com {
	basic_auth {
		# a user, and the hash `caddy hash-password` prints for the password
		preview <the hash>
	}
	reverse_proxy 127.0.0.1:3001
}
```

The browser asks once and sends the credentials with every request to the host after that. A crawler gets `401` for every address, `/robots.txt` included: behind the password, `noindex` and `Disallow` are for the day the password is shared or taken away. The app sees an `Authorization` header it does not read; its own sign-in works as on production, behind it. `basic_auth` is the directive's name from Caddy 2.8; before it, `basicauth`. In nginx it is `auth_basic` and a file `htpasswd` writes. The password is the only thing keeping staging private: share it as you would any other, and change it when someone leaves.

**Deploying a branch to it.** CI builds the image as it does for production, tags it with the commit, and has the server run that tag in the `staging` service. A push to a branch named `staging`, in GitHub Actions:

```yaml
name: staging
on:
  push:
    branches: [staging]

# one deploy at a time: two pushes would race on the server's .env
concurrency:
  group: staging
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v4
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - uses: docker/build-push-action@v6
        with:
          push: true
          tags: ghcr.io/you/app:${{ github.sha }}
      - name: run it
        env:
          SSH_KEY: ${{ secrets.STAGING_SSH_KEY }}
          KNOWN_HOSTS: ${{ secrets.STAGING_KNOWN_HOSTS }}
        run: |
          mkdir -p ~/.ssh
          printf '%s\n' "$KNOWN_HOSTS" > ~/.ssh/known_hosts
          printf '%s\n' "$SSH_KEY" > ~/.ssh/staging && chmod 600 ~/.ssh/staging
          ssh -i ~/.ssh/staging deploy@staging.example.com "${{ github.sha }}"
```

On the server, the key that CI holds runs one script and nothing else - `command="/srv/app/deploy-staging.sh",restrict` before it in `~deploy/.ssh/authorized_keys` - and the script is handed the commit as `SSH_ORIGINAL_COMMAND`:

```bash
#!/bin/sh
set -eu
tag="$SSH_ORIGINAL_COMMAND"
case "$tag" in *[!0-9a-f]* | "") echo "not a commit: $tag" >&2; exit 1 ;; esac
cd /srv/app
# pulled before anything names it: a commit with no image stops here
STAGING_TAG="$tag" docker compose pull staging
# kept in .env, which compose reads, so a later `docker compose up` runs the same tag;
# rewritten whole, so a file without a final newline is not glued to the new line,
# and in place, so it keeps its owner and its mode
touch .env
{ grep -v '^STAGING_TAG=' .env || true; printf 'STAGING_TAG=%s\n' "$tag"; } > .env.next
cat .env.next > .env && rm .env.next
docker compose up -d staging
```

- **A private repository's image is private too.** An image pushed with `GITHUB_TOKEN` takes the repository's visibility, so the server pulls it after a `docker login ghcr.io` once, with a token that can read packages and nothing else.
- **`docker compose up -d staging` touches nothing else.** Production keeps running whatever its own tag says, and is deployed by its own job, from `main`.
- **The host key is a secret of the repository**, written to `known_hosts`, so the job talks to your server and no other; `ssh-keyscan` from the job itself would believe whoever answered.
- **The key for staging is not the key for production**, and with `command=` and `restrict` it cannot open a shell, forward a port or run anything but the script, whatever CI is made to send.
- **One copy per branch** - a preview of every pull request at an address of its own - is the same idea with a service per branch and a wildcard host in the proxy. It is more to keep running than one `staging`, and most sites need the one.

## Counting visits without following anyone

borgo keeps no record of who visits, and sends nothing to anybody about them. There are three ways to count visits without adding a tracker that someone else runs: the access log borgo already writes, a counter of your own beside the app, and the proxy's log cut down before it is written. None of them sets a cookie.

**From the access log.** With `BORGO_ACCESS_LOG=1` and `BORGO_LOG_FORMAT=json` every request is [one JSON line](deploy.md#request-ids-and-logs) on stderr, with the page as its route names it (`/blog/[slug]`, never the address), what kind of request it was, the status and, when a source is configured, [the country](middleware-and-authorization.md#the-visitors-country). That is enough to count page views per day and country, with a script that reads nothing else of the line:

```ts
// visits.ts: docker compose logs --no-log-prefix app | bun visits.ts
type Request = { time: string; msg: string; method: string; path: string; kind?: string; status: number; country?: string };

const counts = new Map<string, number>();
for await (const line of console) {
  if (!line.startsWith("{")) continue;
  let r: Request;
  try {
    r = JSON.parse(line);
  } catch {
    continue;
  }
  if (r.msg !== "request" || r.method !== "GET") continue;
  // a page the browser loaded, or one the client runtime put on screen
  const loaded = r.kind === "document" && (r.status === 200 || r.status === 304);
  const shown = r.kind === "view" && r.status === 204;
  if (!loaded && !shown) continue;
  const key = `${r.time.slice(0, 10)}\t${r.path}\t${r.country || "-"}`;
  counts.set(key, (counts.get(key) ?? 0) + 1);
}
for (const [key, n] of [...counts].sort()) console.log(`${key}\t${n}`);
```

It prints one line per day, page and country with its count - `2026-12-07`, `/blog/[slug]`, `IT`, `42` - tab-separated, for a spreadsheet or `sort -k4 -n`. `journalctl -u app -o cat` feeds it the same way under systemd.

What it counts, precisely, is a page coming on screen at an address. A `document` is a page the browser loaded whole: a first visit, a reload, a link opened in a new tab, a link to or from a page that ships no JavaScript, everything with JavaScript off. A `view` is the client runtime's note that it showed a page at an address other than the one on screen: a click, back and forward, `navigate()`, an action that redirects to another page, or answers with another page at its own address. Not counted:

- **A prefetch.** A link hovered, focused or touched has its page's data fetched in advance, logged as `prefetch`, and a link not followed is no view. A link that is followed is counted by its view, once, whether or not its data was fetched ahead. The same goes for a document the browser fetched on its own ahead of time (`Sec-Purpose: prefetch`): a page the browser prerendered and then showed is never asked for again, and is not counted.
- **A page's data.** `props` is what a client navigation fetches; its view is the line that counts it, and counting both would count it twice.
- **A refresh in place.** `revalidate()`, an action that comes back to its own page, a link to the page already on screen: no new address, no view. With JavaScript off the same action is a page load and is counted. The two also differ the other way round: a form sent in place to another page's address, whose action answers with data, is a view with JavaScript and an `action` without it.
- **The back-forward cache.** A page the browser restores from memory asks the server nothing, with or without JavaScript.
- **A tab opened before the upgrade to 1.3.** Its runtime sends no note, so its client navigations are not counted until it loads a page again, and its prefetches are logged as `props`.

A view and a document are both sent by the visitor's browser, which can send either or not: the count is what browsers reported, not people, and should not be people - the `client` field is in every line, and the script leaves it alone. The line is still in the log, though, which makes the log's own retention the thing to decide - `docker` keeps container logs until the container is removed unless `max-size` and `max-file` are set on its logging driver, and journald by its own limits.

**Cut down before it is written.** If the counting is done from the reverse proxy's log instead, the proxy can take out what identifies a person before anything reaches the disk.

This is the block [borgo's own site](https://borgo.luigimicca.com/privacy) and the public instance of piazza run with, in Caddy:

```caddy
example.com {
	log {
		output file /data/logs/access.log {
			roll_interval 24h
			roll_size 10MiB
			roll_keep 40
			roll_keep_for 720h
		}
		format filter {
			wrap json
			fields {
				request>remote_ip ip_mask {
					ipv4 24
					ipv6 48
				}
				request>client_ip ip_mask {
					ipv4 24
					ipv6 48
				}
				request>uri regexp "\?.*" "?REDACTED"
				request>headers>Referer regexp "\?.*" "?REDACTED"
				request>headers>Cookie delete
				request>headers>Authorization delete
				request>headers>X-Forwarded-For delete
				resp_headers>Set-Cookie delete
				request>tls delete
			}
		}
	}
	reverse_proxy 127.0.0.1:3000
}
```

What each part is for:

- **`ip_mask`** cuts an address to its network before the line is written: the last byte of an IPv4 address, and all but the first 48 bits of an IPv6 one. Visits from one household or one office still count as one place; no line names a machine.
- **The two `regexp` lines** remove what follows a `?`, in the address asked for and in the `Referer` header, which repeats the address of the page a request came from. Query strings carry search terms, tokens in links from emails, and whatever a form with `method="get"` was filled with.
- **The `delete` lines** drop the cookie, the `Authorization` header and the forwarded address in both directions. A session cookie in a log is a session somebody else can use.
- **`roll_interval 24h` with `roll_keep_for 720h`** starts a new file every day and deletes those older than thirty days. Without the daily turn the limit would not hold: Caddy deletes files it has rotated away, and a quiet site would keep a year in the one file it never filled.

Caddy writes a request it could not pass on, the app restarting for instance, to its own log and not to this one, with the address in full. The same `format filter` in the global options, under `log default`, cuts that one too.

Two things this does not do. It does not make the log anonymous: a network, a user-agent and a time are still about somebody, so the site's privacy page should say the log exists, what is in it and for how long. And it is not part of what `borgo deploy init caddy` writes: whether visits are counted is a decision of whoever runs the site, and a generated file is the wrong place to take it for them.

**A counter of your own: Umami, at the site's own `/_u/`.** For what a log cannot say - where visitors came from, which browser and screen, which pages they went on to, an event of your own such as a signup - [Umami](https://umami.is) is an open-source counter that sets no cookie and stores no IP address. This is how [borgo's own site](https://borgo.luigimicca.com/privacy) and the other sites on its machine count visits in production: one Umami on the same server as the sites, on a Postgres of its own, reached by each site at its own origin under `/_u/`, through the reverse proxy that already holds ports 80 and 443.

Umami and its database, in a compose file of their own beside the app's:

```yaml
services:
  umami:
    # a version you chose, never latest: Umami migrates its database when it
    # starts, so an upgrade is a step you take, after a backup
    image: ghcr.io/umami-software/umami:${UMAMI_VERSION}
    environment:
      DATABASE_URL: postgresql://umami:${UMAMI_DB_PASSWORD}@umami-db:5432/umami
      APP_SECRET: ${UMAMI_APP_SECRET} # openssl rand -hex 32
      # the one header the visitor's address is read from: the one the proxy
      # writes from the peer. Left to its default, Umami believes the first of
      # a list of headers, some of which any client can send
      CLIENT_IP_HEADER: x-real-ip
    # no port on the host: the proxy reaches it by name, over the network
    # it shares with the sites
    networks: [sites]
    depends_on:
      - umami-db
    restart: unless-stopped

  umami-db:
    image: postgres:17
    environment:
      POSTGRES_DB: umami
      POSTGRES_USER: umami
      POSTGRES_PASSWORD: ${UMAMI_DB_PASSWORD}
    volumes:
      - umami-db:/var/lib/postgresql/data
    networks: [sites]
    restart: unless-stopped

volumes:
  umami-db:

networks:
  sites:
    external: true
```

The two secrets live in the `.env` beside the compose file, never in it, and so does `UMAMI_VERSION`: the tag of the release you run, from [Umami's releases](https://github.com/umami-software/umami/releases), changed by hand after reading what the new one migrates. **Its own Postgres, not the app's:** visits are not the app's data. A separate database has its own credentials, so a hole in one opens nothing of the other; its own backups and retention, so a restore of the app does not bring last month's visits back or take this month's away; and Umami's upgrades migrate a schema nothing else reads. A site without a database of its own - most public sites - needs none for this either: the one Postgres belongs to Umami.

In Caddy, the counter is a snippet defined once at the top of the Caddyfile and imported by every site that is counted:

```caddy
# the visit counter at a site's own /_u/: the tracker and the endpoint it
# sends to, and nothing else of Umami - its login, its api and its
# dashboard are not reachable through any site
(umami_counter) {
	handle_path /_u/* {
		@counter path /script.js /api/send
		handle @counter {
			# a visit is a few hundred bytes: nothing larger reaches Umami
			request_body {
				max_size 16KB
			}
			reverse_proxy umami:3000 {
				# written from the peer, never from what the client sent
				header_up X-Real-IP {remote_host}
				# the script and the endpoint are the site's own: no other
				# site needs to read them, and the script is never sniffed
				# as anything but what it says it is
				header_down -Access-Control-Allow-Origin
				header_down X-Content-Type-Options nosniff
			}
		}
		handle {
			respond 404
		}
	}
}

# the dashboard, on a host of its own
stats.example.com {
	reverse_proxy umami:3000
}

example.com {
	import umami_counter
	reverse_proxy app:3000 {
		header_up X-Real-IP {remote_host}
		header_up X-Forwarded-For {remote_host}
	}
}
```

`handle_path` takes `/_u` off before the two paths are matched, so Umami sees `/script.js` and `/api/send`, its own addresses. A Caddy on the host rather than in a container names `127.0.0.1:3100` instead of `umami:3000`, with `ports: ["127.0.0.1:3100:3000"]` on the service. `/_u/` is no address of a borgo app - a file of `pages/` starting with `_` is no page - so nothing of the site is shadowed; a `[slug]` page at the root would be, at `/_u/` alone, which the proxy answers first. On a machine without the proxy nothing answers at `/_u/`, so [`borgo check`](testing.md#the-whole-site-borgo-check) is told the address is not the app's: `borgo check --ignore /_u/`.

Then the tag in `index.html`, with the website id the dashboard gives when the site is added:

```html
<!-- the visit counter: Umami, on this same server, at this site's own
     address under /_u/. No cookie, no IP address kept: see /privacy -->
<script defer src="/_u/script.js" data-website-id="<the id>" data-host-url="https://example.com/_u" data-domains="example.com" data-exclude-search="true"></script>
```

- **Why the site's own origin.** The script comes from the site and what it sends goes back to it, so the [Content-Security-Policy](security.md#content-security-policy) stays as it is: borgo [gives every script of `index.html` the nonce](security.md#your-own-scripts-in-indexhtml), and `/_u/api/send` is under `connect-src 'self'`. No third-party host is named in a page, looked up by the visitor's browser or listed on the privacy page, and a blocklist that blocks counters by their host has none to block. Served from `stats.example.com` instead, the policy needs that host in two places, `BORGO_CSP="… connect-src 'self' https://stats.example.com; script-src 'self' {nonce} https://stats.example.com"`, and every site counted names it.
- **`data-host-url`** is where the script sends, the site's own `/_u`: without it Umami sends to the origin the script came from, which here is the same, but a copy of the page saved elsewhere would not be. **`data-domains`** counts the site only at its real host: a staging copy, `localhost` and a mirror record nothing.
- **`data-exclude-search`** keeps the query string out of what is sent - search terms, a token in a link from a letter. `data-do-not-track="true"` honours the browser's setting, for a site that wants to.
- **A headless browser is a bot to Umami**, and a bot is not recorded: `/api/send` answers, and the dashboard does not move. A check with Playwright, `curl` or a monitoring probe shows nothing; check the counter from a real browser, after the deploy. The upside is that the smoke tests of a deploy pipeline are not counted as visits.
- **Client navigation is counted.** The tracker sees the address change and sends a page view, as the runtime sends the access log its `view`.
- **Events of your own** are `umami.track("signup")` or `umami.track("signup", { plan: "free" })` from a component, with `window.umami` declared for TypeScript.
- **The [`site` template](getting-started.md#templates)** ships the tag commented out in its `index.html`, pointing here.

What the privacy page says about it, in the words borgo's own site uses:

> **A count of visits.** On each page, a small script sends one request to `/_u/api/send` at this same address, where Umami, running on this same server, records it: the page, the page you came from, your browser, operating system and screen size, your language, and your country, which the server works out from your IP address. Umami sets no cookie and stores no IP address. It tells visits apart by a value derived from your address and browser; that value is never stored and cannot be turned back into either. What it keeps are counts, which only the site's owner reads. Blocking `/_u/script.js` stops the counting and nothing else.

**What is lost, next to Vercel Analytics and Speed Insights.** Umami covers the analytics half: page views, visitors, referrers, countries, browsers and devices, events. What it does not run for you is the other half, Speed Insights: the Core Web Vitals measured in your visitors' browsers - LCP, INP, CLS, with FCP and TTFB - per page, as the 75th percentile the field data is judged by. The browser half of that is Google's [`web-vitals`](https://github.com/GoogleChrome/web-vitals) library, a few kilobytes, and a layout that reports once per document load:

```tsx no-check
// pages/_layout.tsx
import { useEffect, type ReactNode } from "react";
import { onCLS, onFCP, onINP, onLCP, onTTFB, type Metric } from "web-vitals";

declare global {
  interface Window {
    umami?: { track: (name: string, data?: Record<string, string | number>) => void };
  }
}

function report(metric: Metric) {
  window.umami?.track("web-vitals", {
    metric: metric.name,
    value: Math.round(metric.name === "CLS" ? metric.value * 1000 : metric.value),
    rating: metric.rating,
    page: location.pathname,
  });
}

export default function Layout({ children }: { children: ReactNode }) {
  useEffect(() => {
    for (const on of [onCLS, onFCP, onINP, onLCP, onTTFB]) on(report);
  }, []);
  return <>{children}</>;
}
```

In Umami the event's data is there to filter and break down; the 75th percentile per page is a query of yours on its database, or an export. Without Umami the same callback can send to a route of the app: `apiFetch("/api/vitals", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(...) })` - `apiFetch` and not `navigator.sendBeacon`, which cannot carry the [CSRF header](security.md#api-routes) a browser holding a token is asked for - and a handler that checks the five names and a plausible number, wrapped in `borgo.Limit`, and logs one line, which a script like the one above aggregates. Two limits either way: the values are for full page loads, not for client navigations, as the library measures them; and they come from the visitors whose browsers report them, Chromium's for INP and LCP.

**Privacy, carefully.** A counter that sets no cookie and stores nothing on the visitor's device is outside the rule that makes most cookie banners necessary in the EU, which is about storing and reading on the device. That is not the end of it: Umami sees each visitor's address to place them in a country and tell visits apart, and the access log keeps it in the `client` field; both are personal data under the GDPR, which wants a lawful basis, a privacy page that says what is collected and for how long, and logs that are deleted on time. Whether a site needs a banner depends on everything else on it - an embedded video, a font from another host, a chat widget each bring their own. This is a description of how the pieces behave, not legal advice; the answer for a particular site is its owner's, or their lawyer's.

## Moving addresses: redirects.ts

A site keeps its old addresses alive when it moves - a renamed route, a section under a new name, a site brought over from another framework, a page that exists in fewer languages than the site. All of it is one file, [`redirects.ts`](pages-and-routing.md#redirects), answered by the go front before anything renders.

**A route renamed, a section moved.** The params of the old address carry over:

```ts
// redirects.ts
import { defineRedirects } from "borgo-framework";

export const redirects = defineRedirects([
  { from: "/projects/[slug]", to: "/work/[slug]", status: 308 },
  { from: "/kb/[...path]", to: "/help/[...path]", status: 308 },
  { from: "/about-us", to: "/about", status: 308 },
]);
```

Ship a new rename as `307` for a while if it may still change: a `308` is remembered by every browser that met it.

**A list made from the content.** The file runs at build, so it can read what the site is made of. A post renamed in its front matter - `formerly: old-slug` - keeps its old address:

```ts
// redirects.ts
import { readdirSync, readFileSync } from "node:fs";
import { defineRedirects } from "borgo-framework";

const moved = readdirSync("content/blog").flatMap((file) => {
  const formerly = /^formerly:\s*(\S+)$/m.exec(readFileSync(`content/blog/${file}`, "utf8"))?.[1];
  return formerly ? [{ from: `/blog/${formerly}`, to: `/blog/${file.replace(/\.md$/, "")}`, status: 308 as const, override: true }] : [];
});

export const redirects = defineRedirects(moved);
```

`/blog/[slug]` is a page, and `/blog/old-slug` is one of its addresses: without `override: true` the build refuses the entry, because it hides whatever the page would have rendered there, and the file has to say so.

**A page not in every language.** On a site with [`i18n.ts`](i18n.md), an article written in English only still has an address under every language, `pages/[lang]/blog/[slug].tsx` answering all of them. Send the missing ones to the language it exists in, for now - `307`, since a translation may arrive:

```ts
// redirects.ts
import { existsSync, readdirSync } from "node:fs";
import { defineRedirects } from "borgo-framework";
import { i18n } from "@/i18n";

const slugs = readdirSync(`content/${i18n.defaultLanguage}`).map((file) => file.replace(/\.md$/, ""));

export const redirects = defineRedirects(
  i18n.languages.flatMap((lang) =>
    slugs
      .filter((slug) => !existsSync(`content/${lang}/${slug}.md`))
      .map((slug) => ({
        from: `/${lang}/blog/${slug}`,
        to: `/${i18n.defaultLanguage}/blog/${slug}`,
        status: 307 as const,
        override: true,
      })),
  ),
);
```

A translated address works the same way: `i18n.href(lang, "/work/[slug]", { slug })` builds the `from` and the `to` of each language, and a list of a few languages times a few pages is a few lines of the file, not a pattern the table needs to understand.

**From Next.js.** An entry of `redirects()` in `next.config` is one entry here. `permanent: true` is `308` and `false` is `307`; `:slug` is `[slug]`, `:path*` is `[[...path]]` and `:path+` is `[...path]`. A param constrained by a regular expression - `:lang(en|it)` - has no form here: write one entry per value, which is what the constraint meant. `has` and `missing`, a redirect that looks at a header or a cookie, is [`middleware.ts`](middleware-and-authorization.md) returning `redirect()`.

**From the reverse proxy.** A `redir` in a Caddyfile or a `return 301` in nginx that names an address of the app can move into the file, where the build checks it against the pages and `borgo export` writes it for a static host; the ones that are about the host - `www.` to the bare domain, `http` to `https` - stay in the proxy, which is where the host is known.

## A site in several languages

Three languages, the addresses translated, a visitor sent to theirs, and nothing found under a language answered in it. The mechanisms are on their own page, [a site in several languages](i18n.md); this is the shape of a site built with them, and it is the shape of [luigimicca.com](https://luigimicca.com) moved from next-intl.

**The languages and the addresses** are `i18n.ts`, and next-intl's `pathnames` go into it as they are:

```ts no-check
// i18n.ts
import { defineI18n } from "borgo-framework";

export const i18n = defineI18n({
  languages: ["en", "es", "it"],
  defaultLanguage: "en",
  origin: "https://example.com",
  pathnames: {
    "/": "/",
    "/services": { en: "/services", es: "/servicios", it: "/servizi" },
    "/work/[slug]": { en: "/work/[slug]", es: "/proyectos/[slug]", it: "/progetti/[slug]" },
    "/blog/[slug]": "/blog/[slug]",
  },
});
```

**The messages** move as they are: `messages/en.json`, `messages/es.json` and `messages/it.json` are read by `useT()`, `getTranslations({ namespace })` in a page is the loader's `t` or `head`'s, `t.rich` and `t.raw` are there under the same names, and the parity test becomes `borgo i18n check` in CI.

**The pages** move from `app/[locale]/` to `pages/[lang]/`, one file per page as before: `app/[locale]/services/page.tsx` is `pages/[lang]/services/index.tsx`, `app/[locale]/work/[slug]/page.tsx` is `pages/[lang]/work/[slug].tsx`, and the layout of `app/[locale]/layout.tsx` is `pages/[lang]/_layout.tsx`. `generateStaticParams` is `prerenderPaths`, asked once per language with `lang` in its context, for a static export; for a server, `revalidate = "manual"` keeps one shared copy per address.

**Nothing found under a language** is a catch-all that answers nothing, so the visitor gets `_404.tsx` in that language - the language of an address's first segment is the 404's:

```tsx
// pages/[lang]/[...rest].tsx
import { notFound } from "borgo-framework";

export async function loader() {
  return notFound();
}

export default function Unknown() {
  return null;
}
```

**The visitor's language** for an address without one - `/` above all - is, from 1.4, two lines of `i18n.ts`: `cookie: "NEXT_LOCALE"` and `detect: { countries: { IT: "it", SM: "it", VA: "it" } }`, which send `/`, `/about` and every other address with no language to the same page in the language of the switcher's cookie, then of the country, then of the browser, then the default ([an address with no language in it](i18n.md#an-address-with-no-language-in-it), and the whole move in [porting a Next.js site](porting-from-nextjs.md)). By hand, it is a `middleware.ts` that runs on those addresses only, so that every page under a language stays cacheable:

```ts
// middleware.ts
import { redirect, type PageMiddleware } from "borgo-framework";
import { i18n } from "@/i18n";

type Language = (typeof i18n.languages)[number];
const known = (tag: string | undefined): tag is Language => (i18n.languages as readonly string[]).includes(tag ?? "");
const byCountry: Record<string, Language> = { IT: "it", SM: "it", VA: "it" };

export const matcher = ["/"];

export const middleware: PageMiddleware = (request, { country = "" }) => {
  const chosen = /(?:^|;\s*)lang=([a-z-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  const browser = (request.headers.get("accept-language") ?? "").slice(0, 2).toLowerCase();
  const lang = known(chosen) ? chosen : (byCountry[country] ?? (known(browser) ? browser : i18n.defaultLanguage));
  return redirect(i18n.href(lang, "/"), 307);
};
```

`country` is [the visitor's country](middleware-and-authorization.md#the-visitors-country) as the Go front decided it, the same on any host: from the header of the CDN in front when the request came through a proxy you trust - `BORGO_COUNTRY_HEADER=CF-IPCountry` behind Cloudflare - and from a GeoIP file on the machine when there is no CDN, or when it did not say - `BORGO_GEOIP_DB`, a [DB-IP Lite](middleware-and-authorization.md#a-geoip-database) file a cron job renews each month. Configure neither and it is `""`, and the browser decides. Never read the CDN's header from `request` yourself: a client that reaches the server around the CDN writes it too, and the front believes it only from a proxy `BORGO_TRUSTED_PROXIES` names.

`307`, not `308`: the answer depends on who asks, and a permanent redirect is kept by the browser for good. A `Set-Cookie` the language switcher writes when a visitor picks a language is what makes the first line ever match.

**The head** needs nothing for the languages: every page under `pages/[lang]/` gets its `hreflang` alternates and its `x-default`, and `<html lang>`. A page that exists in fewer languages - an article not translated - writes its own alternates and the automatic ones step aside. The canonical address is the page's to write, from the same table:

```tsx
import type { Head, HeadContext } from "borgo-framework";
import { i18n } from "@/i18n";

export const head = (props: { title: string }, { lang }: HeadContext): Head => ({
  title: props.title,
  links: [{ rel: "canonical", href: i18n.origin + i18n.href(i18n.languages.find((l) => l === lang) ?? i18n.defaultLanguage, "/about") }],
});
```

**An app, not a site.** next-intl's setup "without i18n routing" - no `[locale]` segment, the language read in `i18n/request.ts` from a cookie or the user's settings - is `localePrefix: "never"` in `i18n.ts`, and [its own section](i18n.md#an-app-without-a-language-in-its-addresses). The pages stay where they are, out of `pages/[lang]/`; `cookie: "NEXT_LOCALE"` keeps the choice visitors already made, under next-intl's name for it; what `getRequestConfig` read from the session is a line of `api/middleware.go` calling `borgo.SetLanguage`; and the messages, `useT()` and `borgo i18n check` move as above.

## Fonts from Google Fonts, served by the app

A site set in a Google font, with the files in the app and no request to Google when a page loads - what `next/font/google` does in Next.js, which downloads the files at build. Here you download them once, with one command, and the mechanisms are [fonts](fonts.md).

A declaration of `next/font/google`:

```ts no-check
// app/fonts.ts, in Next.js
import { Inter } from "next/font/google";

export const sans = Inter({ subsets: ["latin"], weight: ["400", "700"], variable: "--font-sans", display: "swap" });
```

**Get the files and declare the family.** The same choices, as [`borgo font add`](fonts.md#downloading-a-font) takes them:

```bash
bunx borgo font add Inter --weights 400,700 --subsets latin --variable --font-sans --name sans --preload
```

It downloads the two files and the font's licence from [Fontsource](https://fontsource.org), which publishes every Google font with its licence, into `fonts/inter/`, and writes the declaration into `fonts.ts` - one `src` entry per weight of each subset, each with the subset's `unicodeRange`:

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

// Inter 5.3.1 from Fontsource (@fontsource/inter), OFL-1.1: fonts/inter/LICENSE.txt
export const sans = defineFont({
  family: "Inter",
  variable: "--font-sans",
  src: [
    { path: "fonts/inter/inter-latin-400-normal.woff2", weight: 400, unicodeRange: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD", preload: true },
    { path: "fonts/inter/inter-latin-700-normal.woff2", weight: 700, unicodeRange: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" },
  ],
  fallback: ["sans-serif"],
});
```

The files are yours now, committed with the app: the build serves them and fetches nothing, on your machine or in CI. Under the [SIL Open Font License](https://openfontlicense.org), which nearly every Google font is under, the licence has to travel with the files, which is what `fonts/inter/LICENSE.txt` is for. Without the command, the same files are in the npm package: `bun add -d @fontsource/inter`, then copy `node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2` and the rest, and its `LICENSE`, into `fonts/`, and write the declaration yourself.

| `next/font` | `borgo font add` | `defineFont` |
| --- | --- | --- |
| `subsets: ["latin", "latin-ext"]` | `--subsets latin,latin-ext` | a file per subset, each with its `unicodeRange` ([subsets](fonts.md#subsets)) |
| `weight`, `style` | `--weights 400,700`, or `variable`, the default when the font has one; `--styles normal,italic` | a `src` entry per file, with its `weight` and `style`; for a variable font, one entry per style and subset with `weight: "100 900"` |
| `display` | - | `display`, `"swap"` by default in both |
| `preload` | `--preload`, on the one file most of the first screen is set in | `preload`, which is `true` by default in Next.js and `false` here: say which files the first screen needs |
| `fallback`, `adjustFontFallback` | - | `fallback`, which the command sets to the generic family of the font's kind, and `adjustFallback`, which names the system face to fit - `"Arial"`, `"Times New Roman"` or `"Courier New"` - or is `false`; left out, it follows the generic family `fallback` names |
| `variable` | `--variable --font-sans` | `variable`, set on `:root` by the build: there is no class to put on `<html>` for it |
| `.className`, `.style` | - | `.className`, `.style` |

**Use it.** In a stylesheet by its variable, the whole site at once:

```scss
body {
  font-family: var(--font-sans);
}
```

or on one element, from a page or a layout:

```tsx
import type { LayoutProps } from "borgo-framework";
import { sans } from "@/fonts";

export default function Layout({ children }: LayoutProps) {
  return <div className={sans.className}>{children}</div>;
}
```

With Tailwind v4, a variable called `--font-sans` is the one the `font-sans` utility reads, so the utility uses the font with nothing else to write ([with Tailwind](fonts.md#using-it)).

**Check it.** View the source of a page: in the head, a `<link rel="preload" … as="font" crossorigin>` for the 400 file and the `fonts-<hash>.css` stylesheet. In the browser's network panel, filtered to fonts, the files come from your own origin, once each, and nothing goes to `fonts.googleapis.com` or `fonts.gstatic.com`.

## Every module of a folder

A page that lists what a folder holds - one file per project, per question, per slide - without an import to add for each. `import.meta.glob` is Bun's own since 1.5, and both halves of borgo read it: the render on the server and the bundle of the browser.

```tsx
// pages/faq.tsx; each file of faq/ exports a `question`
const questions = import.meta.glob("../faq/*.ts", { eager: true, import: "question" }) as Record<string, string>;

export default function Faq() {
  return (
    <ul>
      {Object.entries(questions).map(([file, question]) => (
        <li key={file}>{question}</li>
      ))}
    </ul>
  );
}
```

The pattern is written as a string, relative to the file it stands in, because the build reads it. `eager: true` puts the modules in the page's own bundle; without it each value is a function that imports its module when called. What the pattern matches goes to the browser: keep files with a secret out of that folder. For Markdown with frontmatter there is [`content.ts`](content.md).

## Images from next/image

A page that shows its photographs with `next/image` - sizes made for each screen, AVIF and WebP where the browser takes them, lazy below the fold - and the same page in borgo, where the sizes are made when the app is built instead of when a visitor first asks. The mechanisms are [images](images.md).

**Move the files.** An image `next/image` was given as a path of `public/` moves to `images/`, and the page imports it:

```bash
bun add -d sharp
mkdir -p images
git mv public/team/portrait.jpg images/portrait.jpg
```

**Change the element.** In Next.js:

```tsx no-check
import Image from "next/image";

<Image src="/team/portrait.jpg" alt="The founder" width={640} height={800} sizes="(min-width: 48rem) 20rem, 100vw" className="portrait" />
```

In borgo, the import carries the size, and the component is a named export:

```tsx
import { Image } from "borgo-framework";
import portrait from "@/images/portrait.jpg";

export const Portrait = () => <Image src={portrait} alt="The founder" sizes="(min-width: 48rem) 20rem, 100vw" className="portrait" />;
```

| `next/image` | `<Image>` |
| --- | --- |
| `src="/x.jpg"` with `width` and `height`, or a static import | a static import of `images/` only; `width` and `height` come with it, and either one given sets the size shown |
| `src` of another host, `remotePatterns`, a `loader` | never fetched: an `<img>` with `width` and `height` ([a picture from another site](images.md#a-picture-from-another-site)); a picture of `public/`, of `images/` or of the store resized on request is [`<Image>` with a string `src`](images.md#a-picture-named-at-run-time) |
| `sizes` | `sizes`, the same attribute |
| `priority`, or `preload` and `fetchPriority` | `priority`: eager, `fetchpriority="high"` and preloaded |
| `loading`, `placeholder="blur"`, `blurDataURL` | `loading`, `placeholder="blur"`; the blurred pixels are made by the build for every opaque image |
| `deviceSizes` and `imageSizes`, the default `quality` | `widths`, and `avif`, `webp` and `jpeg` qualities in [`images.ts`](images.md#the-widths-and-the-qualities), for all of `images/` or one folder; AVIF 50, WebP and JPEG 75, widths 64 to 2560 by default |
| `quality` on one `<Image>`, `formats` | not in 1.3: the settings are the build's, by folder, and the formats are always AVIF and WebP |
| `fill` | `width: 100%; height: 100%; object-fit: cover` on the image, in a box of your own |
| `unoptimized` | an `<img>` with the file in `public/` |
| `onLoad`, `className`, `style` | the same, passed to the `<img>` |

**Check it.** View the source: a `<picture>` with a `<source type="image/avif">` and a `<source type="image/webp">`, each `srcset` naming files in `/assets/`, and an `<img>` with `width`, `height` and `loading`. In the browser's network panel, filtered to images, Chrome downloads one `.avif` of the width the screen needs, with `Cache-Control: public, max-age=31536000, immutable`.

## Social cards from next/og

The image a shared link shows, made from JSX - what `opengraph-image.tsx` and `ImageResponse` from `next/og` do in Next.js, and what a page's [`card`](social-cards.md) does here, with the same renderer underneath: satori lays the JSX out in both.

A card of `next/og`, one per post, its font read from a file:

```tsx no-check
// app/[locale]/blog/[slug]/opengraph-image.tsx, in Next.js
import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { getPost } from "@/lib/blog";

export const alt = "The blog";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const post = getPost(locale, slug);
  const font = await readFile("assets/fonts/InstrumentSans-SemiBold.ttf");
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", padding: 80, fontSize: 68, fontFamily: "Instrument Sans" }}>{post.title}</div>,
    { ...size, fonts: [{ name: "Instrument Sans", data: font, weight: 600, style: "normal" }] },
  );
}
```

**Install the renderer**: `bun add satori @resvg/resvg-wasm`. `next/og` carries its own copy; here the app has it.

**Declare the font** in `fonts.ts`, where the page's fonts are. A `.ttf` is read as it is, and a `.woff2` too - the files `borgo font add` downloads serve the page and the card alike. `ImageResponse`'s `fonts` named a weight per file; here a static file's weight is its `src` entry's, and a variable font the pages use gets [`card` files](fonts.md#the-files-of-a-card), static, one per weight the card asks for - `borgo font add --card-weights 600` - since a card draws a variable file at its default weight only:

```ts no-check
// fonts.ts
import { defineFont } from "borgo-framework";

export const display = defineFont({
  family: "Instrument Sans",
  src: [{ path: "assets/fonts/InstrumentSans-SemiBold.ttf", weight: 600 }],
});
```

**Move the card into the page**, as its `card` export. The parameters and the post are the page's props already - the loader fetched them - so the card fetches nothing, and `alt` can name the post:

```tsx no-check
// pages/[lang]/blog/[slug].tsx
import { defineCard } from "borgo-framework";
import { display } from "@/fonts";

export const card = defineCard<{ post: { title: string } }>({
  render: ({ post }) => (
    <div style={{ width: "100%", height: "100%", display: "flex", padding: 80, boxSizing: "border-box", fontSize: 68, fontFamily: display.family }}>
      {post.title}
    </div>
  ),
  alt: ({ post }) => `${post.title} - the blog`,
  fonts: [display],
});
```

| `next/og` | here |
| --- | --- |
| `opengraph-image.tsx` beside `page.tsx`, the parent's for the pages below it | `card` exported by each page; a card shared by many is a module they import it from, `export { card } from "@/cards/site"` |
| `params`, fetching the data again | the page's props and `{ params, lang, t, layouts }` |
| `alt`, `size`, `contentType` | `alt` - also a function of the props - and `size`; always a PNG |
| `fonts: [{ name, data, weight, style }]` | `fonts: [display]`, families of `fonts.ts` |
| `metadataBase` for the absolute address | `origin` of `i18n.ts` or `sitemap.ts`, or the card's own |
| `/blog/hello/opengraph-image?<hash>` | `/og/blog/hello.png`, cached by the front under the page's `revalidate` |
| `<img src="https://...">`, fetched while drawing | a file of `public/` or a `data:` PNG or JPEG: a card fetches nothing |

**One difference in the drawing.** The satori inside `next/og` sizes a box with its padding inside its width; the one `bun add` installs sizes it as a browser does, the padding added. A frame of `width: "100%"` with a `padding` runs past the card's edge - its second half off the image - until it says `boxSizing: "border-box"`, as above.

**Check it.** View the source of a post: `og:image` names `https://<origin>/og/<lang>/blog/<slug>.png` and `og:image:alt` the post. Open that address: the card, `image/png`, 1200 by 630. A second request says `X-Borgo-Cache: hit`. Then paste the address of the post into a platform's preview tool.

## Widgets in Vue, Solid and Svelte

A page whose widgets are written in another framework than React: a Vue counter, a Solid one, a Svelte one, on one page, each bundled by borgo as a [client entry](client-entries.md) with the framework's own compiler. The frameworks and their compilers are the app's dependencies, never borgo's, and each recipe below is what `e2e/fixtures/client-entries` builds and its spec clicks in a browser.

**One entry per widget**, so a page loads only the ones it shows, and **a mount point the page renders**:

```tsx
// pages/widgets.tsx
export const hydrate = false;
export const scripts = ["vue", "solid", "svelte"];

export default function Widgets() {
  return (
    <main>
      <div id="vue-demo" />
      <div id="solid-demo" />
      <div id="svelte-demo" />
    </main>
  );
}
```

**The plugins** go in one `client.config.ts`; each section below adds one to `plugins`.

### Vue

`bun add -d vue`. `vue` resolves to its runtime build, which has no template compiler, and needs none for a render function:

```ts no-check
// client/vue.ts
import { createApp, defineComponent, h, ref } from "vue";

const Counter = defineComponent({
  setup() {
    const count = ref(0);
    return () => h("button", { onClick: () => count.value++ }, `vue ${count.value}`);
  },
});

const target = document.getElementById("vue-demo");
if (target) createApp(Counter).mount(target);
```

Single-file components are compiled at build by `vue/compiler-sfc`, which comes with `vue`: the template becomes the render function of `<script setup>`, so the browser compiles nothing. A component with a `template` string, compiled in the browser, needs `'unsafe-eval'`, which the [default policy](security.md#content-security-policy) refuses: it is not supported.

```ts no-check
// client.config.ts
import { defineClient, type ClientPlugin } from "borgo-framework";

// <script setup> components; their styles go in a .css file the entry imports
const vue: ClientPlugin = {
  name: "vue",
  setup(build) {
    build.onLoad({ filter: /\.vue$/ }, async ({ path }: { path: string }) => {
      const { parse, compileScript } = await import("vue/compiler-sfc");
      const { descriptor } = parse(await Bun.file(path).text(), { filename: path });
      const script = compileScript(descriptor, { id: String(Bun.hash(path)), inlineTemplate: true });
      return { contents: script.content, loader: script.lang === "ts" ? "ts" : "js" };
    });
  },
};

export const client = defineClient({
  plugins: [vue],
  // Vue's compile-time flags: no Options API, no devtools in production
  define: {
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
});
```

`import Greeting from "./components/Greeting.vue"` then works in `client/vue.ts`.

### Solid

`bun add -d solid-js babel-preset-solid @babel/core @babel/preset-typescript`. Solid's JSX is not React's: babel-preset-solid turns it into DOM expressions, and the plugin's filter keeps it to Solid's own folder, so a React `.tsx` elsewhere is never handed to it. babel-preset-solid still installs `parse5` 7, which has a denial of service fixed only in 8.1.1 ([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)): it parses your own source at build time, and `"overrides": { "parse5": "^8.1.1" }` in the app's `package.json` lifts it until the preset does. The plugin:

```ts no-check
import { transformAsync } from "@babel/core";
import type { ClientPlugin } from "borgo-framework";

const solid: ClientPlugin = {
  name: "solid",
  setup(build) {
    build.onLoad({ filter: /[\\/]client[\\/]solid[\\/][^\\/]+\.tsx$/ }, async ({ path }: { path: string }) => {
      const result = await transformAsync(await Bun.file(path).text(), {
        filename: path,
        presets: [["babel-preset-solid", { generate: "dom" }], ["@babel/preset-typescript", { isTSX: true, allExtensions: true }]],
      });
      return { contents: result!.code!, loader: "js" };
    });
  },
};
```

```tsx no-check
// client/solid/Counter.tsx
import { createSignal } from "solid-js";

export function Counter() {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>solid {count()}</button>;
}
```

```ts no-check
// client/solid.ts
import { render } from "solid-js/web";
import { Counter } from "./solid/Counter";

const target = document.getElementById("solid-demo");
if (target) render(Counter, target);
```

The filter is written with `[\\/]` for the separator: the bundler hands a plugin the path as the platform spells it, backslashes on Windows.

### Svelte 5

`bun add -d svelte`. Each `.svelte` file is compiled by Svelte's own compiler for the browser; with `css: "injected"` a component's scoped style is inserted when it mounts, which `style-src 'unsafe-inline'` allows:

```ts no-check
import type { ClientPlugin } from "borgo-framework";

const svelte: ClientPlugin = {
  name: "svelte",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, async ({ path }: { path: string }) => {
      const { compile } = await import("svelte/compiler");
      const { js } = compile(await Bun.file(path).text(), { filename: path, generate: "client", css: "injected" });
      return { contents: js.code, loader: "js" };
    });
  },
};
```

```ts no-check
// client/svelte.ts
import { mount } from "svelte";
import Counter from "./components/Counter.svelte";

const target = document.getElementById("svelte-demo");
if (target) mount(Counter, { target });
```

`svelte` resolves to its browser build, since entries are bundled for the browser. A `.svelte.ts` module of runes needs the compiler's `compileModule` in a plugin of its own.

### Plain DOM

No plugin and no dependency: a `client/widgets.ts` that finds its elements and fills them, as in [an entry](client-entries.md#an-entry).

**Check it.** View the source of the page: a `<script type="module" data-borgo-entry="…">` per entry in the head, each under `/assets/` with a hash in its name and the nonce of the `Content-Security-Policy` header, and no `/assets/client-*.js` on a `hydrate = false` page. Click each widget; the console stays empty. `borgo build` lists each entry as `client entry`, and a line naming `eval or new Function` means a bundle the default policy would refuse.

## A web component

A custom element — the browser's own component, with no framework — defined by a [client entry](client-entries.md) and written in a page as any other tag. It suits what must work the same on a page React hydrates and on one that ships no React, and what is handed to another site as one file.

**The element**, in an entry. What it draws goes in its shadow root:

```ts
// client/elements.ts
import { apiFetch } from "borgo-framework/client";

class VoteButton extends HTMLElement {
  #count = 0;
  #button = document.createElement("button");

  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: "open" }).append(this.#button);
    this.#count = Number(this.getAttribute("count") ?? 0);
    this.#button.addEventListener("click", async () => {
      const res = await apiFetch(`/api/votes/${this.getAttribute("for")}`, { method: "POST" });
      if (res.ok) this.#count++;
      this.#draw();
    });
    this.#draw();
  }

  #draw() {
    this.#button.textContent = `${this.getAttribute("label") ?? "votes"} ${this.#count}`;
  }
}

if (!customElements.get("vote-button")) customElements.define("vote-button", VoteButton);
```

[`borgo-framework/client`](client-entries.md#borgo-without-react-borgo-frameworkclient) is what borgo gives code that is not React: `apiFetch` sends the CSRF token with the vote, and brings no React into the entry.

**The page** names the entry and writes the tag. What the element starts from is in its attributes, which the server renders:

```tsx
// pages/post.tsx
export const scripts = ["elements"];

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "vote-button": React.HTMLAttributes<HTMLElement> & { for: string; count?: number; label?: string };
    }
  }
}

export default function Post({ id, votes }: { id: string; votes: number }) {
  return (
    <article>
      <h1>A post</h1>
      <vote-button for={id} count={votes} label="votes" />
    </article>
  );
}
```

The `declare module` is for `tsc` alone: React 19 renders an unknown tag as it is written, attributes included.

What holds, and is run in a browser by the framework's own tests:

- **It renders on a page React hydrates, and stays through React's renders.** React owns the tag and its attributes; the shadow root is the element's, and React neither hydrates it nor renders into it. Light-DOM children are React's: an element that writes into itself, and not into a shadow root, needs the `dangerouslySetInnerHTML={{ __html: "" }}` [an entry's mount point needs](client-entries.md#beside-react-and-across-navigations).
- **It stays when the page is rendered again in place**: `revalidate()`, a form action answering on its own address. The document is kept, the element with it, its state included; an attribute the new render changes is changed on it, so an element that should follow one declares `static observedAttributes` and an `attributeChangedCallback`.
- **A navigation to or from its page is a page load.** Client navigation steps aside wherever an entry is involved, so the entry runs once per document and defines the element for it: nothing is left registered under a page that did not ask for it, and the element starts again from its attributes. State that must outlive a navigation is the server's, or `sessionStorage`'s.
- **It works on a `hydrate = false` page**, where the entry is all the JavaScript there is.
- **Before the entry runs the tag is an unknown element**, drawn as an empty inline box: give it a size in the page's stylesheet, `vote-button:not(:defined) { display: inline-block; min-width: 6ch }`, so nothing moves when it is defined. Declarative shadow DOM — a `<template shadowrootmode="open">` the server renders inside the tag — draws it before any script; `connectedCallback` then finds `this.shadowRoot` already there and wires it instead of filling it.

Under the default [Content Security Policy](security.md) nothing more is needed: the entry is a script of the app's origin with the render's nonce. A stylesheet inside a shadow root is a `<style>` element, which the default `style-src` refuses without the nonce: style the element with `adoptedStyleSheets` and a `CSSStyleSheet` built in the entry, or from outside with `::part()`.

## A blog or docs from scripts/content.ts

A site that carries its own `scripts/content.ts` - read the Markdown with `marked`, colour the code with highlight.js, give the headings GitHub's ids, collect a table of contents, check the links, write a search index, print it all into a `content.gen.ts` the pages import, run before `borgo dev` and `borgo build` - and the same site with a [`content.ts`](content.md), where the build does all of it.

**Before.** The script, the generated module, and the package scripts that run it first:

```json
"scripts": {
  "dev": "bun scripts/content.ts && borgo dev",
  "build": "bun scripts/content.ts && borgo build"
}
```

```tsx no-check
export async function loader({ params }: LoaderContext) {
  const { docs } = await import("@/content.gen");
  const doc = docs.find((d) => d.slug === params.slug);
  if (!doc) return notFound();
  return { doc };
}
```

**After.** One file at the root:

```ts no-check
// content.ts
import { defineContent, type CollectionsOf } from "borgo-framework";

const REPO = "https://github.com/me/project";

export const content = defineContent({
  collections: {
    docs: {
      dir: "../docs",
      exclude: ["README.md"],
      url: "/docs/[slug]",
      search: true,
      // a link to a file of the repository that is no page of the docs goes to GitHub
      link: ({ path }) => `${REPO}/blob/main/${path.replace(/^\.\.\//, "")}`,
    },
  },
});

declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
```

```tsx no-check
// pages/docs/[slug].tsx
import { content, notFound, type LoaderContext } from "borgo-framework";

export async function loader({ params }: LoaderContext<"/docs/[slug]">) {
  const doc = content.getEntry("docs", params.slug);
  if (!doc) return notFound();
  return { doc: { title: doc.title, description: doc.excerpt, minutes: doc.minutes, html: doc.html, toc: doc.toc }, search: content.searchIndex("docs") };
}
```

The package scripts go back to `borgo dev` and `borgo build`, and `content.gen.ts`, the script and its dependencies on `marked` go; `highlight.js` stays, as a dev dependency the build loads.

| `scripts/content.ts` | `content.ts` |
| --- | --- |
| `readdirSync` of the folder, a `.md` filter | `dir`, and `exclude` for what is not a page |
| the title from the `#` heading, the description from the first paragraph | `title` and `excerpt`, the frontmatter's when it has them |
| github-slugger ids, an anchor in each heading, a `toc` of `##` and `###` | the same ids and anchor, and `toc` |
| `hljs.registerLanguage` per language, `<pre class="code" data-lang>` | every language of highlight.js, the same `<pre class="code" data-lang>` |
| a list of the links to check, a `throw` at the end | every link inside the site checked, all the problems listed at their file and line |
| a relative link to a file of the repository, rewritten to GitHub | `link`, called for every relative link that names no entry |
| a raw-HTML allowlist in the `html` renderer | `html: ["details", "summary", "kbd"]`, attributes checked too |
| `<div class="table-wrap">` around a table | the same class, with `tabindex="0"` |
| `minutes` at 220 words | `minutes` at 220 words, code included |
| a `searchIndex` array served from `/search.json` | `search: true`: one file under `/assets` per language, named by its hash - the island takes its address from the loader instead of a fixed path |
| the reading order and the groups of the sidebar | the order is `sort`'s; a grouping of the app's own stays in the app, over `getCollection` |

What a site keeps: data that is not Markdown - a version read from a `package.json`, a benchmark's JSON - is not content, and stays in the code that reads it. A changelog of one file, cut into releases by its `##` headings, is one entry: its `toc` is the releases.

**Check it.** `borgo build` prints `content · docs 30`; break a link in a page, build again, and the build stops at that file and line. View the source of a page: the headings carry their ids and anchors, the code its `hljs-` classes.

## A Markdown blog from Next.js

A blog of Markdown files in Next.js - `content/blog/{locale}/{slug}.md`, frontmatter read with `gray-matter`, rendered with `marked` or MDX, next-intl for the languages, `generateStaticParams` for the pages - and the same blog with [`content.ts`](content.md).

**The files stay where they are.** `content/blog/en/hello.md`, `content/blog/it/hello.md`: the folder is the language, and the same file name in two folders is the same post translated - the rule a next-intl blog already follows for its `hreflang`. A folder starting with `_`, `_drafts/`, is left out.

**The frontmatter gets a schema.** What `lib/blog.ts` checked by hand - a title, a description, a date, a topic of a list - is a schema, and a post that fails it stops the build at its line instead of vanishing from the list:

```ts alone
// content.ts
import { defineContent, type CollectionsOf } from "borgo-framework";
import { z } from "zod";

export const content = defineContent({
  collections: {
    blog: {
      dir: "content/blog",
      languages: true,
      url: "/blog/[slug]",
      // the ids lib/blog.ts gave the headings: #perche, not #perché
      headingIds: "ascii",
      schema: z.object({
        title: z.string(),
        seoTitle: z.string().optional(),
        description: z.string(),
        date: z.iso.date(),
        updated: z.iso.date().optional(),
        tags: z.array(z.string()).default([]),
        topic: z.enum(["frontend-architecture", "security", "regulation"]),
      }),
      sort: (a, b) => b.data.date.localeCompare(a.data.date),
    },
  },
});
```

```ts continues
// content.ts, below: the entries' data, typed for every loader
declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
```

**The pages read the collection.** `generateStaticParams` and `getPost(locale, slug)` become a loader; the page lives under `pages/[lang]/`, and [`i18n.ts`](i18n.md) translates its address - `"/blog/[slug]": { it: "/diario/[slug]" }` - for the links between posts too:

```tsx no-check
// pages/[lang]/blog/[slug].tsx
import { content, notFound, type Head, type LoaderContext } from "borgo-framework";

export async function loader({ params, lang }: LoaderContext<"/[lang]/blog/[slug]">) {
  const post = content.getEntry("blog", params.slug, { lang });
  if (!post) return notFound();
  const related = content.getCollection("blog", { lang }).filter((p) => p.slug !== post.slug && p.data.topic === post.data.topic).slice(0, 3);
  return { post: { title: post.title, date: post.data.date, html: post.html, toc: post.toc, minutes: post.minutes }, related: related.map((p) => ({ url: p.url!, title: p.title })) };
}
```

| Next.js | here |
| --- | --- |
| `gray-matter`, and a check of each field in `lib/blog.ts` | `schema`, any Standard Schema: zod, valibot, arktype |
| `marked` with a renderer for heading ids and code figures | the build's renderer: `headingIds: "ascii"` for the ids a `slugify` that strips accents gave (`normalize("NFKD")`, every other run a `-`, a second heading `-2`), `toc`, `ts title="app.ts"` as a `<figure class="code">` with its caption |
| `readingMinutes` from a word count | `minutes` |
| `getPostLocales(slug)` for `hreflang` | `alternates`, and `content.sitemap("blog")`, which lists each post in the languages it is written in |
| `app/[locale]/blog/rss.xml/route.ts` | one feed in `feeds.ts`: `items: ({ lang }) => content.feed("blog", { lang, origin: "https://example.com" })` |
| `generateStaticParams` | `prerenderPaths` for `borgo export`, from `content.getCollection("blog", { lang })`; under `borgo start`, a `revalidate` |
| `next/image` for a post's picture | `![](./picture.jpg)` beside the Markdown, made by the image build |
| MDX's components inside the prose | not in Markdown: the page renders `html` and puts its components beside it |
| the `mtime` cache of parsed posts | nothing to cache: the build renders each post once |

**Check it.** `borgo build` prints `content · blog 44`. Open a post in each language: with `headingIds: "ascii"` its `<h2 id>` and `<h3 id>` are the ones the Next.js site wrote, so a link to a section from a search result or another site still lands; leave it out and the ids are GitHub's, `#perché` where the old site had `#perche`. A `####` heading has an id too, which the old site gave none, numbered apart so it moves none of theirs. The translation is in `alternates`.
