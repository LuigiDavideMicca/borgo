# Counting visits without following anyone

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

**What is lost, next to Vercel Analytics and Speed Insights.** Umami covers the analytics half: page views, visitors, referrers, countries, browsers and devices, events. What it does not run for you is the other half, Speed Insights: the Core Web Vitals measured in your visitors' browsers - LCP, INP, CLS, with FCP and TTFB - per page, as the 75th percentile the field data is judged by. The browser half of that is Google's [`web-vitals`](https://github.com/GoogleChrome/web-vitals) library, a few kilobytes. It needs no React, so it goes in a [client entry](client-entries.md) that reports once per document load, and the root layout asks for it on every page:

```ts no-check
// client/vitals.ts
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

for (const on of [onCLS, onFCP, onINP, onLCP, onTTFB]) on(report);

// it outlives the page: a link may go on by data, without a document
export function onPage() {}
```

```tsx no-check
// pages/_layout.tsx
export const scripts = ["vitals"];
```

On pages that hydrate whole an entry makes [each link a page load](client-entries.md#beside-react-and-across-navigations): there, put the five calls in a `useEffect` of the root layout instead.

In Umami the event's data is there to filter and break down; the 75th percentile per page is a query of yours on its database, or an export. Without Umami the same callback can send to a route of the app: `apiFetch("/api/vitals", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(...) })` - `apiFetch` and not `navigator.sendBeacon`, which cannot carry the [CSRF header](security.md#api-routes) a browser holding a token is asked for - and a handler that checks the five names and a plausible number, wrapped in `borgo.Limit`, and logs one line, which a script like the one above aggregates. Two limits either way: the values are for full page loads, not for client navigations, as the library measures them; and they come from the visitors whose browsers report them, Chromium's for INP and LCP.

**Privacy, carefully.** A counter that sets no cookie and stores nothing on the visitor's device is outside the rule that makes most cookie banners necessary in the EU, which is about storing and reading on the device. That is not the end of it: Umami sees each visitor's address to place them in a country and tell visits apart, and the access log keeps it in the `client` field; both are personal data under the GDPR, which wants a lawful basis, a privacy page that says what is collected and for how long, and logs that are deleted on time. Whether a site needs a banner depends on everything else on it - an embedded video, a font from another host, a chat widget each bring their own. This is a description of how the pieces behave, not legal advice; the answer for a particular site is its owner's, or their lawyer's.
