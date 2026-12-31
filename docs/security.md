# Security

What borgo does for you before you write a line, what it deliberately leaves to you, and how to change either. If you are the person who has to approve this framework for production, this is the page to read.

The short version: borgo ships a locked-down default posture — security headers, a strict Content-Security-Policy, CSRF on form actions *and* on browser `/api/*` mutations, signed HttpOnly session cookies, bounded request bodies and timeouts — and it stays out of policy decisions like account lockout, which routes are rate limited, and TLS, which belong to your proxy and your product. For those it gives the pieces: a limiter to put on a route, a hook that is told of every sign-in.

## Security headers

Every response on the public port leaves with four headers set, only where it does not already carry them — so you can override any of them per route. That is every response, by where it leaves and not by who wrote it: a rendered document, a static file, what an `/api/*` handler returns, and the refusals borgo writes itself — the `403` of a failed csrf check, the `413` over `BORGO_MAX_BODY`, the `414` over `BORGO_MAX_URL`, the `421` of a name no site answers under, the `503`/`504` of a render service that did not answer or has no place for one more render. One kind of answer is written before any of borgo runs, by Go's `net/http` itself, and carries none of them: the `400` of a request line or a header that is not HTTP, and the `431` of a request whose headers pass 1 MiB. They have a few bytes of plain text for a body and nothing of the app in them.

| Header | Value |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `X-Frame-Options` | `DENY` |
| `Cross-Origin-Opener-Policy` | `same-origin-allow-popups` |

With `SESSION_SECURE=1` there is a fifth, `Strict-Transport-Security: max-age=31536000`: that variable is what borgo is told about the site's scheme at startup, and a browser ignores the header over plain http anyway. It covers this host for a year and promises nothing about subdomains or the preload list — those are statements about names borgo does not know, and the proxy is where to make them; a value already on the response is left as it is.

