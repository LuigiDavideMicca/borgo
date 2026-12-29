# Mail

What this covers: sending a letter from an app - the confirmation of an address, a password reset, a receipt, an invitation - through a mail server or a provider's API, after the request and with retries when it is sent through [the queue](jobs.md), without a visitor being able to write its headers. It is package `github.com/LuigiDavideMicca/borgo/v2/mail`, new in 2.0, [provisional](api-stability.md). The standard library alone.

borgo's core sends no mail and does not import this package: an app that sends none carries none of it.

## A letter

A `mail.Message` is what is said and to whom. A `mail.Mailer` sends one, and is all the code that writes a letter needs to be handed:

```go
func welcome(ctx context.Context, mailer mail.Mailer, name, email string) error {
	return mailer.Send(ctx, mail.Message{
		To:      []string{email},
		Subject: "Welcome, " + name,
		Text:    "Your account is ready.\n",
		HTML:    "<p>Your account is ready.</p>",
	})
}
```

| Field | What it is |
| --- | --- |
| `From` | One address, `ada@example.org` or `Ada <ada@example.org>`. Empty, the transport's own `From`. |
| `To`, `Cc`, `Bcc` | One address each, in either spelling; at least one among the three. A blind copy is told to the server and named nowhere in the message. |
| `ReplyTo` | Where an answer goes, when not to `From`. |
| `Subject` | Any text; what is not ASCII is encoded. |
| `Text`, `HTML` | The letter, in plain text, in HTML, or both: one at least. With both, the message carries them as alternatives and a reader shows the one it prefers. |
| `Headers` | More headers, `List-Unsubscribe` above all. Not the ones a message has a field for, nor the ones borgo writes: `Date`, `Message-ID`, `MIME-Version`, `Content-Type`. |
| `Attachments` | Files: a `Name`, the `Data`, and a `ContentType` that is guessed from the name when empty. |

