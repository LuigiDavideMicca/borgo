# Recipes

What this covers: four things borgo deliberately does not ship, each built from what it does ship — a background job, a password reset by mail, a route another origin may call, and file storage that is not the local disk. Each recipe says which parts are borgo's and which are yours.

## A background job

borgo has no scheduler. A job is a goroutine started from `main`, and the one thing it needs from the framework is to know when the process is stopping. `borgo.Serve` owns the signals and tells nobody; `borgo.ServeContext` takes a context of yours, so the job and the server can share one.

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
- **It is not a queue.** Nothing is kept between runs. Work that must survive a restart, be retried, or run once across instances belongs in [package `jobs`](jobs.md), a queue in Postgres.

## Password reset by mail

borgo has no password reset and sends no mail. What it has are the pieces a reset is built from: the hashing, the form validation and the limiter. The parts that are yours: a table of reset requests, and a way to send a message.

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

`borgo.Uploads` is two fields, `Dir` and `Types`, and five operations that all read and write files in `Dir`. There is no storage interface to implement and nothing to plug an object store into. What can be changed is where `Dir` is:

```go
// every instance mounts the same share at this path
var shared = borgo.Uploads{
	Dir:   "/data/uploads",
	Types: []string{"image/png", "image/jpeg", "application/pdf"},
}
```

A network file system or a volume attached to every instance, mounted at the same path, is the whole change: `Save`, `SaveReader`, `Serve`, `ServePreview` and `Remove` work as on one disk. The files are created `0600` in a directory created `0700`, so every instance has to run as the same user.

For an object store — S3 and the like — `Uploads` does not apply to the stored file, and the app owns what `Uploads` decided for it. Here is the list, so that nothing on it is dropped by accident:

- **What the bytes are.** `Save` sniffs the content (`http.DetectContentType`) and refuses what `Types` does not list. The client's `Content-Type` is a claim.
- **The name they live under.** A random key, never the client's file name.
- **The headers a download goes out with.** The sniffed type with `X-Content-Type-Options: nosniff`; `Content-Disposition: attachment` for everything but PNG, JPEG, GIF and WebP; `Content-Security-Policy: default-src 'none'; sandbox`; `Cache-Control: private, no-cache`. An object served straight from a bucket carries whatever was set on the object, so these go on at upload time, or the app streams the object through a handler that sets them.
- **Who may download.** Already yours with `Uploads`, and still yours: a link to a bucket is not an authorization.

One arrangement keeps the first two: let `Save` take the upload as it does now — the file it writes is `Dir/<Key>` — then copy that file to the store under the same key and `Remove` the local one. The sniffed type and the size are in the `Stored` it returned. Serving is then entirely the app's, with the headers above.

## Being found: canonical addresses, robots, a sitemap

Three things a public site owes a search engine, none of which needs anything of borgo beyond what a page and a route already are.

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

**`robots.txt`** is a file: put it in `public/`, and it is served from the root.

```text
User-agent: *
Disallow: /account
Sitemap: https://example.com/api/sitemap.xml
```

**A sitemap** that lists what is in the database is a route. Go routes live under `/api`, and a sitemap may live anywhere on the host as long as `robots.txt` names it, as the line above does: that line is what lets it list addresses outside its own directory.

```go no-check
//borgo:route GET /api/sitemap.xml
func Sitemap(w http.ResponseWriter, r *http.Request) {
	posts, err := db.PublishedPosts(r.Context())
	if err != nil {
		http.Error(w, "the sitemap could not be read", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	// the same for everybody, so a proxy may keep it for an hour
	borgo.Cache(w, time.Hour)
	fmt.Fprint(w, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`)
	for _, p := range posts {
		fmt.Fprintf(w, "<url><loc>https://example.com/blog/%s</loc><lastmod>%s</lastmod></url>",
			url.PathEscape(p.Slug), p.UpdatedAt.UTC().Format("2006-01-02"))
	}
	fmt.Fprint(w, "</urlset>")
}
```

A site whose pages are all files in `pages/` and never change between deploys can write `public/sitemap.xml` by hand, or from a script in its build, and skip the route.

## Counting visits without following anyone

borgo keeps no record of who visits. `BORGO_ACCESS_LOG=1` writes [one line per request](deploy.md#request-ids-and-logs) for whoever operates the app, with the client's address in it, and that is a tool for debugging, not for counting readers. If what you want is how many people came and to which pages, the reverse proxy is the better place, because it can cut what identifies a person before anything reaches the disk.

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

**The visitor's language** for an address without one - `/` above all - is a `middleware.ts` that runs on those addresses only, so that every page under a language stays cacheable. A choice the visitor made wins, then the visitor's country, then the browser, then the default:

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