`X-Frame-Options: DENY` means your app cannot be framed. If you deliberately embed it somewhere, replace the header (and the CSP's `frame-ancestors`) rather than dropping the whole set.

`Cross-Origin-Opener-Policy`, new in 1.1, means a page from another origin that opens yours gets no handle on its window, and yours none on the opener: `window.opener` is `null` in a page of your app that another site opened. The value is `same-origin-allow-popups` and not `same-origin` because the stricter one would also cut off the popup an OAuth sign-in opens from the page that is waiting for it; windows your own pages open keep their handle. An app that is itself meant to be opened as a popup by other sites, and to answer through `window.opener`, sets the header on that route to `unsafe-none`: a value already on the response is left as it is.

Two more headers are the operator's to set, and borgo sends neither by default:

```bash
BORGO_HSTS=0                                           # never send Strict-Transport-Security: the proxy sends its own
BORGO_HSTS=1                                           # send it though SESSION_SECURE is unset
BORGO_HSTS="max-age=63072000; includeSubDomains; preload"   # the whole value, as written
BORGO_PERMISSIONS_POLICY="camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()"
```

`BORGO_HSTS` separates the header from the cookies. Unset, it follows `SESSION_SECURE` as before. A boolean turns it off or on by itself; the header's own value — `max-age=` and a number of seconds, then `includeSubDomains` and `preload` if wanted — is sent as written, which is how to state those two once you can promise them for the names involved. Anything else refuses the boot. `BORGO_PERMISSIONS_POLICY` is sent as a `Permissions-Policy` header, as written, on every response that carries none. It has no default: which browser features an app uses is the app's to say, and a guess would turn a camera or a map off in somebody's product. Both are dropped with the rest by `BORGO_SECURITY_HEADERS=0`.

## Content-Security-Policy

The default policy, applied to HTML documents and SVG responses:

```
default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none';
form-action 'self'; img-src 'self' data: blob:; font-src 'self' data:;
style-src 'self' 'unsafe-inline'; connect-src 'self'; script-src 'self' 'nonce-…'
```

The interesting part is `script-src`. A page carries what its client components are passed, or its loader's props when it hydrates whole, in an inline `<script>`, which a strict policy would block — so borgo mints a random nonce per response, puts it on that script tag, and names it in the header. React's own streaming boundary scripts inherit the same nonce. The result is a policy with no `'unsafe-inline'` for scripts in production, without you configuring anything.

In development the policy uses `'unsafe-inline'` instead of a nonce, because the dev client and the error overlay inject scripts outside the render.

The [fonts](fonts.md) of `fonts.ts` need nothing added to it: their files and their stylesheet are the app's own, under `font-src 'self'` and `style-src 'self'`, and nothing on a page asks a font host for anything.

With [`BORGO_ASSET_ORIGIN`](cdn.md#the-files-of-the-build) set, the build's files are read from another origin, and borgo's own policy names that origin in `script-src`, `style-src`, `font-src` and `img-src` - those four and nothing else. A policy of your own in `BORGO_CSP` is used as written, with the origin put where it says `{asset-origin}`. The asset origin is a host whose files run as the app's own scripts: a hostname of its own, never one shared with other sites or open to uploads.

A [picture of another site](images.md#a-picture-from-another-site) shown through `/_image` needs nothing added: its address in the page is the app's own, and the fetch is the server's - held to the list of `images.ts`, to public addresses that are not this machine's, checked after the name is resolved and again when the connection is made, to the port the list names, to bytes that are a picture, and to a decoder that runs shut in; what one visitor and one host may cost in fetches is bounded, and no failure names the query of an address. The [images](images.md) of `images/` need nothing added either: their files are the app's own, under `img-src 'self'`, and the blurred placeholder is a `data:` URL in a `style` attribute, under `img-src data:` and the `'unsafe-inline'` of `style-src`. A policy without `data:` loses the blur, never the image. What the build publishes of a photo is its pixels: EXIF, XMP and the colour profile are dropped from every file it writes, so a phone picture's GPS position, camera and date do not leave the machine it was built on. The build refuses an image over 100 million pixels on its header, before decoding it. With runtime images on, [`/_image`](images.md#what-_image-answers) decodes pictures in production, and is closed for it: it fetches nothing from another host - a `src` is a path of `public/` or `images/` or a key of the app's store, so no URL turns it into a proxy into the app's network - answers only the widths and formats `images.ts` lists, refuses a picture over its pixel limit from its header, before a pixel is decoded, treats a decoder's panic as a refusal, follows no link, runs a bounded number of decodes at a time, and writes pictures that carry none of the original's metadata. A key of the store is shown only to whom `ImageAccess.Allow` says, on every request.

### Your own scripts in index.html

Every `<script>` tag of `index.html` carries the response's nonce too, inline or with a `src`, so a script of your own works under the default policy without `'unsafe-inline'` - the classic one sets a theme before the first paint:

```html
<head>
  <script>document.documentElement.dataset.theme = localStorage.theme ?? "light"</script>
</head>
```

The page is served as `<script nonce="…">`, with the value the `Content-Security-Policy` header names, fresh for each response. Because the client entry carries it as well, a stricter policy of your own, `BORGO_CSP="script-src {nonce} 'strict-dynamic'; …"`, loads the app too. The tags are found as markup: a `<script>` inside a comment, or inside the text of another script, a `<title>`, a `<style>` or a `<textarea>`, is not a tag and is left alone. A tag that already names a `nonce` keeps it and gets none - borgo cannot know what you meant by it, and a fixed value is refused by the policy anyway. With no nonce to give - in development, with `BORGO_CSP=0`, or with `BORGO_SECURITY_HEADERS=0` - the file is served as it was written.

The [client entries](client-entries.md) of `client/` - a Vue, Solid or Svelte widget - take the nonce the same way: each is written into the head as `<script type="module" src="/assets/…" nonce="…">`, with a `modulepreload` for its chunks under the same nonce, only on the pages that ask for it. They need nothing added to the policy, and get no `'unsafe-eval'`: a bundle that calls `eval` or `new Function` is named by the build, and Vue's run-time template compiler is unsupported for that reason. Their bundle strips nothing, so the build refuses an entry whose imports reach a page, `middleware.ts`, `api/` or borgo's server modules, and a `define` of `client.config.ts` that names a value of the environment.

An [island of another framework](adapter-islands.md#on-the-server) is drawn by that framework's renderer, which does the escaping. Its scripts carry the nonce and its styles are files of the build, so it needs nothing added either. Its props are data on both sides: a key or an object that the framework would read as its own is [not given to it](adapter-islands.md#an-island). On a page that does not hydrate, which islands there are and with what props is said once, at the end of the document, and a marker holds an id alone: one copied into a comment starts nothing of its own choice. That goes for React's islands too. Leave `<script>` and `data-borgo-*` out of what a sanitiser lets through all the same: a page in which visitors' HTML poses as borgo's mounts no island, and says so in the console.

### CSP on cached pages

A [cached page](pages-and-routing.md#cached-pages) is one render served many times, and a nonce shared across responses is no nonce at all — anyone can read it off the page and inject a script that names it, which is exactly what the header exists to block. `borgo export` refuses a nonce for that reason: a file cannot change. A live server can, so it re-mints instead: the cached copy keeps the nonce its render produced as a substitution key — a value that never ships, not even on the first response — and every replay swaps a fresh one into the body and the `Content-Security-Policy` header together. Each response a cached page produces therefore carries a nonce as unpredictable as a fresh render's, and a page nonced by anything other than borgo's own render is refused from the cache rather than guessed at. The scripts of `index.html` are part of the render and take the fresh nonce with the rest.

A CDN cannot re-mint, so a copy that [`BORGO_CDN`](cdn.md#the-csp-of-a-page-a-cdn-keeps) lets a CDN keep allows its inline scripts by their `'sha256-…'` hashes instead of a nonce: the copy cannot change without a new render, so the hashes allow what the nonce allowed and nothing injected afterwards. Where that trade is not exact - a policy of your own, `'strict-dynamic'`, a nonced script of a third-party host - the page is not given to the CDN at all.

### CSP on an exported site

`borgo export` renders with no policy, so its files carry no nonce at all - not on the props script of a hydrated page, and not on the scripts of `index.html`. A static host sends whatever header you configure there, and a policy of `script-src 'self'` blocks every inline script, the props included, so the pages do not hydrate. Allow them by hash - `'sha256-…'` of each inline script's text, which for the props differs per page - or with `'unsafe-inline'`, or keep the scripts of `index.html` in files under `public/`. A nonce is not an answer here: one written into a file is the same for every visitor, and a value anyone can read off the page allows whatever they inject.

`style-src` keeps `'unsafe-inline'` in both modes: React writes inline styles, and so does almost every component library.

### Changing the policy

```bash
BORGO_CSP=0                      # no CSP header at all, other headers stay
BORGO_CSP="default-src 'self'; script-src 'self' {nonce} https://plausible.io"
BORGO_SECURITY_HEADERS=0         # drop the CSP and every header of the section above
```

A custom policy is used verbatim, with `{nonce}` replaced per request by ` 'nonce-<random>'`. Keep `{nonce}` in your `script-src` unless you also add `'unsafe-inline'` — without either, your own pages will not hydrate. Adding a third-party script is the common case:

```bash
BORGO_CSP="default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob: https://cdn.example.com; font-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.example.com; script-src 'self' {nonce}"
```

### A page's own sources

A page that embeds another site - a booking widget, a map, a video - needs sources no other page of the app needs. Widening `BORGO_CSP` for that one page widens it for every page; a page exports what it adds instead, and only its own documents get it. Both pages below are [server pages](pages-and-routing.md#server-pages), and the export is the same on one that hydrates:

```tsx
// pages/contact.tsx
import { defineCsp } from "borgo-framework";

export const csp = defineCsp({
  "frame-src": ["https://app.cal.com"],
  "script-src": ["https://app.cal.com"],
  "connect-src": ["https://app.cal.com"],
});

export const hydrate = false;

export default function Contact() {
  return <iframe title="Book a call" src="https://app.cal.com/acme/intro" />;
}
```

The documents of `/contact` are served with `frame-src 'self' https://app.cal.com` and with `https://app.cal.com` after the sources `script-src` and `connect-src` already had; `/` and every other page keep the policy they had, and a frame of Cal.com put on one of them is refused by the browser. A `csp` export on a `_layout.tsx` is added to every page under it, and a page under it adds its own: each directive gets every source any of them names, once.

**How the sources are added.** A directive the policy names gets them after its own, the nonce included, so the page loses nothing it had. A directive it does not name starts from the one the browser would have used in its place - `frame-src` from `child-src`, then `default-src`; `worker-src` from `child-src`, `script-src`, then `default-src`; the others from `default-src` - so `frame-src` above is `'self' https://app.cal.com`, not `https://app.cal.com` alone. A directive with nothing to fall back to, `form-action` in a policy without it, allows everything already and is left so. A `'none'` of the policy's own gives way to the sources added - a `frame-src 'none'` in `BORGO_CSP` is opened for the page that adds a frame source, by design: the page's word is the narrower one, and a page's own `["'none'"]`, written alone, sets the directive to `'none'` for its documents, whatever a layout above it added. With `BORGO_CSP` set, the sources go into that policy by the same rule, with or without a `{nonce}`; with `BORGO_CSP=0` or `BORGO_SECURITY_HEADERS=0` there is no policy, and a page does not bring one back.

**What a page may add.** The directives `connect-src`, `font-src`, `form-action`, `frame-src`, `img-src`, `manifest-src`, `media-src`, `script-src`, `style-src` and `worker-src`. Their sources are `'self'`, an `https://` origin - `https://app.cal.com`, with a port or a path if it needs one - a `wss://` origin in `connect-src`, and a `'sha256-…'`, `'sha384-…'` or `'sha512-…'` hash in `script-src` and `style-src`. A hash is left out of a directive whose policy already allows every inline script or style with `'unsafe-inline'` - the default `style-src`, and `script-src` under `borgo dev` - since a browser that sees a hash there switches `'unsafe-inline'` off, and the page would lose every `style=""` it has, the `color-scheme` of [theme.ts](theme.md) on `<html>` included. `http://` and `ws://` are taken for `localhost`, `127.0.0.1` and `[::1]` only, and only under `borgo dev`, where a widget on another local port is how an embed is tried: a build and a production boot refuse them, since there they name the visitor's own machine. A source is visible ASCII and nothing else - a header carries no other byte, and one that could not be written would answer every render of the page with a `500` - and the boot also asks the runtime whether the policy a page makes can be written onto a response. A mistake is refused where `defineCsp` is called, again when the app builds, naming the file, and again when the server boots, before a port is bound:

- `default-src`, `base-uri`, `object-src`, `frame-ancestors`, `child-src`, `sandbox`, `upgrade-insecure-requests` and the reporting directives are the site's, set in `BORGO_CSP`.
- `'unsafe-inline'`, `'unsafe-eval'`, `'unsafe-hashes'`, `'strict-dynamic'` and `'wasm-unsafe-eval'` loosen the policy for every script or style of the document, not for one embed, and a `'nonce-…'` is borgo's to mint per response. There is no flag to allow them for a page: a site that needs one sets it for the site in `BORGO_CSP`, where it is in plain view.
- A wildcard, `*` or `https://*.cal.com`, and a scheme alone - `https:`, `data:`, `blob:` - allow addresses nobody named; `data:` in `script-src` runs any text as code. Write each origin out.
- An `http://` origin of anything but loopback, an ip address that is not loopback, a host name that is not ASCII (write an IDN in its `xn--` form), and anything with a space, a quote, a comma or a semicolon in it.

**An embed that writes its own `<script>`.** Cal.com's booking embed is the usual shape: a few lines of the page's own - a queue that buffers calls - write `<script src="https://app.cal.com/embed/embed.js">` into the head, and that script draws the booking frame. Under borgo's policy that script carries no nonce, and does not need one: `script-src` allows by nonce *and* by origin, so the origin the page adds is what lets it load, and nothing else the page did not name. What the embed does next is inside the same policy: the frame is `frame-src`, the stylesheet it writes into the head is `style-src`, whose `'unsafe-inline'` the default keeps, and the `<script type="text/markdown">` it adds is data, which no policy runs. The page's whole `csp` is the embed's origins, written out - `cal.eu` sends the booking frame on to `app.eu.cal.com`, and a frame's redirect is checked against `frame-src` at each hop:

```tsx
import { defineCsp } from "borgo-framework";

export const csp = defineCsp({
  "script-src": ["https://app.cal.com"],
  "frame-src": ["https://cal.eu", "https://app.eu.cal.com"],
  "connect-src": ["https://app.cal.com", "https://cal.eu"],
  "font-src": ["https://cal.com"],
});

export const hydrate = false; // the embed's own script is a client entry, or a tag of index.html

export default function Contact() {
  return <div id="cal" />;
}
```

`'strict-dynamic'` is not needed for it, and stays the site's to set in `BORGO_CSP` rather than a page's: it trusts every script a trusted script writes, from any origin, and turns the origins of `script-src` off - a page that adds it allows more than the embed it names, and a CDN cannot keep it ([the CSP of a page a CDN keeps](cdn.md#the-csp-of-a-page-a-cdn-keeps)). An embed whose own script writes further scripts of further origins - a tag manager - is the case for it, and for a policy of the site's. `e2e/i18n-detect.e2e.ts` loads an embed that behaves as Cal's does under this policy and fails on any violation the browser reports.

**A policy is a document's.** A browser keeps the policy a document was served under for as long as the document lives, and a client navigation keeps the document. So the runtime compares the page it is going to with the page the document was served for: when the two add different sources - into a page with an embed, out of one, or between two with different embeds - it hands the address to the browser, which loads the page whole with its own policy. Between pages that add the same, or nothing, navigation stays client-side as before. The props of such a page say what it adds, as `csp` beside `props`, and its document carries the same line as `window.__BORGO_CSP__`; a page that adds nothing carries neither, and is served byte for byte as before.

**Where it is written.** The render service writes the page's policy into the `Content-Security-Policy` of its documents, its `_404.tsx` and `_500.tsx` included, and the front leaves a policy a response already has. A [cached page](pages-and-routing.md#cached-pages) is stored with its header, and every replay swaps a fresh nonce into it as for any other page. A copy kept on disk under `BORGO_CACHE_DIR` is keyed to the build and, from 1.4, to `BORGO_CSP`, `BORGO_SECURITY_HEADERS` and `BORGO_ASSET_ORIGIN`: a restart that changes one of them renders the pages again instead of serving them under the policy they were stored with. A page a [CDN keeps](cdn.md) trades its nonce for hashes as any other does, and keeps the sources it added beside them; a nonced script fetched from an origin the page added - not the app's or the asset origin - keeps the page off the CDN, since the hashes cannot vouch for it. The `csp` export is stripped from client bundles. `borgo export` renders with no policy at all, [as above](#csp-on-an-exported-site): the static host's header is the one to widen, on the page's path alone if it can.

## CSRF protection

One double-submit token, echoed back in two different places — because the two request shapes borgo serves have nothing in common. There is a single `borgo_csrf` cookie, and from 1.2 it is issued to a browser that has a use for it, not to every visitor of every page: with a document that renders a `<CsrfField />`, to a browser that holds a session, and by the browser itself the first time `apiFetch` or `api()` makes an unsafe call or a form is reached by a client navigation. A site of pages nobody posts from sets no cookie at all. A page with `revalidate`, whose copy is shared, carries none either: a token frozen into a copy served to everyone would match nobody's cookie. This is the whole scope of what is then demanded back:

| Request | What must echo the token | Who attaches it |
| --- | --- | --- |
| `POST` to a page route (a form action) | the `__borgo_csrf` field of the form body | `<CsrfField />` |
| `POST`, `PUT`, `PATCH` or `DELETE` to an `/api/*` route | the `X-CSRF-Token` request header | `apiFetch` |
| `GET`, `HEAD`, `OPTIONS` — anywhere | nothing. Safe methods are never checked | — |

Before the token check there is another, which needs no cookie: [a form posted from another origin is refused](#a-form-from-another-origin) on what the browser itself says about who posted it.

Both checks run **before** your code does. The `/api` one reads no body at all: it compares a cookie with a header, and a rejected call never reaches your handler. The form one has to read the body, since the token is a field of it — after the `BORGO_MAX_BODY` cap has been applied — and a rejected form never reaches its action. Both answer `403`.

### Form actions

Every form that posts to a page holds the token in a field, whether the browser sends it, as here on a server page, or a client component does:

```tsx
import { CsrfField } from "borgo-framework";

export const hydrate = false;

export default function NewPost() {
  return (
    <form method="post">
      <CsrfField />
      <input name="title" placeholder="Title" />
      <button>Publish</button>
    </form>
  );
}
```

A cross-site form cannot read the cookie, so it cannot produce the field.

### `/api/*` routes

A header rather than a body field, and that is not a lesser mechanism — on this path it is the stronger one. An `/api` body is JSON and has no hidden input to carry an echo; meanwhile the one request shape a browser will send cross-origin with no preflight is a *simple* form `POST`, and a form cannot set a custom header **at all**. A cross-site `fetch` that sets one is preflighted, and borgo approves no CORS, so the preflight is where it stops.

Calls you write by hand in the browser, in a client component or on a page that hydrates, go through `apiFetch`, which is `fetch` with the token attached on unsafe methods:

```ts
import { apiFetch } from "borgo-framework";

async function remove(noteId: number) {
  await apiFetch(`/api/notes/${noteId}`, { method: "DELETE" });
}

async function logout() {
  await apiFetch("/api/logout", { method: "POST" });
}
```

Everything else about it is `fetch`: same arguments, same return, safe methods passed straight through. The check is on under `borgo dev` as it is in production (since 2.0; in 1.x a bare `fetch` worked through all of development and met the check on the first deploy). A plain `fetch("/api/x", { method: "POST" })` from a page in a browser holding the cookie answers `403` — that is the check doing its job, and swapping the call for `apiFetch` is the fix. Under `borgo dev` the `403` says so itself: after `invalid csrf token` it names the request and which of the two it is, a form posted with no `<CsrfField />` or a call not sent through `apiFetch`. In production the answer is those three words alone. If you would rather roll it yourself, `csrfCookieValue(document.cookie)` reads the token and `CSRF_HEADER` is the header name.

**Server components, loaders and actions need none of this.** Their `api` client and `apiUrl` address the api's internal listener — loopback, behind the key minted for this boot — and the header check guards the public port, not that listener, so a server-side `api("POST /api/login", …)` is not checked here and cannot start failing because of it. The form action that called it already passed the field check on the way in.

**What you get for free when you write your own `POST /api/…`:** a Go handler mounted at an `/api` route is covered the moment a browser calls it, with no annotation and no per-route wiring — the check sits on the public port, not on the handler. The obligation that remains is the browser side: use `apiFetch`.

### A form from another origin

The token protects a browser that holds one. A visitor who has only read pages without forms holds none, and before 1.2 would have been issued one anyway, for this case alone: a page on another site posting a sign-in form through their browser, to sign them into an account that is not theirs.

That case is closed without a cookie. A browser states who made a request in headers no page can set or change: `Sec-Fetch-Site`, sent over https and to `localhost`, and `Origin`, sent with every cross-origin post. borgo reads them on page routes and on `/api` before it looks for a token:

- `Sec-Fetch-Site: same-origin` or `none`: the page's own form, or an address typed in. Passed on to the token check.
- `Sec-Fetch-Site` with any other value, `cross-site` and `same-site` (a sibling subdomain) alike: refused with `403`.
- No `Sec-Fetch-Site`, as over plain http: the `Origin` must be the host that was asked for, or the request is refused. `Origin: null`, which a sandboxed frame sends, is refused.
- The same host over plain `http`, posting to the site over `https`: refused. Anyone on the network can write that page.
- Neither header: not a browser, and nothing is concluded. `curl` and a server-to-server caller are untouched.

What is left open is narrow and worth knowing: a browser old enough to send neither header with a form post (no current browser does) is not told apart from `curl`, so a visitor using such a browser who holds no token is covered by `SameSite=Lax` alone, which does not stop a sibling subdomain. A form with a `<CsrfField />` is not in that case: the page that showed it issued the token.

On `/api` this applies to what a form can send without a preflight, a `POST` of `multipart/form-data`, `application/x-www-form-urlencoded`, `text/plain` or no type; a JSON call from another origin is the preflight's to refuse, as before. On a page route it applies to every post.

A form on a page route still needs its `<CsrfField />`. Without one it works for a visitor who holds neither a token nor a session, and is refused from the moment they hold either, which is easy to miss in a test that never signs in.

One consequence to know: a third party that answers by having the browser post a form to you, an identity provider's `form_post` or a payment page's return, is a form from another origin. Have the third party return with a `GET` instead, or receive its post on [a route other sites may post to](#a-route-other-sites-may-post-to); `BORGO_CSRF=0` switches off this check together with the token's, for every route.

### A route other sites may post to

New in 1.6. `borgo.HandleCrossSite("POST /api/paid", paid)` registers one route that takes a form from any site - or, on the handler, `//borgo:route POST /api/paid cross-site`. The check above lets that route through, and every other route is guarded as before, one whose path a cross-site wildcard would also match included.

What the check protects is the authority a browser lends a request without being asked, so a route that gives up the check gives up that authority. **The request reaches your code with no cookies**: they are taken off before `api/middleware.go` and the handler, `borgo.GetSession` answers that there is nobody, and so does everything built on it, a session a middleware set with `WithSession` included. Body limits, [`borgo.Limit`](#rate-limiting-a-route-borgolimit), the access log and the metrics are every route's.

- **Believe what the body proves**, a signature or an id you look up at the third party. Who sent it proves nothing.
- **Do not set a session there.** Any site can post to it, so somebody else's answer can be posted into a visitor's browser. Keep what was proved under a random token, send the browser on with a `303` to a `GET` of yours - where its cookies are - and finish there. [`borgo/saml`](auth-and-sessions.md#signing-in-through-a-saml-provider-borgosaml) is built that way.
- **It is a POST's**: any other method panics at registration, or stops borgogen. So does a cross-site route borgogen sees refusing without a session, since it would refuse everybody.

### What arms the check, and what stays untouched

Both halves arm on **presence of the `borgo_csrf` cookie**, not on a live session. If the check only applied to authenticated requests, an attacker could cross-post to a login route with their own credentials and silently log the victim *into the attacker's account*, where everything the victim then types belongs to someone else. Covering anonymous requests closes that. (The form-action check additionally arms on a `borgo_session` cookie. The `/api` check does so only for a `POST` whose body a plain HTML form can send - `multipart/form-data`, `application/x-www-form-urlencoded`, `text/plain` or no type at all - because a browser keeps the session cookie after the `borgo_csrf` one has ended with its session, and a form posted from a sibling subdomain reaches a `borgo.BindMultipart` route. A mobile app holding a session cookie and sending JSON is unaffected. A page served from the shared cache mints no token, so a browser in that state gets its own render of it, which does.)

Clients that carry neither cookie — `curl`, a mobile app, a server-to-server caller — are **unaffected on both paths**, and one that holds only a session is unaffected on `/api` as long as it posts JSON. Nothing arms for them, so nothing 403s. That is deliberate: a check that armed on cookie-less callers would break every non-browser client of your API on the day you turned it on.

**Over https both cookies are `__Host-`**: `__Host-borgo_session` and `__Host-borgo_csrf`, from 2.0. A browser takes that name only with `Secure`, `Path=/` and no `Domain`, so a page of a sibling subdomain cannot set one beside or before yours. "Over https" is wherever borgo sets `Secure`: `SESSION_SECURE`, an https `BORGO_ORIGIN`, borgo's own TLS, a [tenant's](tenancy.md) https origin. On `http://localhost`, and wherever `Secure` is off, the names are `borgo_session` and `borgo_csrf`. Beside a `__Host-` cookie the bare one is not looked at; without one it is still read until 3.0, for who was signed in before the [upgrade](upgrading.md), and never for a tenant served over https. What borgo sets now is signed for the name it is under, so a new session is none under the old name.

Conflicting duplicate `borgo_csrf` cookies read as **no token**, and the request is refused rather than waved through — see [duplicate cookies](#duplicate-cookies-are-treated-as-no-cookie). The check still *runs*: an attacker who can plant a duplicate must not be able to switch the check off by making the browser look token-less.

```bash
BORGO_CSRF=0    # disable both (do not do this in production)
BORGO_CSRF=1    # on, which is also what unset means - under borgo dev too, since 2.0
```

### BREACH: the token in a compressed page

A page is gzip-compressed, and a page may reflect what its address asked for - a `?next=` written into a sign-in form. Then the size of the compressed response says how much of the reflected text matched something else in it, and an attacker who can watch the encrypted traffic and make the victim's browser ask for many addresses can learn a secret in the page one character at a time. Since 1.5.0 the token `<CsrfField />` renders is **masked**: a fresh random pad XORed with the token, sent beside it, so the field is a different string in every response and unmasks to the same token. The check accepts the masked form and the token as it is: a field written by a script, a page rendered before 1.5.0 and still open in a tab, and `apiFetch`'s header - which reads the cookie and never passes through a compressed response - all pass as before. The cookie set at the end of a streamed document is written masked too, and unmasked by its own script. Nothing to change in an app; a test that compared the field with the cookie compares what it unmasks to.

### What this is actually defending against

Worth being precise, because the token is not the only thing holding this line. `SameSite=Lax` on both cookies already stops the classic cross-*site* `POST`: a form on `evil.com` aimed at your app is sent without your cookies, so it is anonymous, and the token cookie is not there to arm anything.

The token is for the attacker `SameSite` says nothing about: a **same-site, cross-origin** one — a sibling subdomain you do not control, a stored XSS on another host of the same registrable domain, anything at `blog.example.com` shooting at `example.com`. The browser sends every cookie to that attacker's requests. They still cannot read the host-only `borgo_csrf` cookie, and they still cannot set a custom header cross-origin without a CORS approval borgo does not grant. That is the gap the double-submit closes, on both paths.

A second layer sits behind the `/api` one and is worth knowing about: `borgo.Bind` requires `Content-Type: application/json` and rejects anything else — including a request with no `Content-Type` at all, which matters because an empty-type `Blob` is a CORS-safelisted body that earns no preflight. So a handler that calls `Bind` was never reachable by a cross-site simple form post in the first place. A handler that does *not* call `Bind` — a body-less `POST /api/logout`, say — had nothing, which is exactly why the check above is on the public port and not in `Bind`. See [the typed bridge](typed-bridge.md) for what `Bind` accepts.

### An app with no pages

The check runs where pages render, under `borgo start` and `borgo dev`. An api-only app - Go serving alone, with no render service behind it - runs **no CSRF check**: nothing there mints the token, so demanding it back would refuse every unsafe request instead of protecting one. What still holds is the rest of this section: `SameSite=Lax` keeps the session cookie off a cross-*site* post, and `Bind` refuses anything but JSON. What does not is the same-site, cross-origin case: a form on a sibling subdomain can post to a handler that does not call `Bind` - a body-less `POST`, a `BindMultipart` upload - and the browser sends the session cookie with it.

An app whose callers send a bearer token has nothing to add: no browser attaches that token on its own. One that signs a browser in with the session cookie asks every unsafe request for a header a form cannot send, in `api/middleware.go`, and has its client send it:

```go
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			if r.Header.Get("X-Requested-With") == "" {
				http.Error(w, "missing X-Requested-With", http.StatusForbidden)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
```

Its value does not matter, only that the request carries it: another origin cannot add a header of its own without a CORS approval, and borgo gives none. An app that adds CORS for a front end on another origin approves that origin by name, never whatever `Origin` a request carries - an approval echoed back to anyone hands them this header too.

## Cookies and sessions

Session cookies are signed with HMAC-SHA256 over a payload that includes the expiry, so neither the data nor its lifetime can be edited by the holder. Attributes:

| Attribute | Value |
| --- | --- |
| `HttpOnly` | always — JavaScript cannot read the session |
| `SameSite` | `Lax` |
| `Path` | `/` |
| `Secure` | when `SESSION_SECURE` is `1`/`true` |

Set `SESSION_SECURE=1` in production. Unset, it follows the origin the app declares: on when `BORGO_ORIGIN` is https and the app is not under `borgo dev`, off otherwise, so that `http://localhost` works (before 1.4.2 unset was always off, and an operator who forgot it issued a session cookie a browser sends back over plain http). A value that is neither a true nor a false spelling is refused at startup rather than read as "not secure" — that check used to be `== "1"`, which meant `SESSION_SECURE=true` silently issued a cookie the browser would send back over plain http.

`SESSION_SECRET` is treated differently depending on how it is wrong, because the two cases fail in opposite directions.

**Absent refuses the start of an app that uses sessions.** Since 2.0, where `api/` uses a session — `SetSession`, `GetSession`, `Authed`, `Auth`, `Signup`, `CheckSession`, or the `oidc`, `saml` and `ldap` modules — the generated mounting declares it (`borgo.UsesSessions`) and a production boot with no key is an error that names the variable and the place; `borgo dev` warns with the same words and runs. An app with no sessions is a legitimate app and boots without a key. Whatever the boot could not see fails per request and closed — `SetSession` returns `ErrNoSessionSecret`, and borgo refuses to *verify* a session too, so a deployment that loses the variable logs everyone out rather than letting anyone in.

**Shorter than 32 bytes refuses to boot.** A short key is not a weaker secret, it is a searchable one: the security of the cookie rests on nobody being able to produce its HMAC, and a handful of bytes can be exhausted offline from a single captured cookie. Setting one is a deliberate act with a wrong value, so borgo treats it like any other malformed environment variable and stops, naming the length it got and the length it needs. Everywhere else in the framework a secret under the floor is indistinguishable from no secret at all.

What the boot cannot see is a session written outside `api/`, in another package of the app: borgogen reads `api/` only. There the *absent* case keeps the shape it had in 1.x, and you should know it: `/healthz` stays green, every page that does not touch a session keeps working, and `SetSession` returns `ErrNoSessionSecret`, which `LoginHandler` and `RegisterHandler` answer as a `500` with `{"error":"session write failed"}`, with one line logged at that first session request. One call before `Serve` closes it: `borgo.UsesSessions("auth/login.go: SetSession")`.

Generate one properly:

```bash
openssl rand -base64 48
```

Replacing the key does not have to sign anybody out: `SESSION_SECRET_PREVIOUS` lists the keys that signed before, which still verify and never sign. [Rotating the session key](deploy.md#rotating-the-session-key) is the procedure, and it says when to skip the list — a key that leaked.

### Duplicate cookies are treated as no cookie

If a request carries two valid `borgo_session` cookies - with the same value or not - borgo behaves as if there were none. Two `borgo_csrf` cookies with different values are none as well, and Go, the render service and the browser runtime all agree on it.

This defends against **cookie tossing**. A cookie on a sibling subdomain (`blog.example.com`, or anything an attacker gets to run on your domain) can be set with `Domain=.example.com`, and the browser will then send *two* cookies with the same name. The order is not something you control — it depends on path length and creation time, both attacker-influenceable — so "take the first one" meant an attacker could decide which session or which CSRF token your server read. Refusing to guess is the only safe answer.

## Request limits and timeouts

| Limit | Default | Override |
| --- | --- | --- |
| JSON body decoded by `borgo.Bind` | 1 MB | `borgo.BindMax[T](r, bytes)` per route |
| Request body read on the public port | 32 MB | `BORGO_MAX_BODY` (bytes, `0` for no limit) |
| Waiting for the render service's response headers | 30 s | `BORGO_RENDER_TIMEOUT` (duration, `0` disables) |
| Reading a client's request headers | 5 s | `BORGO_READ_HEADER_TIMEOUT` |
| Idle keep-alive connection | 2 m | `BORGO_IDLE_TIMEOUT` (duration; malformed is refused before the port binds — `borgo.Serve` exits naming the variable, `ServeContext` returns the error) |
| A request body without progress (less than a KiB), a response without a write | 60 s on the public port | `BORGO_READ_TIMEOUT`, `BORGO_WRITE_TIMEOUT` (duration, `0` disables) |
| The request target - the path and the query, as sent | 8 KiB | `BORGO_MAX_URL` (bytes, `0` for no limit; past it the answer is `414`, before anything is keyed, logged or rendered) |
| A request's headers, all of them | 1 MiB on a plain public port, 64 KiB on a port where the front serves TLS itself, HTTP/1.1 and HTTP/2's header list alike (Go's own `431`); 16 KiB for a request that goes on to the render service (borgo's `431`) | not configurable |
| Requests the render service is asked at once | 64, and as many again waiting at most a second | `BORGO_MAX_RENDERS` (a whole number, `0` for no limit; past it and its queue the answer is `503` with `Retry-After`) |
| Requests a client has hung up on whose loaders or `api()` calls still run | 24 in each render process, each counted for 30 s at most from its beginning | follows `BORGO_MAX_RENDERS` (a quarter and eight more) and `BORGO_RENDER_TIMEOUT`; at 24 that client's next page waits a second for one to be over, then `503` with `Retry-After`; no other client is counted |
| Kept components drawn at once for their copies, which goes on when the visitor has left | 64 in each render process, 24 of them for one client | follows `BORGO_MAX_RENDERS` (past them and [their line](kept-components.md#limits) a component is drawn inside the request that wants it, and counted with it) |
| Places among those that one client's unfinished bodies over 64 KiB hold | a quarter, at least 1 | follows `BORGO_MAX_RENDERS` (the next waits a second, then `429` with `Retry-After`) |
| What the page cache keeps in memory | 64 MiB and 512 copies, 16 copies of one page's queries | `BORGO_CACHE_BYTES` (bytes, `0` for no limit on the bytes) |
| Requests with a body one client address has in flight | 64 | `BORGO_MAX_BODIES_PER_CLIENT` (`0` for no limit; the next is answered `429` before its body is read) |
| Event streams and websockets one client address holds | 1000 (200 before 1.5.0) | `BORGO_MAX_CONNECTIONS_PER_CLIENT` (`0` for no limit; the next is answered `429`) |
| Websocket handshakes one client address opens in a minute | 1200 | `BORGO_WS_HANDSHAKES_PER_CLIENT` (`0` for no limit; the next is answered `429` before any topic is judged) |
| Websocket handshakes one session opens in a minute | 120 | `BORGO_WS_HANDSHAKES_PER_SESSION` (`0` for no limit) |
| Events kept for the topics `borgo.Keep` names, in the process | 64 MiB and 10,000 topics; 1 MiB a topic | `BORGO_REALTIME_KEEP_BYTES`, `BORGO_REALTIME_KEEP_TOPICS` (`0` for no bound), `KeepOptions.Bytes` |
| What one handshake is replayed of kept topics, whatever it asks | 2 MiB and 8192 events | not configurable: half of what a socket may have unread |
| Lines a refused `/ws` handshake writes to the log | one a client in 10 s, 10 a second in all, 300 characters each | not configurable; the rest are counted in `borgo_ws_refusals_unlogged_total` |
| Text with a NUL character (U+0000) in a bound body | refused, `400` naming the field | not configurable: a binary value goes in a `[]byte` (base64) or a `json.RawMessage` |
| Waiting for a database connection | as long as the request's context | [`borgo.PoolConn`](database.md#a-pool-that-runs-dry) per handler, or `BORGO_HANDLER_TIMEOUT` for all of them |
| Wrong tokens one address may send `/metrics` | 10 a minute | not configurable |
| The render service not answering its probe | for ever | `BORGO_RENDER_DOWN_EXIT` (a duration of ten seconds or more; the front exits) |
| Api requests served at once | 1024 | `BORGO_MAX_INFLIGHT` (a whole number; the next request is answered `503`) |
| An api handler, from its first line to its last | no limit | `BORGO_HANDLER_TIMEOUT` (duration; the request's context is cancelled) |
| Requests one client makes to one route | no limit | `borgo.Limit(most, per, key)` around the handler |

Over the `Bind` cap the client gets a `413`; a missing or non-JSON `Content-Type` gets a `415`. Both come from `borgo.BindError`. Over `BORGO_MAX_BODY` the read of an `/api` body fails: the front counts the bytes as your handler reads them, and the read that passes the limit returns an error — `Bind` hands it to `BindError`, which answers the same `413`, a handler that reads the body itself gets the error from `Read`, and one that reads nothing is not stopped. The count is of bytes as they arrive — a body with no `Content-Length`, chunked, is cut at the same byte as one that declared its size, so the declaration is not what the limit reads. The render service applies the same number to the one body it reads itself, a form action's, and answers its own `413` before the action runs.

The read and write deadlines are not limits on the whole exchange. net/http's own are, and any value for those would eventually kill a legitimate stream or a slow upload - so borgo moves each deadline forward whenever the exchange makes progress: a read of the body moves the read deadline, a write of the response moves the write deadline. A peer that stays silent for a minute is cut; one that keeps sending or keeps reading never is. An event stream clears its write deadline at its first byte and keeps its own, and `borgo.SSE` bounds each of its writes at 10 seconds.

The deadlines a client meets are all on the public port, which is Go's, and they are separate numbers by construction: `BORGO_READ_HEADER_TIMEOUT` and `BORGO_READ_TIMEOUT` bound what a client sends, `BORGO_WRITE_TIMEOUT` what the server writes. Setting a read deadline therefore cannot cut a stream, and that is the whole reason this section is now a few paragraphs instead of a page.

**What the write deadline does not bound: a download.** `BORGO_WRITE_TIMEOUT` is how long one write may wait, not how long a response may take, and a reader that keeps taking bytes is never cut - that is the promise, and these are its numbers, so an operator knows them:

- **The lowest rate that is never cut is one piece of 32 KiB per write timeout**: 546 bytes a second at the default of 60 s. A file is sent in pieces of 32 KiB, a copied response in writes of up to 32 KiB, and each must be taken within one timeout. On Linux, for a file sent by the kernel, that is exact since 2.0 (in 1.x such a reader was cut near 14 KiB/s, because the kernel wakes a waiting writer late); a piece there is given up one tick after its timeout at the latest. The tick is a sixteenth of the write timeout, never less than 10 ms and never more than a quarter second - so more than a sixteenth for a write timeout under 160 ms. The kernel sends a file on plain HTTP/1.1 over TCP when the response declares its length: a file sent with no `Content-Length` - one a handler set `Content-Encoding` on before `http.ServeContent`, for one - is chunked and copied through buffers like any other response, and has the whole timeout per write and no tick. Over TLS, which is the common path with the certificate at the front, the number that holds on Linux is probably the 1.x one, near 14 KiB/s: a blocked write waits for the same late wake, and nothing is offered again there. That was not measured.
- **There is no bound on the total time.** A client that reads 64 MiB at that rate holds one connection, one goroutine, an open file and up to a send queue of kernel memory (megabytes) for 34 hours, and may ask again on the same connection. What limits it is what limits any connection: how many one address may hold, at the proxy or the firewall in front. borgo counts requests with a body per client (`BORGO_MAX_BODIES_PER_CLIENT`), not downloads.
- **A download that waits costs one wake a tick** on that Linux path: the piece is offered to the kernel again every sixteenth of the write timeout - 4 times a second at the default, never more than 100 - for at most one timeout and one tick. Measured on one connection only (7 ms of CPU in 4 s); not measured with hundreds at once.
- Over TLS, over HTTP/2 and on a unix socket nothing is offered again: a write deadline that ends there ends the response, so a write has the whole timeout and no shorter one.
- **A write that fails ends the response.** The first failure - a piece given up at its timeout, a client gone, a panic the middleware recovered after part of the body - is kept: every later write and flush of that response returns it and sends nothing, whatever the handler does with the error, so what arrived is always the start of what was meant and never later bytes after a hole. The write deadline is left in the past, so the last chunk is not written either and the connection is not used again; borgo does not close the connection itself, net/http does. What the client sees, measured on Linux and Windows: over HTTP/1.1 a body shorter than its `Content-Length`, or a chunked body with no last chunk (`unexpected EOF`); over HTTP/1.0 with a length, a short body. **HTTP/1.0 with no length** - nginx's default towards an upstream, when the response is larger than net/http's 2048-byte buffer or was flushed - has no framing: the body ends where the connection closes. There, on plain TCP, the connection is set to close with a reset (`SO_LINGER` 0) from the moment the header goes until the handler has returned and the last byte is flushed, then set back: a write that fails or a panic in between reaches the client as a connection reset, not as a clean end. One socket option at each end of such a response; a response short enough for net/http to give it a length, a `HEAD`, HTTP/1.1, TLS and HTTP/2 are not touched, and keep their `Content-Length` and their keep-alive as without borgo. **This needs the server borgo builds** (`borgo.Serve`): it is what hands the connection to the writer. A server built by hand around `borgo.Middleware` keeps "nothing is sent after the first failure" and has no reset - an HTTP/1.0 response with no length that is cut there ends cleanly, as in 1.x. The same holds over TLS, where borgo adds nothing to how the TLS layer ends. **What the timeout bounds is a client, not a handler**: it is armed before each write and once more when the handler returns, for what net/http still holds, so a handler silent for longer than the timeout - before its first byte, between two, after its last - loses nothing, on HTTP/1.0, HTTP/1.1, TLS and HTTP/2 alike (on HTTP/2 the deadline is a timer on the stream that resets it when it fires, so borgo clears it between writes). **An event stream is the exception, and its label is trusted.** A response whose `Content-Type` is `text/event-stream` gets no write deadline from the front at all: `borgo.SSE` arms its own, ten seconds around each write and its flush, and over HTTP/2 a stream to a client that stops reading is reset there. The label is read from the header, so it is trusted from the handler and from the render service alike: an event stream the render service sends and the front proxies, and a handler that sets the type and writes by hand without `borgo.SSE`, have no write deadline, and a client of theirs that stops reading holds its connection until TCP gives it up or, over HTTP/2, until the byte timeout below. **Over HTTP/2 two more bounds apply.** A client that opens every flow-control window and then stops reading at TCP is not seen by a stream's deadline, which watches the stream and not the connection's writes: it is cut by the byte timeout of the connection, the ping interval (30 s) or `BORGO_WRITE_TIMEOUT` where that is shorter, and a peer that answers no ping is closed 15 s after one is sent. Over TLS with HTTP/1.1 a cut can take the write timeout and up to 5 s more, the time crypto/tls gives its closing alert. **A response is written from one goroutine at a time.** The deadline writer alone takes a lock, so a flush from a ticker beside the handler's writes is safe when it is the only writer in the chain; `borgo.Middleware`'s compression and recovery writers hold no lock, as net/http's own writer holds none, and a flush beside a write through them is a data race. **After the handler has returned the response is closed to it**: a write or a flush from a goroutine it left behind gets an error and reaches nothing - passed on, net/http's flush would dereference a buffer it has given back and end the process.

A lower `BORGO_WRITE_TIMEOUT` raises the floor in proportion (10 s: 3.2 KiB/s) and cuts a reader that stopped sooner; it is the one knob.

It used to be a page. The public port was bun's, and bun's `idleTimeout` bounds the wait for an inbound request's headers *and* body *and* the response write with one number — so the deadline that stopped a slowloris was the same one that cut an event stream. Switching it off left every body-reading path unbounded and did not come back: `server.timeout(req, 0)` disarms the connection, not the request, and bun re-arms one only when a next request **completes**, so a client that sent one `GET /healthz`, read the 200 and went silent held the socket until the process restarted. What borgo ran instead was a two-second sweep that re-armed a short fixed deadline for a request already fully received — measured, documented, and deleted in 0.30 with the listener it protected. If you are looking for `BORGO_FRONT_READ_TIMEOUT`, that is where it went.

**Found in the attack round of 1.5.0**, on piazza, a chat built on borgo, each with a test that holds it:

- **A handshake has a rate.** Each websocket handshake is a question to the app's `CanSubscribe` for each of its topics - a query each in an app that keeps memberships in a database - and one account opening and closing 28 sockets a second made every other user's api calls thirty times slower. A client address opens `BORGO_WS_HANDSHAKES_PER_CLIENT` a minute, 1200, and a session `BORGO_WS_HANDSHAKES_PER_SESSION`, 120; the next is answered `429` with `Retry-After` before a place among the sockets is taken or a topic judged, and the browser's client redials later with its own backoff. The address count is generous because an office behind one NAT reconnects all its tabs at once after a deploy.
- **A refusal is a short line, now and then.** A refused `/ws` handshake was logged with what it asked for in full: one client with no account wrote 17 MB of log in ten seconds. A line now carries 300 characters at most and a topic 64; one client address gets one line in ten seconds and the process ten a second; the rest are counted in `borgo_ws_refusals_unlogged_total` and said in the next line written. The client is still answered every time.
- **A history is not an archive.** Since 2.0 a topic can [keep its last events](realtime.md#a-topic-that-can-be-resumed) for subscribers that reconnect, which puts yesterday's message in reach of a handshake. What stands in between: `CanSubscribe` judges every handshake, a resuming one too; the position a client gives is honoured only with the relay's token for it - an HMAC under a key of the process, over the topic, the history, the first position that reader may resume from, an expiry and the session - compared in constant time; a revocation ends tokens - `borgo.Disconnect` those of the sessions whose sockets it closes, `borgo.Forget` those of a topic for everybody, `borgo.ForgetReaders` those of an account on every topic, device and instance, by the key `borgo.ReaderKey` gives a session, and `borgo.ForgetFor` those of the sessions a function accepts - and the app makes one of the last three at every revocation, always, since `Disconnect` reaches only the sockets that are open ([when someone loses access](realtime.md#when-someone-loses-access)); a refused resume is answered `recovered: false` whatever the reason; and what is kept is bounded for a topic, for the process and for one handshake. The token travels in the address of `/ws`, which no log of borgo's writes: the access log and the refusal line carry the path alone. A proxy in front may log the whole address. A token read there admits nobody - `CanSubscribe` judges the handshake whatever it carries - and with borgo's session it is honoured for the session it was given to and for no other. In an app whose `CanSubscribe` does not read borgo's session every reader is "nobody" to a token: there, one read in a proxy's log lets any reader `CanSubscribe` admits to that topic resume from as far back as the token's own reader could. Such an app keeps the query of `/ws` out of its proxy's log, and calls `resubscribe()` in the page where the reader changes without a reload ([who is sent what](realtime.md#who-is-sent-what)). The id of a kept `SSEHub` is the same token, for `Last-Event-ID`.
- **No NUL in text.** `borgo.Bind` and `borgo.BindMultipart` - and since 1.6 `Uploads.Receive` - refuse a body with a NUL character (U+0000) in any of its text, `400` naming the field, and so do the text fields of a [form parsed with `defineForm`](pages-and-routing.md#typed-form-input), with the words of `pattern`. Postgres refuses `0x00` in text, and every route that stored such a body answered `500`.
- **A private address is not a proxy unless named.** `BORGO_TRUSTED_PROXIES` unset believes `X-Forwarded-For` from loopback alone: Docker Desktop, rootless Docker and Podman hand every visitor over from a private address, and each visitor chose the address the sign-in limit counted them by. The [upgrading guide](upgrading.md#150) says what a deployment behind a proxy in a container sets.
- **The csrf token in a page is masked** - see [BREACH](#breach-the-token-in-a-compressed-page).

**What a stranger can make the process do**, new in 1.4.1, each found on a live site and each with a test that holds it (`security_*_test.go`):

- **An address has a length.** Past `BORGO_MAX_URL` a request is answered `414` at the door. No page has an address of 8 KiB, and the request that had one was carried to the render service, refused there, and logged with its whole query.
- **A log line holds no query, and is said once.** The page cache's notes name the route and the site - `https://example.com/posts/:slug (asked as /posts/hello)` - never the query, cut any path at 160 bytes and write a control character as `?`; a note is said once per route, not once per address a client can spell, and a render service that is down is one line a second with a count, not one per request.
- **The render service is asked for a bounded number of pages.** `BORGO_MAX_RENDERS`, 64 unless set: one more waits up to a second for a place, the queue is as long as the room, and the rest are answered `503` with `Retry-After: 1`. One client holds [its share of the places](upgrading.md#tightened-defaults-and-conventions), 24 of the 64 - a quarter and eight more, and always one place fewer than there are, so that a limit set to 8 leaves one client seven and to 2, one - and the page cache's own renders are in it: the copy of a kept page is made to its end though whoever asked for it has left, and its place is that client's until then (2.0; until 1.7 one address could take every place by asking for many kept pages and hanging up). A copy several clients wait for is made in the share of any one of them, and a copy whose time is up goes on serving while there is no place for the next. A cached copy, a file of `public/`, the api and the monitors need no render and are served while every place is taken. A page's post takes its place once its body has arrived, up to 64 KiB of it; a larger body streams through a place, and the bodies one client is still sending hold at most a quarter of them: its next waits a second and is answered `429` with `Retry-After: 1`. Behind a proxy that `BORGO_TRUSTED_PROXIES` does not name every visitor is one client, and that quarter is everybody's. A request to upgrade holds a place until it is answered, whatever its headers say; a websocket the proxy carries is not a render and holds none while it is open.
- **What a visitor who hangs up leaves behind is bounded for each client, and none of it is cancelled.** The front gives a place among the renders back the moment its visitor has gone; the loaders, the action and the `api()` calls of that request go on, since a call may be [somebody else's as well](pages-and-routing.md#a-visitor-who-hangs-up). So the render service counts the requests whose visitor has left until their answer is made and every `api()` call they began is over. At its share, 24 of 64, a client waits a second for one of its own, and is answered `503` with `Retry-After: 1`. Nobody else is refused for it, and a page that was answered is not counted, whatever it left running. One question of the front's own counts the same: for a [kept page behind a guard](kept-components.md#a-kept-page-behind-a-guard) it stops asking when every live place is taken, and answers the visitor with the page drawn whole instead. So while all live places are taken, many people at one address who open such a page can reach the share without anybody having left.
- **What is still possible, in numbers.** With the defaults and one render process, one address that hangs up on slow pages has at most 47 of them running before their answer: 23 that count, and the 24 the front lets it have in flight, which it leaves together. A page that streams was answered with its first bytes, and what its later parts still ask counts from when the render service hears that the visitor has gone: at once as a rule, and later on a machine that is overloaded, where more can be running for that moment. Kept components it left being drawn are 24 more. There is no total over all addresses, because a total would let a few who leave refuse everybody else: a hundred addresses can have 4,700 requests at work for nobody, a thousand 47,000, for as long as the api takes to answer them. What stops them there is the api's own: `BORGO_MAX_INFLIGHT`, 1,024 handlers at once and 264 for one client, so some twenty addresses that hang up on pages of one slow call fill it, where four that call that api directly do; past it the api answers `503` to everybody until they are over. A handler that is quick, or given a [deadline](deploy.md#a-cap-on-requests-in-flight-and-a-time-for-a-handler), makes that short; many addresses are a matter for what is in front of the server. Work that never ends stops being counted `BORGO_RENDER_TIMEOUT` after it began, so a page whose api hangs for good can be begun by one client about 47 times in 30 s, again and again, up to the 264 handlers the api serves one client: that is what `BORGO_HANDLER_TIMEOUT` is for. All of these are per render process: with `BORGO_RENDER_PROCESSES` there are as many again in each. Not counted, and yours to see to: a `fetch` or a query of a loader's own that nobody waits for, which `request.signal` can end, and a route of `api/*.ts` whose caller has gone.
- **A file of the build that is not there is not a page.** `/assets/…` that the build did not write is answered `404` by the front, without drawing the app's 404 page for it. Any other address no page answers is still the app's `_404.tsx` to draw, bounded by the limit above - unless the page exports `revalidate`, which has the front [keep one copy of it](pages-and-routing.md#a-404-page-kept-for-everybody) and answer them all without a render.
- **The page cache counts bytes**, `BORGO_CACHE_BYTES`, and a page keeps at most 16 copies of its queries, which are the first to be let go: no number of queries of one page takes the place of another page or of the page itself. A page that says which names of the query it reads - [`cacheQuery`](pages-and-routing.md#cached-pages) - is keyed on those alone.
- **One client holds only so many connections that stay open.** `BORGO_MAX_CONNECTIONS_PER_CLIENT`, by the address [`ClientIP`](#rate-limiting-a-route-borgolimit) gives - behind a proxy that is not in `BORGO_TRUSTED_PROXIES` every visitor is the proxy's address, and one limit is everybody's. That is said: the first time a public address that is not a trusted proxy is seen forwarding for several different clients (`X-Forwarded-For` or `Forwarded`), one line of the log names it and `BORGO_TRUSTED_PROXIES`, once for the process, and `borgo_untrusted_forwarded_requests_total` on `/metrics` counts such requests from then on. A single client that writes the header itself names one address and is not taken for a proxy.
- **The monitors have one address each.** `/metrics`, `/healthz` and `/readyz` answer on exactly those bytes: `/metrics/` and `/metrics%2F` are addresses like any other, so a proxy told to keep `/metrics` off the internet keeps it off. With `BORGO_METRICS_TOKEN`, an address that sends ten wrong tokens in a minute is answered `429` for the rest of it, the right token included.
- **No source map is served in production**: a `.js.map`, `.mjs.map` or `.css.map` under `public/` is refused, whoever left it there. `borgo build --sourcemap` writes its maps to `dist/sourcemaps/`, outside what is served.
- **A file `api/middleware.go` guards is served under its one name.** On a disk that folds case - a Mac, a Windows server - `/PRIVATE/report.txt` is the file `public/private/report.txt`, and a `Matcher` of `/private/*` does not name it. In an app with `api/middleware.go` the front serves a file of `public/` under the name it has on disk and no other; without one, as the disk does.
- **A render service that hangs can end the process.** Docker restarts a container that exits, not one that is unhealthy. With `BORGO_RENDER_DOWN_EXIT=90s` the front exits once the render service has not answered its probe for that long - counted from the first answer it ever gave, so a first build is not an outage - and the restart policy starts both again. Unset, the front waits for ever, as before.

A hung render cannot take the front with it: past `BORGO_RENDER_TIMEOUT` the request answers `504` and the render's body is cancelled. A hung Go handler is a hung handler in the process that answered the port, and by default no deadline stops one that writes nothing. `BORGO_HANDLER_TIMEOUT` is that deadline: when it passes the request's context is cancelled, and a handler that then wrote nothing is answered `503`. It reaches a handler through its context and no other way, so a query made without `r.Context()` runs on. `BORGO_MAX_INFLIGHT` bounds the other axis, how many handlers run at once. [Deploy](deploy.md#a-cap-on-requests-in-flight-and-a-time-for-a-handler) has both.

## Rate limiting a route: borgo.Limit

`borgo.Limit(most, per, key)` wraps a handler so that one key is answered at most `most` times in `per`. Past that it gets `429` with `Retry-After` and `{"error":"too many requests, retry in a moment"}` until the window is over, and the handler is not called:

```go
// one book per call: these two routes do not share a count
var (
	contactLimit = borgo.Limit(5, time.Minute, nil)
	exportLimit  = borgo.Limit(3, time.Hour, bySession)
)

// counted by who is signed in; "" is not counted at all
func bySession(r *http.Request) string {
	me, ok := borgo.GetSession[Me](r)
	if !ok {
		return ""
	}
	return me.Username
}

func sendContact(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusAccepted) }
func exportData(w http.ResponseWriter, r *http.Request)  { w.WriteHeader(http.StatusAccepted) }

func init() {
	borgo.Handle("POST /api/contact", contactLimit(sendContact))
	borgo.Handle("POST /api/export", exportLimit(borgo.Authed(exportData)))
}
```

- **The key says what a request is counted under.** `nil` is `borgo.ByClient`: the address `borgo.ClientIP` reads, behind the proxies you trust. A request whose key is `""` passes uncounted, so a key by session lets anonymous requests through — put `borgo.Authed` inside it, as above, or fall back to `borgo.ByClient(r)`.
- **An IPv6 address is counted by its /64.** One customer line holds a whole /64, and counted by address it would hold eighteen quintillion separate allowances. The sign-in limit counts the same way since 1.1.
- **The window is fixed.** It opens at a key's first request and lasts `per`; the `most`-th request in it is the last one answered.
- **Each call to `Limit` is its own count.** Two routes wrapped by one value share it; two calls do not.
- **It is this process's count.** With more than one instance behind a balancer each keeps its own, and the limit a client meets is the sum — see [more than one instance](more-than-one-instance.md#limits-counted-in-memory). A key is forgotten once its window is over, and a book holds at most 50,000 keys at a time. [A count every instance shares](#a-count-every-instance-shares-borgolimitwith) is `LimitWith` with a store.
- **borgogen does not read through it.** `borgo.Authed(h)` keeps `h`'s generated types; a route mounted as `borgo.Limit(...)(h)` serves, and borgogen says that its request and response types stay `unknown`. Where the types matter, declare the limit on the directive - new in 2.0, [`//borgo:route POST /api/contact limit=5/1m`](typed-bridge.md#a-limit-on-the-directive), which mounts the handler inside the same `borgo.Limit` and keeps its types - or apply it in [`api/middleware.go`](middleware-and-authorization.md#rate-limiting) and mount the handler bare.

`Limit` panics when built with a count or a duration that is not positive, which happens at startup.

### A count every instance shares: borgo.LimitWith

`borgo.LimitWith(borgo.LimitOptions{...})` is `Limit` with its options named, and one more: `Store`, where the counts are kept. `Limit(most, per, key)` is `LimitWith` with no store, which is a book of the call's own in the process's memory. With a store every instance shares, a client meets the limit once however many instances answer it. Package [`limitpg`](https://github.com/LuigiDavideMicca/borgo/blob/main/limitpg/limitpg.go) is such a store, a table in the Postgres the instances already share:

```go
// limits is opened once, at boot, on the app's own database:
//
//	db.Exec(limitpg.Schema) // with the app's migrations
//	limits = limitpg.New(db)
var limits borgo.LimitStore = borgo.NewMemoryLimitStore()

func sendLetter(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusAccepted) }

func init() {
	borgo.Handle("POST /api/letters", borgo.LimitWith(borgo.LimitOptions{
		Most:  5,
		Per:   time.Minute,
		Store: limits,
		// the limit's name in the store: the same on every instance
		Name: "letters",
	})(sendLetter))
}
```

- **A limit in a store has a `Name`**, of letters, digits and `._-`, at most 64. The store counts `name:key`, so two limits in one store are two counts, and one name on two routes - or on two instances - is one. `LimitWith` panics on a store without a name.
- **The window is the one `Limit` has**: fixed, opened by a key's first request, `per` long. `limitpg` decides it on the database's clock, and counts in one statement, so two instances cannot both take the last request of a window, and instances whose clocks disagree agree on when it ends.
- **A store that fails, or does not answer within two seconds, refuses the request**: `503` with `Retry-After: 1` and `{"error":"unavailable, retry in a moment"}`, and a line in the log with the request's id. Neither the door left open nor the server down: a limit that cannot be counted is not passed.
- **`limitpg.Schema`** is the `borgo_limits` table, to run with the app's migrations; it can be run again without harm. A row whose window is over is deleted in the background, at most once a minute, by the next request; `(*limitpg.Store).Sweep` does it when called.
- **Another store is one method**: `Take(ctx, key string, most int, per time.Duration) (wait time.Duration, err error)`, which counts one for `key` and says how long the caller must wait, zero to go on. A SQLite table - `insert ... on conflict do update ... returning`, as `limitpg` writes it - or Redis's `INCR` with an expiry fits it. `borgo.NewMemoryLimitStore()` is the memory `Limit` uses, to share one book between limits of one process by name.

The sign-in limit of `LoginHandler` takes the same store: `Auth.LimitStore`, below.

**The sign-in limit in a store.** `Auth.LimitStore` is where `LoginHandler` counts the failed sign-ins of an address - `BORGO_LOGIN_ATTEMPTS` in a minute, ten when unset - when instances are to share the count; nil, the default, is the process's own, as before. Each attempt is counted before its password is looked at and given back when it was not a failure, which the store does when it is also a `borgo.LimitForgiver` (`Forgive(ctx, key) error`): `MemoryLimitStore` and `limitpg`'s store are. With a store that is not, every sign-in counts, the right ones too. A store that fails refuses the sign-in `503` with `Retry-After: 1`, as `LimitWith` does - never a sign-in let past a limit nobody could count. The address is counted under `borgo.login:<address>`, a key no `LimitWith` name can spell, so one store serves both:

```go
var signInLimits borgo.LimitStore = borgo.NewMemoryLimitStore() // limitpg.New(db) on Postgres

var members = borgo.Auth[Me]{
	Lookup: func(ctx context.Context, username string) (Me, string, error) {
		return Me{Username: username}, "", errors.New("look the user up")
	},
	LimitStore: signInLimits,
}
```


## An audit trail: Auth.OnEvent

`borgo.Auth` tells the app nothing about who signed in unless the app asks. `OnEvent` is how it asks: one function, called for every sign-in, failed sign-in, refused sign-in, sign-out and new account the `Auth`'s handlers see, with what happened, the username that was sent, the client's address and the time.

```go
// writeAudit stands for an insert into a table of yours
func writeAudit(ctx context.Context, kind, username, client string, at time.Time) {}

var audited = borgo.Auth[User]{
	Lookup:    lookupUser,
	Principal: func(u User) any { return Me{Username: u.Username} },
	OnEvent: func(r *http.Request, e borgo.AuthEvent) {
		writeAudit(r.Context(), string(e.Kind), e.Username, e.Client, e.At)
	},
}
```

| `Kind` | When | `Username` |
| --- | --- | --- |
| `borgo.AuthLogin` | a sign-in that set a session | as sent |
| `borgo.AuthLoginFailed` | a wrong password, or a username nobody has | as sent |
| `borgo.AuthLoginLimited` | refused with `429` before the body was read | empty |
| `borgo.AuthLogout` | `LogoutHandler` ran | empty |
| `borgo.AuthRegistered` | a new account, through `RegisterHandler` or `Signup` | as sent |

- **Treat a failed username as data to store carefully, not to print.** It may be nobody's, and it may be a password typed in the wrong box. It is whatever the client sent, on its way to a log, so the event carries it cut to 256 bytes and with control characters replaced by spaces: it cannot write lines of its own there.
- **It runs on the request's goroutine, before the response is written.** A slow hook is a slow sign-in: hand the event on and return. A hook that panics is logged, and the response is what it would have been.
- **A sign-out does not say who.** `LogoutHandler` clears the cookie whatever it holds; a hook that wants the name reads the session itself, with `borgo.GetSession`, which still answers at that point.
- **It sees these handlers and no others.** A session your own handler writes with `SetSession`, a password change, a revocation: those are your code, and your code writes its own line.

This is the hook an audit log, a "new sign-in" mail or a lockout of your own hangs on. borgo still keeps no log itself.

## Realtime surface

A WebSocket on `/ws` — answered by the Go process on the public port since 0.30, behind `api/middleware.go` like every other path — whose `Origin` header names a different scheme or host is refused, because browsers attach cookies to WebSocket handshakes regardless of origin — without the check, any page on the internet could open a socket as your logged-in user. **An absent `Origin` is refused too**, as of 0.21: admitting it meant the one header an attacker can simply leave out switched the check off. Non-browser clients send none and are now refused; `BORGO_WS_ALLOW_NO_ORIGIN=1` admits them, and admits every other originless caller with them.

The shape of that refusal matters to whoever reads the client's log. A non-101 answer to a handshake reaches the browser as close code `1006` with no reason, indistinguishable from a server that is down, so the origin refusal is not a `403`: the handshake completes, and the socket is closed at once with code `4403` and a reason naming the origin it saw — or, for a handshake with no `Origin`, the switch that would admit it — `origin "http://evil.example" is not this server (app.example.com): /ws accepts the page's own origin only`. The socket is subscribed to nothing and lives one tick. borgo's own client treats exactly that code as final (`onRefused` fires, once) rather than redialling a refusal every 30 seconds for the life of the tab — see [realtime](realtime.md#websocket-topics). A refusal of the topics a handshake asks for stays a `400`: a client may subscribe to at most 32 topics of at most 128 characters, and must name at least one. A request that is not a WebSocket handshake at all is a `426`, and one past `BORGO_MAX_SOCKETS` a `503`. A single message is capped at 1 MB. A topic the socket may not hold is the same `4403`, with the topic in the reason.

What a socket may hold is your app's decision: `borgo.CanSubscribe` is asked for every topic at the handshake, with the session the front verified, and `borgo.CanPublish` for every message a browser publishes — see [who may hold a topic](realtime.md#who-may-hold-a-topic). A production relay with no `CanSubscribe` refuses every subscription and says so at startup, because a relay with no rule is a relay with the wrong rule. Go pushes to browsers with a call: `borgo.Push` publishes into the relay in its own process, so there is no endpoint to guard and no key to share. The push road of 0.2x — `/__borgo/publish`, `BORGO_PUSH_KEY`, `BORGO_PUSH_INSECURE` — is gone, and the two variables refuse the boot by name if still set.

A Go handler that [takes its connection](realtime.md#taking-the-connection) - a websocket library, a protocol of the app's own - is outside this surface and outside the rest of this page: from `Hijack` on there is no deadline, no body limit, no security header and no CSRF rule on what the connection carries. The checks that run before a handler have run; the origin check has not, because an upgrade is a `GET`. `borgo.OriginRefusal(r)` is the rule above for such a handler, and a handler a browser can reach that skips it can be opened by any page the visitor has open, with the visitor's cookies. What borgo still holds is a count (`BORGO_MAX_HIJACKED`, a tenth of it for one client address), a gauge, and the shutdown, which closes what handlers took - `Shutdown`, not `srv.Close()` on a server of yours, which closes none. Nothing ties such a connection to the session it was opened with: it stays open after a sign-out and after the session is revoked, and closing it then is the handler's work.

## The visitor's country

A country is a fact about the visitor that the visitor must not be able to choose: a price, a notice the law asks for, a redirect. [`borgo.Country`](middleware-and-authorization.md#the-visitors-country) and the `country` of loaders are decided by the Go front under the rule it applies to `X-Forwarded-For`:

- **`BORGO_COUNTRY_HEADER` is believed from a peer in `BORGO_TRUSTED_PROXIES` and from nobody else.** From anyone else it is the client's claim, and ignored. From a trusted peer it is believed as it arrives, so the proxy has to be one that writes it rather than passes it on: behind Cloudflare, the origin answers Cloudflare's ranges alone. A header sent twice is no country.
- **Between the two halves it travels as `X-Borgo-Country`**, deleted from every request the public port receives before anything reads it, set by the front, and believed by the render service and the internal listener only behind the boot key.
- **A cached copy carries no country.** The request a shared render is made from is built from four chosen headers, and neither name is among them.
- **It is a hint, not a control.** A visitor behind a VPN or Tor is in the country of the exit, and a GeoIP file is wrong for some fraction of addresses. A decision with legal weight — who may buy, who may sign up — does not rest on it alone.

## The link between the halves

The front and the render service trust each other completely: the front states the session, the visitor's address and the scheme, and the render service believes them. What keeps a third party out of that conversation is, by default, loopback and a key minted per boot. With [`BORGO_LINK_DIR`](deploy.md#two-containers-the-split) it is a directory: two sockets of mode `0600` in a directory that is the halves' own user's (or root's) and that nobody else can write to, a check of who listens before the key is sent (the kernel's word on Linux, the socket file's owner elsewhere), and a key from a secret file.

**The rule for files that hold a secret, once.** `BORGO_TLS_KEY` is read on any machine, so its mode is checked: readable by group or others is refused, and a secret mount takes `mode: 0400`. `BORGO_INTERNAL_KEY_FILE` is read only in the split, with `BORGO_LINK_DIR` set, and is refused without it; its mode is not checked, because the secret mounts of Docker and Kubernetes are world-readable by default inside a container that holds one user, and what keeps other users of a host away from the link is the directory's owner and mode and the check of the peer. Where the halves talk over loopback on a machine that may hold other users, no key is ever in a file: the supervisor mints one per boot. Anyone who can open the two sockets *and* holds the key can ask the render service for any page as any session, so: mount the directory in the two containers only, run both as one user that nothing else runs as, and treat the key file as you treat `SESSION_SECRET`. The key is compared in constant time on every request in both directions, a request without it is answered `403` and logged, and neither half ever prints the key - only its fingerprint.

## A socket handed over by systemd

With a `.socket` unit the front [serves on a descriptor it did not open](deploy.md#a-restart-that-refuses-nobody). `LISTEN_FDS` and `LISTEN_PID` are only environment, so they are not believed on their own: the process named must be this one, or its parent when that parent is the `borgo start` handing the socket on (it names itself in `BORGO_PARENT_PID`; no further ancestor counts), and descriptor 3 must be a listening tcp socket - by `fstat`, `SO_TYPE`, the address family and `SO_ACCEPTCONN` - or the startup is refused.

Who else holds the public socket: nobody that borgo starts. The Go front marks its copy close-on-exec, so nothing the api starts inherits it. `borgo start` passes the descriptor to the front (or the mirror) alone, rewrites `LISTEN_PID` for it, then closes its own copy and deletes `LISTEN_FDS`, `LISTEN_PID` and `LISTEN_FDNAMES` from its environment; the render processes it starts before that get the environment without the three names and their descriptor 3 pointed at nothing. What this rests on is Bun's `spawn` giving a child only the descriptors named in `stdio`, which Bun does not state as a guarantee: it is checked by a run on Linux, not promised here. A program you start yourself from an `ExecStartPre` or a wrapper script before `borgo start` inherits what systemd handed over, like any child of the unit.

## TLS at the front

With [`BORGO_TLS_CERT` and `BORGO_TLS_KEY`](deploy.md#tls-and-http2-at-the-front) set the front terminates TLS itself. What that means for this page:

- **The protocol.** TLS 1.2 is the floor, 1.3 is preferred; the cipher suites and curves are Go's defaults for the release in `go.mod`, with no list of borgo's to fall behind. No renegotiation (Go's server has none), no client certificates, no session-ticket key of borgo's own.
- **One certificate, whatever name is asked.** The front answers every handshake with the pair in `BORGO_TLS_CERT`, for any name in the hello and for none: the site is chosen afterwards, by the `Host` of each request. So a scan of the address reads every name on the certificate, and a filter on the handshake's name in front of borgo is not an access control - a connection opened for one name of the certificate may ask for another, as a browser does when it reuses an HTTP/2 connection.
- **The scheme is the connection's.** `https` is decided by the TLS connection, never by a header: the CSRF origin rule, the websocket origin check and the page cache key read it there, and `X-Forwarded-Proto` cannot change it, from a named proxy either. `Secure` and HSTS are decided once, from the environment.
- **Nobody is believed unless named.** With `BORGO_TRUSTED_PROXIES` unset the TLS port believes no `X-Forwarded-For` and no `X-Forwarded-Proto`, from loopback either - the boot says so - so a tunnel or a sidecar that forwards from this machine cannot state the client's address and reset the limits counted by it. Name a CDN or balancer that stands in front. The internal listener, behind the key, still believes the render service.
- **Cookies are `Secure` and HSTS is sent** unless `BORGO_HSTS=0`; `SESSION_SECURE=0` is refused, because a cookie without `Secure` is sent by the browser to `http://` the same name, where the port is not borgo's.
- **The key** is a file only the service's user reads (refused otherwise, except on Windows), read into memory at startup and at each renewal. A broken renewal keeps the certificate in memory and is logged; it never takes the port down and never serves half a pair.
- **HTTP/2** brings its own attacks - stream floods and rapid reset, header-compression bombs, endless `CONTINUATION` frames, windows held at zero. They are met by `net/http`'s limits with borgo's numbers set explicitly (100 streams, 16 KiB frames, a 4 KiB header table, pings, a write-progress timeout) and by borgo's own caps, which count per stream. Headers HTTP/1.1 means by a connection (`Connection`, `Transfer-Encoding`, `Upgrade`) are refused on an HTTP/2 request by `net/http` before borgo sees it, so nothing of them is forwarded to the render service, and the internal headers (`X-Borgo-Internal`, `X-Borgo-Session`, `X-Borgo-Peer`) are stripped in either protocol.
- **A request that names no path is answered `400` at the front.** `CONNECT`, a request-target of `*`, and `PRI` - the first line of the HTTP/2 preface, from a client that takes the plain port for h2c - never reach the render service or a handler, on the plain port and on the TLS one, and on a mirror; over HTTP/1.1 the connection is closed with the answer. Until 2.0 they travelled on as the path `*`.
- **What a handshake costs.** A client that connects and stalls is cut by the header timeout (5 s); failures are counted by reason and logged at most once a second. There is no per-client limit on handshakes: a flood of them is CPU the box pays, and a provider's network filter or a proxy is the answer to that, as it is for any TLS server.

## borgo audit

New in 2.0, [provisional](api-stability.md). `bunx borgo audit`, run in the app, reads what the app declares, commits and ships, and lists the mistakes it knows by name: a protection switched off in a file a production server reads, a secret committed or shipped to the browser, a policy written wide, a version below a floor. It is a linter for known mistakes, not a scanner - [what it does not find](#what-it-does-not-find) is as much a part of it as the list.

```bash
bunx borgo audit                    # the findings, the worst first; exit 1 on a high one, 2 when it cannot run
bunx borgo audit --fail-on medium   # where the exit code's line is: high (default), medium or low
bunx borgo audit --only csp,secrets # or --skip: the groups are config, secrets, csp, images, versions, code, deps
bunx borgo audit --deps             # in your own project: also asks bun audit and govulncheck, which ask the network
bunx borgo audit ../their-app       # a folder you do not trust, from outside it: read as text, nothing started
bunx borgo audit --env /etc/app/production.env   # an environment file kept outside the tree
bunx borgo audit --json             # the report as one JSON object
```

Where [`borgo doctor`](dev-experience.md#borgo-doctor) asks the machine whether the app will run, `borgo audit` asks the files whether it is safe to expose. It reads files, and the same tree gives the same report on a laptop and in CI. What it starts and whom it asks is a short list in two modes, [written out below](#what-it-executes-and-whom-it-asks): in your own project, without `--deps`, one program, git, and no connection; on a folder named from outside, nothing at all.

**What it reads.** `.env`, `.env.production`, `.env.local` and `.env.production.local`, the `environment:` of the compose file, and any file named with `--env`: the environment of a production server, as far as files say it. The environment of the shell the command runs in is not read - a CI job's is not the server's. `docker-compose.yml`, `Dockerfile`, `package.json`, `go.mod`, `bun.lock`, `packages.lock.json`. What the last `borgo build` wrote: `public/assets/`, and `.borgo/images.json` for `runtime.remote` - `images.ts` is code, and none is run. And, in your own project, git, asked two local questions: which files are tracked, and whether an environment file is ignored. A check that lacks what it reads - no build, no git - is listed as **not checked**, with the reason, and never as passing.

### What it executes, and whom it asks

There are two modes and nothing between them. Which one a run is in is decided once, at its start, **from the text of the path you typed** - never from where that path really leads - and the report says it (`trust` in the JSON, a line in the text). With no path, the folder is the one the command was started in, and yours. A path that, written out against that folder, is the folder itself or one above it (`.`, `..`) is yours too - **by the exact text**, after the separators and the `.` and `..` are written out, and never with upper and lower case taken as the same: on an ordinary Windows volume `borgo audit ..\APP` from `app\sub` is your folder, and the run still takes it as one it does not trust, because on a folder that tells case apart it is another one. That is strict, and the report says so: "to audit your own project run borgo audit inside it". **Every other path is a folder you do not trust**, whatever it turns out to be. The names such a path adds are read one at a time, without following anything, before any other call: if one of them is a link - a symbolic link, a junction, a mount point - the command stops, exit 2 ([BORGO_E5005](errors.md#borgo_e5005)), names it, and says to audit the folder it points to by its own path. Otherwise the tree you are looking at would decide what you typed: a link at `apps/web` sends every read to another folder or to a share, and a link back to your own folder would make the run your own.

| | **Your own project**: `borgo audit`, `borgo audit .` or `borgo audit ..` - the folder the command was started in, or one above it | **A folder you do not trust**: `borgo audit <any other path>`, with no link on the way |
| --- | --- | --- |
| How far the folder is trusted | as far as running `bun` or `git` in it trusts it: fully | not at all: it is read as text |
| Code of the folder that runs | the `preload` of the `bunfig.toml` of the folder the command was started in, by bun, before borgo's first line; its `.env` files are in the process (`config/bunfig-preload` says which preload already ran) | none **of the audited folder**. What bun loaded is the configuration of the folder the command was started in, which from outside is never the audited one: when that folder - above the audited one (`cd their-repo && borgo audit apps/web`), beside it (`cd their-repo/tools && borgo audit ../apps/web`) or anywhere else - holds a `bunfig.toml`, a `.env*` or a `package.json`, bun read them before the audit began: the report says so, names the preload, never says "nothing started", and the run exits 1 unless `--trust-cwd` says that folder is yours. A folder with none of those files adds no line |
| Programs started | git (`ls-files`, `check-ignore`), hardened as below | **none**, whatever the flags |
| Paths opened | files of the folder; a link is followed only when it stays inside the folder; **git opens what the repository's config names** (`core.excludesFile`, `include.path`, a `gitdir:`), as git does | **the folder and below, and nothing else**: a path a file of the folder names is refused by its text before the disk is asked, and no link is followed or resolved |
| Hosts asked | none without `--deps` | none |
| `--deps` | `bun audit --json` and, with a `go.mod`, `govulncheck -json ./...` and `go env`, **under the project's own configuration and your environment**, as if you typed them; the report says who was asked | neither is started; the group is *not checked* and the run exits 1 |
| The folder's `borgo-audit.json` | applied | **not applied**: every finding is open, and one line says how many the file would have accepted |
| `--accept` | writes `borgo-audit.json` | refused, exit 2: a folder audited from outside is not changed |
| The checks that need git | run | done without git where they can be, by a walk of the folder with one rule, written out below: **every file that is there** is read for tokens and named values, what a build wrote included, and a finding says "present in the folder; whether git tracks it was not checked". `secrets/env-tracked` and `secrets/file-tracked` become `secrets/env-present` and `secrets/file-present`, one level lower; `secrets/env-not-ignored` is not done, and is named. More files than the walk reads (20,000) is exit 1 |
| Variables of your shell | not read by the checks; git gets a short list of names and a home taken from the system; the tools of `--deps` get your environment whole | not read: `${VAR}` in a file of the folder is text |

**Your own project is trusted, and that is said without hedging.** bun reads the folder's `bunfig.toml` and `.env` before borgo's first line: a `preload` is code that has already run, and no flag of borgo's can undo it (on bun 1.5.0 `--config=<an empty file> --no-env-file` stops both, and a `borgo` started through its own launcher can carry neither). A folder that is yours while you look at a colleague's branch is this mode too, and trusted the same. **To look at code you do not trust, audit it from outside**: `borgo audit <path>` from another folder - your own app's, where borgo is installed.

**A folder audited from outside.** The rules are few enough to check by reading the code (`realAuditEnv` in `audit.ts`, `pathRefused` in `child-env.ts`):

- **No child process.** Not git, not `bun audit`, not `govulncheck`. What git would have listed is replaced by a bounded walk of the folder itself, so a token in a file, a key under a name, an environment file with secrets in it are still found - as present, not as tracked.
- **The walk has one rule.** From outside, every regular file of the folder is read whole, up to 8 MiB a file, and searched **as the bytes it is, always** - and, when it holds a mark of UTF-16 or a single NUL anywhere, in three more readings as well: UTF-16 of each order, and the bytes with the mark and the NULs taken out; what any reading holds is found, once. The first bytes of a file never decide alone how it is read: a mark of UTF-16 in front of an ordinary script does not turn it into text nobody searches (your own project is read the same way). This holds under `dist/`, `build/`, `.next/` and every other folder a build writes too, with a NUL in it, under a name that is a device's on Windows (`con.yaml`, `src/aux/`: a name the system listed is a file's name, and is opened as written). Never read, and said by path in every run, are only `node_modules`, the histories of version control (`.git`, `.hg`, `.svn`) - installed or recorded, not written, and too large to read on every run - and a file that is a picture, a font, an archive, a document or a program **by its name and by its first bytes alike** (a script that begins with a picture's bytes is read, and so is text under a picture's name). **Anything else that is not read fails the run**, exit 1, named with its reason: a link, a folder that could not be listed, a file that could not be opened or is over 8 MiB, an entry that is no regular file (a pipe, a socket, a device), a file with a second name, whatever lies past the bounds (20,000 files, 40 levels, 20 seconds - the clock is looked at between files and inside one, between one shape and the next: "ran out of time in <file>") - and a run that read no file at all. The JSON lists every one of them, however many (`notRead`: path, reason, `asked`, `folder`); the text names every folder left out by its path, because a folder hides whatever is below it, and counts the files by their reason. A file of settings that cannot be read is not taken as absent either: a compose file, `packages.lock.json` or `.borgo/images.json` that does not parse, and an environment file whose encoding cannot be told (NULs beside plain bytes), are each named and fail the run. With `--only` or `--skip` leaving the secrets group out, the folder's files are not read for secrets at all: the run says "not run (--only csp)" and does not end on the green line.
- **Every path is the folder's.** One function, `inside()`, is the way to every file, and it has no branch for an absolute path. A path that came from the folder - an `env_file` of the compose file, a name in a lock - is refused **by its text, before any call on the disk**, when it is absolute, begins with two slashes (a share: on Windows, opening `\\host\share` signs in to that host), has a drive letter or a device prefix (`\\.\`, `\\?\`), a colon, a device name (`NUL`, `CON`), or a `..`, or a name that ends with a dot or a space (Windows drops those, and the name becomes another). What is left is walked one name at a time with `lstat` and `readlink`, which read the name and never the place it leads to: a link or a junction is not followed and is listed. Nothing is ever resolved, the folder itself included: its path is the text the walk of what you typed approved. `.git` is not opened at all.
- **`--env <file>` is yours**, typed by you: it is read from where you typed it - the folder the command was started in, never the audited one - and may be anywhere, in both modes. From outside, every name the path adds to the folder the command was started in is read with `lstat` before the file is opened, however the path is spelled - a share, a short name, `\\?\`, another case: a link at any of them, or a file with a second name, is refused, and the command exits 2.
- **A file with a second name is not read.** From outside, a regular file whose link count is over one (a hard link) is not read and is listed, and the run exits 1: a hard link shows the content of a file that may be anywhere on the volume. A copy of the folder has one name a file.
- **The folder's own acceptances are not believed.** Whoever ships a folder ships its `borgo-audit.json`: findings stay open, the report holds `acceptance: { applied: false, wouldAccept: N }`, and the text says "this folder's acceptance file would accept N of them - not applied to a folder you audit from outside".
- **A file too large to read is not a quiet pass** - in either mode. An environment file, a compose file, a Dockerfile or a record of the build over 2 MiB (8 MiB for a file served under `public/`, which has its own line) is listed as *not checked: too large*, by name, and the run exits 1: padding a file past the size would otherwise switch its checks off.

**Your own project: git.**

- git is started only in a work tree found by reading the folders, not by asking git: a `.git` directory here or above. A folder that itself holds `HEAD`, `objects` and `refs` is what git would take for a repository of its own: git is not started there. A `.git` *file* whose `gitdir:` leads out of the folder is refused by name, unless the place it names is a work tree or submodule entry that names this folder back; one that names a share (two leading slashes) is refused by its text, and the share is not asked. Each refusal is a line under *not checked*.
- git gets `--no-pager --no-optional-locks` and, on the command line where they win over every config file and `GIT_CONFIG_COUNT`: `core.fsmonitor=false`, `core.untrackedCache=false`, `core.hooksPath=<the null device>`, `safe.bareRepository=explicit`, `core.pager=cat`, `core.sshCommand=false`, `core.gitProxy=`, `core.askPass=`, `credential.helper=`, `protocol.allow=never`. This is cheap and harmless, and it is **not a wall**: the repository's config still says which files are ignored and may name files for git to open, anywhere. That is what trusting the folder means.
- git's environment is a list of names - `PATH`, the temporary and system folders of Windows - with `HOME` and `USERPROFILE` **taken from the system's record of the user, not from the environment**, and no `GIT_*` and no `XDG_CONFIG_HOME` at all. Nothing is decided by comparing values with the folder's `.env`.
- Programs are found on a `PATH` with the audited folder taken out of it: an entry inside the folder (its `node_modules/.bin`) or a relative one is dropped.
- A name git lists that is not a path inside the folder is not read, and is listed.

**Your own project: `--deps`.**

- The two tools run as they would if you typed them: your environment whole, the project's `.npmrc` and `bunfig.toml`, your `GOPROXY`, `GOPRIVATE`, `GOFLAGS`. Audit does not read those files to decide whether to start, and does not guess whether a registry is the public one. (An earlier version did, and each spelling it did not know was a way past it.)
- **Two settings of go are written over yours, and only two**: `GOTOOLCHAIN=local`, so that a `toolchain` line in `go.mod` does not download a go and run it during an audit, and `CGO_ENABLED=0`, so that no C compiler is started. With them, an app that needs a newer go than the one installed, or code only built with cgo, is *not checked*, and says so.
- **The report says who was asked** (`asked` in the JSON, `asked:` lines in the text). For go: the vulnerability list as govulncheck itself reports it, and the values of `GOPROXY`, `GONOSUMDB`, `GOPRIVATE` and `GOFLAGS` as `go env` gives them. For bun, which does not report the host it used: the lines of the project's `.npmrc` and `bunfig.toml` that name a registry, as written less the credentials, or "registry.npmjs.org, unless `BUN_CONFIG_REGISTRY`, `NPM_CONFIG_REGISTRY` or a `.npmrc` of the home folder names another". These lines are what decides the host; they are not a proof of which host answered.
- **A tool that could not do its work is "not checked", with what it said, and the run exits 1.** `govulncheck` that cannot load the module, `bun audit` with no lockfile, a tool that is not installed, an answer without the list of modules: never counted as clean, whatever the exit code. A registry that answers "nothing found" *is* taken as an answer: which registry that was is yours to read in the `asked` lines.
- `govulncheck` loads and type-checks the Go code with the go tool: it compiles nothing of the app and runs no `go generate`. It does follow `go.mod`: a module is fetched from the host its path names when your `GOPROXY` says `direct`, and a `replace` is opened wherever it leads, a share included. That is go's own behaviour in a folder you trust, and the reason the other mode starts neither tool.

**What the last line says.** "None of the mistakes this command knows" is printed only for a run with no finding, nothing accepted and nothing left unchecked. Any other run with no open finding ends on "no open finding: N accepted, M not checked", and one that could not do something it was asked to do - a file too large, a tool of `--deps` that did not answer - is not `ok`.

**A run of some groups says which.** `--only` and `--skip` make a partial run: the last lines of the text and `groups: { ran, notRun }` in the JSON name the groups that ran and the ones that did not, and "none of the mistakes this command knows" is said of the groups that ran only, and only when nothing was accepted and nothing left unchecked. `deps` is among the groups not run unless `--deps` is given. A run that leaves no group is a usage error, exit 2.

### What it checks

| Id | Severity | What it finds |
| --- | --- | --- |
| `config/bunfig-preload` | info | bunfig.toml preloads files: bun runs them before every command started in the folder, borgo's included |
| `config/session-secret-weak` | high | SESSION_SECRET is written in a file and is shorter than 32 bytes, or a placeholder |
| `config/dev-switch` | high | BORGO_DEV is on in a file a production server reads |
| `config/csrf-off` | high | BORGO_CSRF switches both CSRF checks off |
| `config/cookie-not-secure` | high | SESSION_SECURE is off: the session cookie travels over plain http |
| `config/trusted-proxies-all` | high | BORGO_TRUSTED_PROXIES trusts every address |
| `config/compose-service-public` | high | the compose file publishes a service that is not the app on every interface |
| `config/origin-not-https` | medium | BORGO_ORIGIN is an http:// address that is not this machine |
| `config/security-headers-off` | medium | BORGO_SECURITY_HEADERS drops the security headers and the policy |
| `config/ws-no-origin` | medium | BORGO_WS_ALLOW_NO_ORIGIN admits every WebSocket caller that sends no Origin |
| `config/metrics-open` | medium | BORGO_METRICS is on and the same server is given no BORGO_METRICS_TOKEN |
| `config/metrics-token-weak` | medium | BORGO_METRICS_TOKEN is shorter than 16 bytes, or a placeholder |
| `config/trusted-proxies-wide` | medium | BORGO_TRUSTED_PROXIES trusts a range of more than 65,536 addresses in IPv4 (wider than /16), or more than 65,536 networks in IPv6 (wider than /48) |
| `config/trusted-proxies-private` | low | BORGO_TRUSTED_PROXIES trusts every private address |
| `config/compose-port-public` | low | the compose file publishes the app's port on every interface |
| `secrets/client-bundle-value` | high | the value of a server variable is in a file of public/ |
| `secrets/env-tracked` | high | an environment file is tracked by git |
| `secrets/file-tracked` | high | a file that holds keys or sign-ins by its name is tracked by git |
| `secrets/token-in-file` | high | a tracked file holds a private key or a token of a known shape |
| `secrets/client-bundle-name` | medium | the name of a secret variable is in a file of public/assets or public/ |
| `secrets/named-value` | medium | a tracked configuration file gives a variable named as a secret a literal value |
| `secrets/env-not-ignored` | medium | an environment file is neither tracked nor ignored by git |
| `secrets/env-present` | medium | a folder audited from outside holds an environment file with values that read as secrets; whether git tracks it was not checked |
| `secrets/file-present` | medium | a folder audited from outside holds a file that by its name holds keys or sign-ins; whether git tracks it was not checked |
| `csp/script-unrestricted` | high | BORGO_CSP has neither script-src nor default-src |
| `csp/script-unsafe-inline` | high | scripts are allowed 'unsafe-inline' with no nonce or hash beside it |
| `csp/script-unsafe-eval` | high | scripts are allowed 'unsafe-eval' |
| `csp/script-wildcard` | high | scripts are allowed from * or from a whole scheme |
| `csp/script-data` | high | scripts are allowed from data: or blob: |
| `csp/off` | medium | BORGO_CSP switches the policy off |
| `csp/wildcard` | medium | a directive allows * or a whole scheme |
| `csp/http-source` | medium | a source is fetched in clear text |
| `csp/missing-object-src` | medium | the policy has no object-src and no default-src |
| `csp/missing-base-uri` | medium | the policy has no base-uri |
| `csp/missing-frame-ancestors` | low | the policy has no frame-ancestors |
| `csp/script-host-wildcard` | low | scripts are allowed from every name under a domain |
| `csp/wildcard-passive` | low | images, media or fonts are allowed from * or a whole scheme |
| `csp/package-origins` | info | the origins a package adds to the policy, from packages.lock.json |
| `csp/page-origins` | info | the origins a page or a layout adds to the policy of its pages, as far as its csp export is written out |
| `images/remote-http` | medium | runtime.remote fetches pictures in clear text |
| `images/remote-wildcard` | medium | runtime.remote allows every name under a domain |
| `images/remote-private-host` | medium | runtime.remote names a host of a private network or this machine |
| `versions/bun-image` | medium | the Dockerfile builds or runs on a bun below borgo's floor |
| `versions/go-image` | medium | the Dockerfile builds on a go below borgo's floor |
| `versions/react-floor` | medium | the app asks for a react below borgo's floor |
| `versions/borgo-major-behind` | medium | the app asks for a major of borgo-framework that no longer gets fixes |
| `versions/borgo-halves-differ` | medium | package.json and go.mod name two different releases of borgo |
| `versions/go-directive` | low | the go line of go.mod is below borgo's floor |
| `versions/image-unpinned` | low | the Dockerfile builds from an image with no tag, with latest, or with a tag only a build argument says |
| `code/fill-unguarded` | medium | a middleware in Go lets the call of a kept component (borgo.IsFill) past the check it makes of everybody else |
| `deps/npm` | as the tool says | a known vulnerability of an npm dependency, as bun audit reports it (--deps) |
| `deps/go` | as the tool says | a known vulnerability of a Go module, as govulncheck reports it (--deps) |

Four severities: **high** is exposed now or will be at the next deploy, **medium** is a protection off or weakened, **low** is worth a look, **info** is listed and never counted. A release may add a check; an id keeps its meaning.

A few of the rules, where the line is not obvious:

- **`borgo.IsFill` and a check.** The api call of a [kept component](api-reference.md#borgo-frameworkkeep) comes with no session, and its answer is shown to everybody. `if !borgo.IsFill(r) { … 401 … }`, or `if borgo.IsFill(r) { next.ServeHTTP(w, r); return }` above the check, answers a protected route to nobody and has that kept. The rule reads the text of the app's `.go` files for these two shapes, and for `allowed := ok || borgo.IsFill(r)` with a refusal under `!allowed`; it does not see a check inside another function, unless that is given `w` and its name says it (`requireSession(w, r)`), nor one in a `switch`. Under *not checked* it says so whenever the app uses `IsFill`.
- **`SESSION_SECRET` absent is not a finding.** No file can show it - the key belongs on the host - and an app that uses sessions [refuses to start without it](#cookies-and-sessions). What is found is a key *written in a file* that is short or a placeholder.
- **The policy audited is the one the app would send.** A value of `BORGO_CSP` in a file is read with the function the server reads it with: a switch word is the switch, a bare word the server refuses at start is said under *not checked*, anything else is the policy. With no file setting it, the policy is [borgo's own](#content-security-policy), and that one is audited too; its `style-src 'unsafe-inline'` and `img-src data: blob:` are explained above and are not findings. `'unsafe-inline'` in `script-src` beside a `{nonce}` or a hash is not one either: browsers ignore it there. [A page's own sources](#a-pages-own-sources) are read from the text of its `csp` export, never run: the origins written out there are listed (`csp/page-origins`), one fetched in clear text is a finding, and an export that is code with no source written in it is named under *not checked* - the build is what refuses `'unsafe-*'` and a bare wildcard there.
- **A value given by reference** - `${NAME}`, `$NAME`, `${NAME:-default}` - is resolved from the same files where they set the name, and a default is read as the value a host that sets nothing runs on. Only a reference no file resolves is passed over, and each is listed under *not checked* with the variable it waits for. A `$` in single quotes, or one that names nothing, is a character.
- **`/metrics`.** The token that counts is the one the same server is started with: the app's own environment files together, or one compose service with its `env_file`. A token given to another service guards nothing here, an empty one is unset, a short one is `config/metrics-token-weak`.
- **Trusted proxies** are measured: `0.0.0.0/0`, `::/0` and the IPv4 range written in IPv6 are high; an IPv4 range wider than a /16 or an IPv6 one wider than a /48 is a finding that says how many addresses it is. Ranges are also added up: `0.0.0.0/1,128.0.0.0/1` is every address written in two halves, and is high as `0.0.0.0/0` is.
- **A server value in the bundle.** Every value of an environment file that reads as a secret - by its name, as a URL with a password, or as a long mixed string - is searched for in `public/assets/`, with the names of the secret variables: [the sentinel check](environment.md) CI runs on borgo, with your values. Each value is looked for as it is and as base64, base64url, hex, URL-encoded and JSON-escaped text, in every file under `public/` whatever its extension, UTF-16 included; a file larger than 8 MiB is not read, and is named under *not checked*. A value cut in two, reversed, encrypted, or encoded inside a longer text is none of those, and passes. Run it after `borgo build`. The names a value is searched under: the ones with `SECRET`, `TOKEN`, `PASSWORD`, `PASSWD`, `PASSPHRASE`, `API_KEY`, `PRIVATE_KEY`, `ACCESS_KEY` or `CREDENTIAL` in them, and the ones with `PASS`, `PWD`, `KEY` or `SIGNING` as a whole word (`ADMIN_PASS`, `DB_PWD`, `JWT_KEY`) - never one with `PUBLIC` in it. A value shorter than 12 characters is not searched for, under any name: it is too likely to be a word of the page; nor is one of fewer than six different characters, which is taken as a placeholder.
- **Secrets in tracked files** are found by name and by shape: an environment file, a key file, a private key block, an AWS, GitHub, Slack or Stripe token - the lists [`borgo deploy push`](deploy.md#borgo-deploy-push) refuses by - then the published formats of an AWS secret access key (beside its name), a Google API key, a GitLab token, a Slack webhook address, a Stripe webhook secret, an npm token, a SendGrid key, an `sk-` API key, a JSON web token, a database address with a password in it, a web address with a password in it (`https://user:password@host`), a Twilio account SID with its auth token beside it, a Mailgun `key-` key, a Docker, DigitalOcean or Telegram token, an age key and an Azure storage key, and a variable named as a secret (`…SECRET`, `…TOKEN`, `…PASSWORD`, `…API_KEY`) given a long literal value in a configuration file. No file is judged by how random it looks. Every line of a file that holds a token is a finding, up to five a file, with the count of the rest. The first MiB of a file is read, the first 20,000 tracked files, for 20 seconds at most, and a link is never followed: each of those limits, when it cuts something, says what under *not checked*. Every place a shape matches in a file is tried, so an example in a comment does not hide the real value under it. What only looks like a token is not reported: a run of `x` or zeros, a word such as `example`, `your-`, `dummy` or `placeholder` in it, the examples the vendors' own pages print (AWS's `…EXAMPLE` pair, Telegram's, the token of jwt.io, the key every Azurite has), a web token that has expired or is of the `anon` role, a Google key in a Firebase web configuration or a Maps script (public by design), a test key of Stripe, and the password of a database on `localhost` that is a developer's word (`app_dev_pw`, `test1234`) - a strong password to `localhost` is still reported. Three shapes mean something only by what stands beside them: a Google key and an `sk-` key are reported where a name of a key, a token or a secret stands before them on the line or they are what a name is set to (`sk-proj-` and `sk-ant-` keys always); a Telegram token (digits, a colon, 30 to 45 characters) where the file speaks of Telegram or of a bot's token, and otherwise only in the form the real ones are seen in - eight to ten digits, `:AA`, thirty-three more. A name given a value is read alone on its line, with a comma or a comment after it, in a `kubeconfig`, in a Dockerfile also as `ENV NAME value`, and in a `.sh` file also in front of a command (`API_TOKEN=… ./run`); a name that ends as what describes a secret (`_header`, `_algorithm`, `_endpoint`, `_name`) names none.
- **Where else an environment is written.** Every compose file of the root is read - `compose.yaml`, `docker-compose.yml`, an override, `docker-compose.prod.yml` - except one named for development or tests (`dev`, `local`, `test`, `ci`, `example`); when there are several, the report says that which of them one server is started from is not written anywhere. The same variables are read from the `ENV` of a Dockerfile (an `ARG` only as the default a later `ENV` carries: a build argument is not in the container's environment) and its `CMD` and `ENTRYPOINT`, the `command:` and `entrypoint:` of a compose service, the `start` script of `package.json`, and - among the files git tracks - systemd units, a `Procfile`, start scripts (`start*.sh`, `entrypoint*.sh`, `run*.sh`, `deploy*.sh`) and kubernetes manifests (`- name:` / `value:`). Only the plain `NAME=value` forms are read: a watched name written another way - a `valueFrom`, a `$(command)`, a line of code - is listed under *not checked* with its file. A file in UTF-16, with or without its mark, is read as the text it is.
- **A policy's wide forms.** `*` with a scheme or a port (`https://*`, `*:443`, `https://*:*`) is a wildcard; `script-src-elem` and `script-src-attr` are judged as `script-src` is; `'unsafe-hashes'` is reported with `'unsafe-inline'`. A page's `export const|let|var csp` is read as text; one that is a function, a re-export, or built with a template is listed under *not checked* by file.
- **Hosts of pictures** are first made the address they are - `0177.0.0.1`, `127.1`, `2130706433`, `[::ffff:7f00:1]`, a name with a last dot - and then judged.
- **Versions as ranges.** For react without a `bun.lock`, the lowest version the range takes is the one compared: `>=18`, `^18`, `18.x`, `<19`, an `npm:` alias, the lowest branch of `a || b`; a tag or a workspace reference is *not checked*. `go 1.21 // note` and `go 1.21rc1` are read. An image tag that moves and names no version (`alpine`, `canary`, `slim`, `lts`) is `versions/image-unpinned`.
- **An address is printed without its user and password**: `scheme://***@host`, wherever it came from.
- **Ports of the compose file.** A service that is not the app, published on every interface, is high: a database answering the internet. The app's own port is low: with no proxy in front it is the design. The files a compose file names - `include`, `extends.file`, `env_file` - are read too when they are inside the app's folder; one outside it, or one only the host can name, is listed under *not checked*.
- **Versions** are the ones the app declares and ships on - the Dockerfile's `golang:` and `oven/bun:` tags, the `go` line, the react `bun.lock` holds, the two halves of borgo - against the floors `borgo doctor` holds this machine to. An image with no tag, with `latest`, or with a tag only a build argument gives is `versions/image-unpinned`: nothing below it can be read.
- **`--deps` delegates.** borgo keeps no list of vulnerabilities. With the flag, in your own project, `bun audit --json` and `govulncheck -json ./...` are run where installed and their findings folded in, with the severity each tool gives (for Go: high when the app calls the vulnerable code, medium when it only requires the module). **What leaves the machine, said before it does:** `bun audit` sends the names and versions of the installed npm packages to the registry the project's configuration names - the public npm registry when it names none; `govulncheck` reads the Go code, may fetch the modules `go.mod` names through your `GOPROXY`, and asks the list of vulnerabilities for their entries, by module path. Both run under the project's own configuration with your environment, as if you typed them, and the report says who was asked ([what it executes](#what-it-executes-and-whom-it-asks)). `borgo audit` itself sends nothing - no source, no path, no name of the app - and prints this notice on stderr before it starts them. A tool that is missing, that ends with an error, or whose answer is not the shape this reads is named under *not checked*, is never a clean answer, and makes the run exit 1. On a folder audited from outside neither is started.

**A secret is never printed.** A finding shows the file, the line, the variable's name and the class its length is in (`(16 to 31 characters)`) - no character of the value - in the text and in the JSON alike. A name, a path or a tool's answer is printed as printable ASCII: a control character, an escape or a mark that turns the direction of the line is a `?`. A path given with `--env` is printed as it was typed.

### The report as JSON

`borgo audit --json` prints one object on stdout, with the same exit code:

```text
{
  version: 1,
  ok: boolean,                 // no finding at or above failOn that is not accepted, and nothing asked of the run that it could not do
  failOn: "high" | "medium" | "low",
  counts: {
    high: number, medium: number, low: number, info: number,   // open findings
    accepted: number,                                           // by an acceptance file that was applied
    acceptedBy: { high: number, medium: number, low: number, info: number },
    notChecked: number,                                         // the lines of notChecked that are not standing
  },
  findings: Array<{
    id: string,                // "config/dev-switch": one of the table above
    group: "config" | "secrets" | "csp" | "images" | "versions" | "deps",
    severity: "high" | "medium" | "low" | "info",
    file?: string,
    line?: number,
    message: string,
    fix: string,
    accepted?: { reason: string, date: string },
  }>,
  notChecked: Array<{ group: string, what: string, why: string,
    standing?: true,           // a limit of the check itself, the same in every run
    asked?: true,              // something this run was told to do and could not: the run is then not ok
  }>,
  groups: { ran: string[], notRun: string[] },   // "ok" is of the groups that ran
  root: string,                                  // the folder that was audited, as text: the typed path written out
  trust: "own" | "untrusted",                    // untrusted: given the folder as a path, from another one
  notRead?: Array<{ path: string, reason: string,          // from outside: every entry of the folder that was not read,
    asked: boolean, folder: boolean }>,                     // however many. asked: it made the run not ok
  asked: string[],                               // with --deps in your own project: who the tools asked
  acceptance?: { applied: false, wouldAccept: number },   // an untrusted folder that ships borgo-audit.json
}
```

The exit code is `0`; `1` when a finding that is not accepted is at or above `--fail-on`, or when something the run was asked to do was not done (a file too large to read, a tool of `--deps` that did not answer or, on a folder audited from outside, was not started; from outside, anything of the folder that was not read and is not on the short list of what never is); and `2` when the command could not run - a flag it does not know, a folder that is not an app or an `--env` file it cannot read ([BORGO_E5002](errors.md#borgo_e5002)), a `borgo-audit.json` it cannot read ([BORGO_E5003](errors.md#borgo_e5003)) - then the object is `{ version, ok: false, error, code }`. CI can tell "unsafe" from "did not run", as with [`borgo openapi diff`](typed-bridge.md#comparing-two-documents-borgo-openapi-diff). A finding may carry `changed: true`: an acceptance is written for its id and file, and it is of something else.

### Accepting a finding

A finding that is a decision, not a mistake, is accepted in writing, so that CI can be strict without being noisy:

```bash
bunx borgo audit --accept config/compose-port-public@docker-compose.yml --reason "no proxy: the front is the public port"
```

That writes `borgo-audit.json` in the app's root, a file to commit, as `borgo upgrade --confirm` writes `borgo-upgrade.json`:

```json
{
  "version": 3,
  "accepted": {
    "config/compose-port-public@docker-compose.yml": {"reason":"no proxy: the front is the public port","date":"2026-12-27","salt":"9f2c61d0a4b7e3185c0d2e6f7a8b9c01","count":1,"pins":["5d0c9a1b7e3f2a64"]}
  }
}
```

A finding with a file is accepted for that file - `id@file`, as the report prints them - so accepting one place does not hide the next. The reason is required. An accepted finding stays in the report, marked with its reason, and out of the exit code. In CI: `bunx borgo audit --fail-on medium` after the build. `--accept` works in your own project only, and the file is applied there only: [a folder audited from outside](#what-it-executes-and-whom-it-asks) has its acceptances counted and not believed.

**An acceptance is of what was found, not of the id.** Each carries a pin for every finding it accepted: a short hash of the finding's evidence - the policy as written, the variable's name, the image, the kind of token, never a line number - under a random salt of its own. For a tracked environment file (`secrets/env-tracked`) the evidence is what the file holds: a line added to it later opens the finding again. A policy that changes after it was accepted, a second token in the same file, another weak secret in place of the accepted one: each is open again, with a message that says an acceptance was there, and `--accept` once more accepts it as it now is. A line that only moves stays accepted.

**The file holds nothing of a secret, and cannot be used to test guesses of one.** Where the evidence is a secret value, the pin takes one byte of a salted scrypt of it and nothing else: whoever reads the committed file can rule out 255 guesses of 256 and can confirm none. The cost is that one replaced secret in 256 goes unseen. A secret *added* does not: an acceptance also holds `count`, how many findings of that check in that file it covered, and one finding more reopens it - all of them, where the pins cannot say which one is new. So a second secret in an accepted file is always seen; a secret put in the place of an accepted one (the same count, the same check) still passes one time in 256. The count is of every finding of that check in the file, the ones past the five a report lists included. **An entry that says less than `--accept` writes is not an acceptance**: one with no `count`, with more pins than its count, with a field this does not know or a date that is not text is refused, with the file - a pin is of one finding, and a list of every possible pin would otherwise accept anything. A file of another shape - a hand-edited one, one of a version this does not know - is refused whole ([BORGO_E5003](errors.md#borgo_e5003), exit 2).

**Two branches, one file.** Each acceptance is one line with its own salt, and nothing else in the file is shared: when two branches each accept something, the merge keeps both lines - git does it alone unless the two lines touch, and then the resolution is "both". Neither side's pins depend on the other's. A file of the earlier shape, `"version": 2`, is refused: the command was never released with it.

### What it does not find

- **Anything in your code.** An injection, a missing authorization check, a loader that returns too much (of a page React hydrates the browser is given all of it; of a `hydrate = false` page what is drawn; what an action returns, always): nothing reads `pages/` or `api/`. [`borgo routes`](dev-experience.md#borgo-routes) shows which routes are guarded; the rest is review and tests.
- **The environment of the running server.** Only files are read. A variable set in a unit file, a platform's dashboard or a shell is invisible unless it is in a file given with `--env`.
- **A weak secret that is long enough.** A `SESSION_SECRET` of 32 bytes made of dictionary words or a keyboard walk passes, as does a 16-byte metrics token of one repeated word: there is no entropy rule. An environment file of another name (`.env.prod`, `prod.env`) that no compose file names is not read - it is listed by name, to give with `--env`.
- **A secret of a shape it does not know**, in a file whose name says nothing: a password in a source file, a token with no known prefix under an innocent name, a value the host gives by reference. And nothing of git's history: a secret removed in a later commit is still published.
- **Vulnerable dependencies, without `--deps`**; with it, what `bun audit` and `govulncheck` know, and nothing about the base image.
- **Whether a version is still supported upstream.** The floors are borgo's; Go's and Bun's own end-of-life dates need the network.
- **The proxy in front**: TLS, its headers, its limits. borgo reads no TLS key, so there is no key file to check.
- **A page's or a package's additions to the policy** beyond listing the origins: a package's from the lock, a page's from the text of its `csp` export. A policy a page builds in code is not read, and neither is one a proxy adds or replaces.
- **A server value in the bundle that was transformed**: split across strings, reversed, encrypted, compressed, or encoded as part of a longer text. And one in a served file larger than 8 MiB, or past the first 2,000 files of `public/`: both are said in the run.
- **Which compose files run together.** A `-f` chain is typed on a command line, not written in a file: each compose file is read as if it ran, none as overriding another, so a value one file sets and another unsets is reported. A compose file, Dockerfile or script named for development or tests is not read as production, whatever it is used for.
- **An environment written as code.** A value a script computes, a `valueFrom` of kubernetes, a Helm template, a Terraform or Ansible file, a CI workflow's `env:`, a `docker run -e` in a script outside the names above: the watched names found in the files that are read are listed under *not checked*; the other files are not opened for this.
- **Token shapes left out on purpose**, because they match too much that is not a secret: Stripe *test* keys, a bare 64-character hex string, a Twilio `SK…` key, a Cloudflare token (40 mixed characters with no prefix), a password in a source file under an innocent name. A Twilio auth token is 32 hex characters, as every MD5 is: it is found only with its account SID (`AC…`) before it on the same line or the line above, not alone, not first, not two lines away. A Mailgun key is found in its older `key-…` form only. A password in a web address is not found when it is shorter than 8 characters, percent-encoded, or the same as the user. A file named `.pem` or `.key` whose blocks are all public keys or certificates is not reported by its name; one in the binary form is, since it has no header to read.
- **A token written to look like an example.** The rules above that keep a README's placeholders quiet also keep quiet a real key that holds `example` or eight `x` in a row, a real Google key written as the `apiKey` of a Firebase web configuration or in the address of a Maps script, and a web token whose `exp` has passed. An `sk-` key or a Google key that is an argument of a call, an item of a list or a line of notes is found by its shape alone; what is still not found is one written as part of something longer - after a `/`, a `.` or a `#`, or as the stem of a file's name - an `sk-` key with no vendor label that happens to read like words and has no name of a key before it, and a Google key of a length other than 39 with no name before it.
- **A bun or a go that is not in the image's tag.** `FROM oven/bun:1` and `FROM golang:1-alpine` name a major version only: they are listed under *not checked*, since which release they are changes with every pull. An image of another name that carries bun (`imbios/bun-node:1.0.0-18`) and a bun installed by a `RUN curl … bun.sh/install | bash -s bun-v1.0.0` are not read at all: only the tags of `oven/bun` and `golang` are compared with the floors.
- **What a link names.** A symbolic link or a junction under `public/` or `pages/` is not followed - the server does serve what it names - and each is listed under *not checked* by name. A tracked link is listed the same way. Every file is read through one check: its path, with its links followed, has to be inside the audited folder. A name git lists through a junction (git on Windows does), or one with `..` in it, is not read and is listed as "paths that lead out of the audited folder".
- **A file whose name does not say what it is**: an environment file kept as `env.bak` or `dotenv`, a database dump, an archive. And a public DNS name that resolves to a private address (`10.0.0.1.nip.io`) among the hosts of pictures: nothing is resolved.
- **The files the tracked-files checks stop at**: in your own project, past the first MiB of a file, past 20,000 tracked files, past 20 seconds, through a link - each is said in the run. From outside the same bounds fail the run, and what is never read is the short list of "the walk has one rule" above: a token inside a picture, an archive or `node_modules` is not found. An alternate data stream of a file (NTFS: `README.md:secret.env`) is not a name the walk can list, and is not read. UTF-32 and other encodings are not decoded.
- **Whether the audited folder was honest about itself, when the command is started inside it**: see [what it executes](#what-it-executes-and-whom-it-asks).

A clean run is "none of the mistakes on this list", and no more.

## What borgo does not do

Deliberate omissions. Each is a policy decision that belongs to your app or your infrastructure, and pretending otherwise would be worse than the gap:

- **No lockout, and no rate limit you did not ask for beyond sign-in.** The login handler caps concurrent password hashing and sheds excess with `503` plus `Retry-After`, which stops a flood from starving the rest of the API, and it stops listening to an address after ten failed sign-ins in a minute (`BORGO_LOGIN_ATTEMPTS`), answering `429`. That covers one address guessing; a guesser spread over many, per-account lockout, and the choice of which other routes are limited are yours — in the reverse proxy, with [`borgo.Limit`](#rate-limiting-a-route-borgolimit) on a route, or in [`api/middleware.go`](middleware-and-authorization.md#rate-limiting).
- **No WAF, no bot detection, no captcha.**
- **No certificates of its own.** The front can [serve TLS](#tls-at-the-front) from files since 2.0, but it obtains none, renews none and redirects no port 80. Or terminate TLS at Caddy, nginx, or your load balancer: `borgo deploy init caddy` writes a config that runs as written on a certificate from Caddy's own local CA, and gets a public one after two edits: your domain, and the `tls internal` line deleted.
- **No policy about accounts.** `borgo.Auth` gives you the mechanics — hashing, session issuance, guards — over *your* user store, and the packages beside it give the rest as mechanics too: sign-in through a provider ([`oidc`](auth-and-sessions.md#signing-in-through-a-provider-borgooidc), [`saml`](auth-and-sessions.md#signing-in-through-a-saml-provider-borgosaml), [`ldap`](auth-and-sessions.md#signing-in-against-a-directory-borgoldap)) and, since 2.0, [a password reset and a confirmed address](account.md), [codes from an authenticator app](totp.md) and [passkeys](passkey.md). Which of them an account must have, and what each may bypass, is yours. See [auth and sessions](auth-and-sessions.md).
- **No secret management.** `SESSION_SECRET` and friends come from the environment; use your platform's secret store.
- **No audit log of its own.** `/metrics` counts requests by route and status; it is not an audit trail. [`Auth.OnEvent`](#an-audit-trail-authonevent) tells your code of every sign-in, and where that is written is yours.
- **No dependency scanning of its own.** [`borgo audit --deps`](#borgo-audit) runs `bun audit` and `govulncheck` where they are installed and reports what they answer; borgo keeps no list of vulnerabilities. The `borgo` package your binary links imports nothing outside the Go standard library (the module's one requirement, `golang.org/x/tools`, belongs to `borgogen`, a build-time tool), and the npm surface is small: that is the part borgo can control.

## Before you go live

- `SESSION_SECRET` set, 32+ random bytes, out of version control. An app whose `api/` uses sessions does not start without it; one that writes them elsewhere calls `borgo.UsesSessions` or confirms with a sign-in that works after the deploy.
- `SESSION_SECURE=1`, and TLS terminating in front of the app - or [at the front itself](#tls-at-the-front), where the cookies are `Secure` without being told.
- `borgo.CanSubscribe` registered in `api/` if the app uses WebSocket topics — without one every subscription is refused — and deciding by the session, never by how hard a topic name is to guess.
- CSRF left on (`BORGO_CSRF` unset in production), `<CsrfField />` in every `<form method="post">`, and `apiFetch` — not bare `fetch` — behind every browser `POST`/`PUT`/`PATCH`/`DELETE` to `/api/*`.
- The default CSP kept, or a custom one that still nonces or allows your own scripts — load a page and check the browser console for violations.
- Rate limiting for `/register` and anything expensive: in the proxy, or `borgo.Limit` on the route.
- `/healthz` wired to your monitor and `/readyz` to your balancer; if you enable `/metrics`, `BORGO_METRICS_TOKEN` set unless the port is reachable only from your own network.
- A backup and restore you have actually tested for whatever `DB_PATH` points at.
- [`bunx borgo audit`](#borgo-audit) after the build, for the items of this list a file can show; the others are still yours.

See [deploy](deploy.md) for the environment reference and the deployment layouts, and [auth and sessions](auth-and-sessions.md) for building login on top of this.