The bodies are strings the app makes - with `html/template`, or by hand. Letters written as React components come with the render engine; [the hook](#letters-as-components) for them is already there.

## What a visitor cannot do

A letter is made of what visitors type - a name, a subject, an address - and a line break in any of them, written into a header as it is, ends that header and begins another of the visitor's choosing: a `Bcc` to a thousand strangers, from your server and in your name. So:

- **Every field that becomes a header is refused when it holds a line break**, or any other control character: the subject, each address, each name and value of `Headers`, an attachment's name and type. Refused, not cleaned: `Send` returns an error that `errors.Is` `mail.ErrInvalid`, and nothing is sent.
- **Every address is read by `net/mail` and written back by it**, never copied into the message. One field is one address: `a@example.org, b@example.org` in a `To` is refused. So is a mailbox with a space, a quote or an angle bracket in it, which `net/mail` reads and no mail server should be told.
- **`Headers` may not name a header the message already has**: a second `Bcc`, `Subject` or `Content-Type` is refused, in any case.
- **The same check runs in every transport**, the queue and the test recorder included, because all of them begin with `mail.Compose`. A letter that passes in a test is one the mail server will be handed.

A fuzz test of borgo's holds `Compose` to this: whatever it is given, the message is refused or reads back as exactly the headers and the one recipient that were asked for.

## Through a mail server: `mail.SMTP`

```go
func smtpMailer() (mail.Mailer, error) {
	server := &mail.SMTP{
		Addr:     "smtp.example.org:587",
		Username: os.Getenv("SMTP_USERNAME"),
		Password: os.Getenv("SMTP_PASSWORD"),
		From:     "Example <noreply@example.org>",
	}
	return server, server.Usable()
}
```

- **TLS is required, by STARTTLS, unless told otherwise.** A server that does not offer STARTTLS is not spoken to: a letter and a password are never sent in the clear because somebody on the way removed the offer. `Security: mail.TLS` is for a port that speaks TLS from the first byte, 465; `mail.Plain` is for a relay on this machine or a catcher on a developer's laptop, and a password is sent on it only to this machine. The certificate is checked against the server's name, TLS 1.2 at least; `TLSConfig` is for a server with a certificate authority of your own.
- **`Timeout` is the whole of one send**, thirty seconds unless set: the connection, the TLS, the server's last answer. A cancelled context ends it sooner.
- **What the server answers decides what the error is.** A `5xx` - no such mailbox, a sender it will not take - is `mail.ErrRejected`: trying again would be refused again. Anything else - the server away, a `4xx`, a timeout - is an error worth another try. Either way the server's words go through [`jobs.Scrub`](jobs.md#an-admin-page) before they are in the error: a refusal names the mailbox it refused, and the error is what a log and a dead job keep - of a mailbox, its domain is left. A provider's error body is scrubbed the same.
- **One connection per letter**, and `AUTH PLAIN`. A server that takes only `LOGIN` or OAuth is not spoken to.

`Usable()` says at boot what is wrong with the settings.

## Through a provider's API: `mail.HTTP`

A provider with an HTTP API is a `mail.Provider`: one method that turns a message into the request that provider wants. `mail.HTTP` makes the request and reads the answer, the same for all: `2xx` is sent; `408`, `425`, `429` and `5xx` are worth another try; anything else is `mail.ErrRejected`.

```go
func apiMailer() mail.Mailer {
	return &mail.HTTP{
		Provider: mail.JSON{URL: "https://api.mail-provider.example/emails", Token: os.Getenv("MAIL_API_KEY")},
		From:     "Example <noreply@example.org>",
	}
}
```

`mail.JSON` posts the letter as one JSON object with a bearer token - `from`, `to`, `cc`, `bcc`, `reply_to`, `subject`, `text`, `html`, `headers`, and `attachments` as `filename`, `content` in base64 and `content_type`. Each address is sent as it was parsed, written again - the bare address, or the quoted name and the address in angle brackets - and never as the text it came in: a comment or a name with a comma in it is two recipients to a parser that splits on commas. Several providers take that shape or one near it; check yours against its own documentation before relying on it, since borgo's tests run against a server of their own and no provider's. For one that differs, write the `Provider`:

```go
type myProvider struct{ key string }

func (p myProvider) Request(ctx context.Context, m mail.Message, e mail.Envelope) (*http.Request, error) {
	// e.Data is the whole message, composed, for a provider that takes it raw
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.mail-provider.example/raw", bytes.NewReader(e.Data))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "message/rfc822")
	req.Header.Set("Authorization", "Bearer "+p.key)
	return req, nil
}
```

The client follows no redirect - a request that carries a key is not sent wherever it is told - and gives up after fifteen seconds; `Client` replaces it. An error names the provider's host and never the address or the key.

## After the request: `mail.Queue`

A letter sent in the request makes the visitor wait for a mail server, and is lost when that server is away for a minute. `mail.Queue` is a `Mailer` that sends nothing itself: the letter becomes a [job](jobs.md), sent by the transport after the request, tried again when it fails, and dead - kept for an admin to read and retry - when it was refused for good.

```go
var letters *mail.Queued

func startMail(conn *sql.DB, queue *jobs.Queue, transport mail.Mailer) {
	// registers the kind "mail": before queue.Start, like any Register
	letters = mail.Queue(queue, conn, transport, mail.QueueOptions{})
}

func invite(ctx context.Context, conn *sql.DB, queue *jobs.Queue, inviteID int64, email string) error {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// ... the insert of the invitation, in tx ...
	if _, err := letters.SendKeyed(ctx, tx, "invite-"+strconv.FormatInt(inviteID, 10), mail.Message{
		To: []string{email}, Subject: "You are invited", Text: "…",
	}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	queue.Wake()
	return nil
}
```

- **`Send(ctx, m)`** is `Mailer`'s: the letter is enqueued on the database under a key of its own.
- **`SendKeyed(ctx, ex, key, m)`** enqueues it in a transaction of yours, so that the invitation and its letter are committed together or not at all, under a key that makes it one letter: sent again with the same key, by a retried request or a second click, it is not written, and `false` says so.
- **`SendAt(ctx, ex, key, m, at)`** is a letter [for later](jobs.md#a-job-for-later).
- **A letter no transport could send is refused when it is enqueued**, with `mail.ErrInvalid`, not left to die in the queue.
- **`mail.ErrRejected` and `mail.ErrInvalid` from the transport make the letter dead at once**; any other error is tried again: eight sends in all, a minute before the second, doubled each time up to an hour. `QueueOptions` changes the kind's name, the attempts, the waits, the timeout and how many are sent at once.

**What a letter says is in the `borgo_jobs` table until it is sent**, and thirty days more if it dies. A reset link is a key to an account: before such a letter is queued, set the queue's [`Seal` and `Open`](jobs.md#what-a-job-carries), which keep the payload unreadable in the table and in its backups. A queue without them warns in the log, once, the first time a letter is enqueued or run - not at `Queue`, since `Seal` may be set after it - and `(*Queued).Sealed()` says which it is; [package `account`](account.md#the-letter) refuses to send its letters through one that is not. The last error of a dead letter is [scrubbed](jobs.md#an-admin-page): the mailbox is cut to its domain.

For the one letter that must be on its way before the answer is - or an app with no queue - call the transport itself: it is a `Mailer` too.

## On a developer's machine: `mail.Dir`

```go
func devMailer() mail.Mailer {
	return mail.Dir{Path: ".borgo/mail", From: "dev@localhost.test"}
}
```

Nothing is sent to anybody: each letter is a file of the directory, `<time>-<random>.eml`, readable by this user alone, to open in a mail program or read as text. The blind copies, which no message names, are the file's first line, `X-Borgo-Bcc`. It refuses what the other transports refuse. Which transport an app uses is a line of its `main`, usually read from [the environment](environment.md).

## In a test: `mailtest.Recorder`

Package `github.com/LuigiDavideMicca/borgo/v2/mail/mailtest` is a `Mailer` that keeps what it is sent:

```go no-check
func TestSignupSendsAConfirmation(t *testing.T) {
	out := &mailtest.Recorder{}
	app := newApp(out) // the app is handed its Mailer

	app.signup(t, "ada@example.org")

	letter, ok := out.Last()
	if !ok || letter.To[0] != "ada@example.org" {
		t.Fatalf("no confirmation: %+v", out.Sent())
	}
	links := mailtest.Links(letter)
	// ... follow links[0], as the person would
}
```

`Sent()` is every letter, `To(address)` the ones to one address, `Last()` the latest, `Reset()` forgets them; `mailtest.Links(m)` is every address in a letter's text and HTML, in order. `Fail`, when set, is asked before each letter is kept and its error is what `Send` returns: the test of what the app does when the mail server is away. A message a transport would refuse is refused by the recorder with the same error.

## Letters as components

`mail.Renderer` is the hook for letters written as components: one method, `RenderMail(ctx, template, props)`, that returns a subject, a text and an HTML. `mail.SendTemplate(ctx, mailer, renderer, template, props, message)` renders and sends. **Nothing in borgo implements `Renderer` in this release**: it is there so that sending code can be written against it now, and the render engine's implementation - a React component drawn to HTML and to text - is one of these when it ships. Until then, an implementation over `html/template` is a dozen lines of the app's.

## What it is not

- **Not a part of the core.** The root package knows nothing of it, as it knows nothing of `jobs`.
- **Not deliverability.** SPF, DKIM and DMARC are records of your domain and settings of your server or provider; this package signs nothing. A letter from a server nobody vouches for goes to spam however well it is composed.
- **Not a provider SDK.** No webhooks for bounces and complaints, no suppression list, no templates kept at the provider. A bounce that comes back later is your provider's to tell you, at a route of yours.
- **Not a newsletter tool.** One connection per letter, no batching, no rate limit towards the server but the queue's `Concurrency`. A thousand letters at once are a thousand jobs.
- **No inline images**, no calendar invitations, no S/MIME or PGP. Attachments are files beside the letter.
- **No address verification beyond its grammar.** That an address reads as one does not mean anybody is there; that is what [confirming an address](auth-and-sessions.md#password-reset-and-confirming-an-address) is for.
