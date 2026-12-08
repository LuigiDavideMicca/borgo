import type { LoaderContext } from "borgo-framework";
import { Image, Island } from "borgo-framework";
import piazzaShot from "@/images/showcase/piazza.png";
import { Scene } from "@/components/Scene";
import { AUTHOR, AUTHOR_GITHUB, AUTHOR_SITE, CASE_STUDY, COMMAND, DESCRIPTION, PIAZZA, PIAZZA_REPO, REPO, SITE, SPONSOR, seo } from "@/lib/site";

export const head = () => seo("/", "borgo");

// Not one byte of page JavaScript: the things on this page that move are
// islands, and each ships only itself.
export const hydrate = false;
// rendered once and shared for half a minute: the strip's numbers are a few seconds old on arrival, and the island brings them up to the second
export const revalidate = 30;

const QUICKSTART = `
bunx create-borgo@latest my-app
cd my-app
bun install
go mod tidy
bun run dev
`;

const GREET_GO = `
// asked by borgo.BindValid, after the body is decoded
func (a Arrival) Validate() error {
	bad := borgo.Invalid{}
	if strings.TrimSpace(a.Name) == "" {
		bad["name"] = "the gatekeeper needs a name"
	}
	if strings.EqualFold(a.From, "vercel") {
		bad["from"] = "you can stay, but you host yourself here"
	}
	return bad.OrNil()
}

//borgo:route POST /api/greet
func Greet(w http.ResponseWriter, r *http.Request) {
	a, err := borgo.BindValid[Arrival](r)
	if err != nil {
		borgo.BindError(w, err) // 422 {error, fields}
		return
	}
	borgo.JSON(w, http.StatusOK, welcome(a))
}
`;

const MODES: Array<{ write: string; name: string; what: string; weight: number; href: string }> = [
  { write: "nothing", name: "SSR", what: "Rendered on every request, streamed through Suspense.", weight: 100, href: "/docs/pages-and-routing" },
  { write: "export const revalidate = 300", name: "ISR", what: "Rendered once, cached and shared; rendered again when the clock runs out, or, with tags, the moment Go says the data changed.", weight: 100, href: "/docs/pages-and-routing#cached-pages" },
  { write: 'export const hydrate = "visible"', name: "Deferred", what: "Hydration waits until the marked part of the page scrolls into view.", weight: 100, href: "/docs/client-navigation#partial-hydration" },
  { write: '<Island name="Counter" />', name: "Islands", what: "Only that component's JavaScript, inside an otherwise static page. This page is built that way.", weight: 22, href: "/docs/client-navigation#islands" },
  { write: "export const hydrate = false", name: "Zero JS", what: "Server HTML only. Not one byte of JavaScript shipped.", weight: 0, href: "/docs/client-navigation" },
  { write: "export const prerender = true", name: "Static", what: "Baked to plain HTML by borgo export, for nginx or any CDN. No borgo process at all.", weight: 0, href: "/docs/deploy#static-export" },
];

const BOX: Array<{ title: string; say: string; href: string }> = [
  { title: "Layouts and streaming SSR", say: "A file is a route, a folder's _layout wraps it, and a slow part of a page streams in behind a Suspense boundary.", href: "/docs/pages-and-routing" },
  { title: "Form actions", say: "A form posts to the page that drew it and works with JavaScript off. With it on, the same form answers without a reload.", href: "/docs/pages-and-routing#form-actions" },
  { title: "SSE and typed WebSockets", say: "An event stream is a hub and a goroutine. A WebSocket topic carries payloads typed from the Go call that pushed them.", href: "/docs/realtime" },
  { title: "Sessions and auth", say: "Signed cookies, password hashing, login, logout and register handlers, CSRF on every action. The user store stays yours.", href: "/docs/auth-and-sessions" },
  { title: "Middleware, in both halves", say: "A guard in Go in front of the API and the pages, and one in TypeScript in front of loaders, props and actions.", href: "/docs/middleware-and-authorization" },
  { title: "A nonced CSP by default", say: "Security headers and a strict Content-Security-Policy are on from the first request, with a nonce per response.", href: "/docs/security" },
  { title: "A typed environment", say: "Variables declared once, validated before the server binds, typed at every read, and the same contract on the Go side.", href: "/docs/environment" },
  { title: "Health, readiness, metrics", say: "/healthz, /readyz with your own checks, a stop that drains, a request id on everything and metrics you can alert on.", href: "/docs/deploy#health-and-metrics" },
  { title: "Deploy files, written for you", say: "A Dockerfile in every scaffold, and borgo deploy init for Caddy, nginx, systemd or Compose.", href: "/docs/deploy" },
  { title: "Tests that say what they are about", say: "borgotest for handlers in Go, and loaderContext and actionContext for loaders and actions in TypeScript.", href: "/docs/testing" },
  { title: "A second instance", say: "FanOut and Deliver put the realtime relay on a bus of your choosing, so Push reaches every instance.", href: "/docs/more-than-one-instance" },
  { title: "PWA plumbing", say: "A manifest and a service worker from one command, served with the headers they need.", href: "/docs/pwa" },
];

// what 1.3 added for a public site, each on the same server and fetching
// nothing from another host
const NEW: Array<{ title: string; say: string; href: string }> = [
  { title: "A site in several languages", say: "A URL per language, next-intl message files used as-is, hreflang alternates in the head, and a check that every language has every key.", href: "/docs/i18n" },
  { title: "Catch-all routes and redirects", say: "One page for a path of any depth, and a table of moved URLs the Go server answers before anything is rendered.", href: "/docs/pages-and-routing#catch-all-routes" },
  { title: "The visitor's country", say: "From your CDN's header or a country database on the server, in Go, middleware and loaders. Nothing about the visitor leaves the server.", href: "/docs/middleware-and-authorization#the-visitors-country" },
  { title: "Fonts the app serves", say: "One command downloads a family into the app. A fallback matched to its metrics keeps the page from shifting when the font loads.", href: "/docs/fonts" },
  { title: "Images made at build time", say: "Every width in AVIF, WebP and the original, metadata stripped, and no image codec in the production container.", href: "/docs/images" },
  { title: "Social cards", say: "The image a shared link displays, drawn from JSX with the page's own data, one per page and per language.", href: "/docs/social-cards" },
  { title: "Sitemap, robots.txt and feeds", say: "Generated from your pages and data, with alternates for every language, on the origin you set.", href: "/docs/sitemaps-and-feeds" },
  { title: "Background jobs", say: "A queue in your own Postgres: enqueued in the same transaction as the change, retried with backoff, shut down cleanly with the server.", href: "/docs/jobs" },
];

const NOT: Array<{ title: string; say: string }> = [
  { title: "No React Server Components", say: "Loaders returning serialized props are the model, with a runtime small enough to read." },
  { title: "No edge or serverless targets", say: "One box, two processes, a reverse proxy. borgo will not deploy you to someone else's runtime." },
  { title: "No plugin system", say: "The framework is small enough that the extension mechanism is reading the source and changing it." },
  { title: "Auth is mechanics, not policy", say: "Cookies, hashing, handlers and CSRF are provided. The user store, OAuth and everything beyond stay in your hands." },
];

export async function loader({ api }: LoaderContext) {
  const [{ bench, version }, { hl }, status] = await Promise.all([import("@/content.gen"), import("@/lib/hl"), api("GET /api/status")]);
  const page = bench.scenarios.find((s) => s.id === "ssr-page");
  const rows = (page?.rows ?? []).map((r) => ({ app: r.app, label: r.label, median: r.median }));
  return {
    version,
    status,
    quickstart: hl(QUICKSTART, "bash"),
    greetGo: hl(GREET_GO, "go"),
    ssr: rows,
    drift: { count: bench.driftCount, of: bench.comparisons },
  };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

export default function Home({ version, status, quickstart, greetGo, ssr, drift }: Props) {
  const top = Math.max(1, ...ssr.map((r) => r.median));
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "SoftwareSourceCode",
        "@id": `${SITE}/#software`,
        name: "borgo",
        description: DESCRIPTION,
        url: SITE,
        codeRepository: REPO,
        programmingLanguage: ["TypeScript", "Go"],
        runtimePlatform: ["Bun", "Go"],
        license: "https://opensource.org/licenses/MIT",
        version,
        author: { "@id": `${AUTHOR_SITE}/#person` },
        maintainer: { "@id": `${AUTHOR_SITE}/#person` },
      },
      { "@type": "Person", "@id": `${AUTHOR_SITE}/#person`, name: AUTHOR, url: AUTHOR_SITE, sameAs: [AUTHOR_GITHUB] },
      { "@type": "WebSite", "@id": `${SITE}/#website`, url: SITE, name: "borgo", description: DESCRIPTION, inLanguage: "en", publisher: { "@id": `${AUTHOR_SITE}/#person` } },
    ],
  };

  return (
    <main className="home">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ld).replace(/</g, "\\u003c") }} />

      <section className="hero">
        <div className="hero-text">
          <p className="eyebrow">Open source · MIT · Self-hosted</p>
          <h1>
            The React framework you host <em>yourself</em>.
          </h1>
          <p className="lede">
            File-based React pages rendered on Bun. API routes written in Go. Types that cross from one to the other on their own. All of it on one box you
            control, with no platform underneath.
          </p>
          <div className="actions">
            <a className="btn primary" href="/docs/getting-started">
              Get started
              <span aria-hidden="true">→</span>
            </a>
            <button type="button" className="cmd" data-copy={COMMAND}>
              <span className="cmd-sign" aria-hidden="true">
                $
              </span>
              <code>{COMMAND}</code>
              <span className="cmd-copy" data-copy-label>
                Copy
              </span>
            </button>
          </div>
        </div>
        <div className="hero-scene">
          <Scene />
        </div>
        <div className="hero-strip">
          <Island name="Pulse" props={{ borgo: status.borgo, go: status.go, here: status.here, up: status.up }} />
        </div>
      </section>

      <section className="band" aria-labelledby="ideas-h">
        <div className="wrap">
          <p className="eyebrow" data-reveal>
            Three ideas
          </p>
          <h2 id="ideas-h" data-reveal>
            A village, not a platform.
          </h2>
          <div className="ideas">
            <article data-reveal>
              <span className="num">1</span>
              <h3>The pages are React</h3>
              <p>
                Unmodified React, one toolchain. Drop a file in <code>pages/</code> and it is a route, with loaders, layouts, form actions and client navigation.
                No fork, no compiler magic, no bundler config to own.
              </p>
            </article>
            <article data-reveal>
              <span className="num">2</span>
              <h3>The server is Go</h3>
              <p>
                A static binary on <code>net/http</code> answers the port: your API, your static files, your event streams. Bun renders the pages behind it.
                The process that pages you at 3 a.m. is the boring one.
              </p>
            </article>
            <article data-reveal>
              <span className="num">3</span>
              <h3>The types cross on their own</h3>
              <p>
                <code>borgogen</code> reads your handlers and writes the TypeScript: routes, responses, request bodies, WebSocket payloads. No OpenAPI spec to
                keep honest, because the code is the spec.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section className="band tinted" aria-labelledby="bridge-h">
        <div className="wrap">
          <p className="eyebrow" data-reveal>
            The typed bridge
          </p>
          <h2 id="bridge-h" data-reveal>
            Rename a field in Go. Watch the page stop compiling.
          </h2>
          <p className="sub" data-reveal>
            Take the three steps yourself. Hover a field to see where it lands on the other side.
          </p>
          <div data-reveal>
            <Island name="Bridge" client="visible" />
          </div>
          <p className="more" data-reveal>
            <a href="/docs/typed-bridge">How the bridge reads your Go, and where it stops →</a>
          </p>
        </div>
      </section>

      <section className="band" aria-labelledby="modes-h">
        <div className="wrap">
          <p className="eyebrow" data-reveal>
            Rendering
          </p>
          <h2 id="modes-h" data-reveal>
            Every page picks how it ships.
          </h2>
          <p className="sub" data-reveal>
            Here rendering strategy is one export, per page, and every mode keeps the same loaders, layouts and typed API client.
          </p>
          <ul className="modes">
            {MODES.map((m) => (
              <li key={m.name} data-reveal>
                <a href={m.href}>
                  <span className="mode-name">{m.name}</span>
                  <code>{m.write}</code>
                  <span className="mode-what">{m.what}</span>
                  <span className="mode-js" aria-hidden="true">
                    <i style={{ width: `${Math.max(m.weight, 3)}%` }} data-none={m.weight === 0 ? "" : undefined} />
                  </span>
                  <span className="mode-js-say">{m.weight === 0 ? "no JavaScript" : m.weight < 50 ? "one component's JavaScript" : "the page's JavaScript"}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="band tinted" aria-labelledby="gate-h">
        <div className="wrap split">
          <div>
            <p className="eyebrow" data-reveal>
              Try it, on this server
            </p>
            <h2 id="gate-h" data-reveal>
              The rules live in Go. The form just listens.
            </h2>
            <p className="sub" data-reveal>
              This form posts to a Go handler running on the machine that served you this page. Get it wrong: the answer is a <code>422</code> with a map of
              fields, and the page shows, beside each field, what Go said about it.
            </p>
            <div data-reveal>
              <Island name="Gate" client="visible" />
            </div>
          </div>
          <figure className="pane source" data-reveal>
            <figcaption>
              <span className="dot go" />
              api/greet.go, abridged
              <a className="verdict" href={`${REPO}/blob/main/site/api/greet.go`} rel="noopener">
                api/greet.go on GitHub
              </a>
            </figcaption>
            <pre className="code" data-lang="go">
              <code dangerouslySetInnerHTML={{ __html: greetGo }} />
            </pre>
          </figure>
        </div>
      </section>

      <section className="band" aria-labelledby="box-h">
        <div className="wrap">
          <p className="eyebrow" data-reveal>
            In the box
          </p>
          <h2 id="box-h" data-reveal>
            Everything else you expect is a file convention.
          </h2>
          <ul className="box">
            {BOX.map((b) => (
              <li key={b.title} data-reveal>
                <a href={b.href}>
                  <h3>{b.title}</h3>
                  <p>{b.say}</p>
                  <span className="go" aria-hidden="true">
                    Read →
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="band tinted" aria-labelledby="new-h">
        <div className="wrap">
          <p className="eyebrow" data-reveal>
            New in 1.3
          </p>
          <h2 id="new-h" data-reveal>
            What a public site needs, from the same box.
          </h2>
          <p className="sub" data-reveal>
            The pieces a site usually gets from its host. Each stays off until you add the file or the setting it reads. This site uses five of them: its fonts, its
            images, the card shown when a link to it is shared, its sitemap and robots.txt, and a feed of releases.
          </p>
          <ul className="box">
            {NEW.map((b) => (
              <li key={b.title} data-reveal>
                <a href={b.href}>
                  <h3>{b.title}</h3>
                  <p>{b.say}</p>
                  <span className="go" aria-hidden="true">
                    Read →
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <p className="more" data-reveal>
            <a href="https://github.com/LuigiDavideMicca/borgo/releases/tag/v1.3.0" rel="noopener">
              The release notes, with everything else that changed →
            </a>
          </p>
        </div>
      </section>

      <section className="band" aria-labelledby="start-h">
        <div className="wrap split even">
          <div>
            <p className="eyebrow" data-reveal>
              Quickstart
            </p>
            <h2 id="start-h" data-reveal>
              Five lines to a running app.
            </h2>
            <p className="sub" data-reveal>
              You need{" "}
              <a href="https://bun.sh" rel="noopener">
                Bun
              </a>{" "}
              1.4.5 or later and{" "}
              <a href="https://go.dev" rel="noopener">
                Go
              </a>{" "}
              1.27.4 or later. Three templates: <code>base</code> is a tour of loaders, actions, islands and SSE; <code>minimal</code> is one page and one route;{" "}
              <code>full</code> is notes on SQLite with auth, middleware, a cached page and typed WebSockets.
            </p>
            <p className="more" data-reveal>
              <a href="/docs/getting-started">From here to a working feature, in about half an hour →</a>
            </p>
          </div>
          <figure className="pane term" data-reveal data-copy-root>
            <figcaption>
              <span className="dots3" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              your terminal
              <button type="button" className="copy" data-copy>
                <span data-copy-label>Copy</span>
              </button>
            </figcaption>
            <pre className="code" data-lang="bash">
              <code dangerouslySetInnerHTML={{ __html: quickstart }} />
            </pre>
          </figure>
        </div>
      </section>

      <section className="band tinted" aria-labelledby="piazza-h">
        <div className="wrap split even">
          <a className="shot" href={PIAZZA} rel="noopener" data-reveal aria-label="piazza, running at piazza.luigimicca.com">
            <span className="shot-bar" aria-hidden="true">
              <i />
              <i />
              <i />
              <b>piazza.luigimicca.com</b>
            </span>
            <Image src={piazzaShot} alt="A room in piazza: the village skyline above, rooms on the left, a conversation with reactions" sizes="(min-width: 901px) 34rem, 100vw" />
          </a>
          <div>
            <p className="eyebrow" data-reveal>
              Built with borgo
            </p>
            <h2 id="piazza-h" data-reveal>
              piazza: a whole team chat, on one small server.
            </h2>
            <p className="sub" data-reveal>
              Workspaces, rooms, threads, files, search, realtime, a second step at sign-in, sign-in through an identity provider, bots and webhooks, in nine languages. It is the
              largest thing built with borgo, and its stress test: what was hard to build there changed the framework.
            </p>
            <p className="actions" data-reveal>
              <a className="btn primary" href={PIAZZA} rel="noopener">
                Open piazza
              </a>
              <a className="btn" href={PIAZZA_REPO} rel="noopener">
                Read its source
              </a>
              <a className="btn ghost" href="/showcase">
                See the showcase
              </a>
            </p>
          </div>
        </div>
      </section>

      <section className="band" aria-labelledby="bench-h">
        <div className="wrap split even">
          <div>
            <p className="eyebrow" data-reveal>
              Measured, with the biases first
            </p>
            <h2 id="bench-h" data-reveal>
              Server-rendered pages, per second.
            </h2>
            <p className="sub" data-reveal>
              One laptop, a harness written by borgo's own author, and {drift.count} of {drift.of} comparisons that drifted between two sweeps by more than their
              own noise. The three documents are not the same size either. Read it for what it is, then run it yourself.
            </p>
            <p className="more" data-reveal>
              <a href="/benchmarks">Every scenario, including the ones borgo does not win →</a>
            </p>
          </div>
          <ul className="bars" data-reveal aria-label="Requests per second for a server-rendered page, median of two sweeps">
            {ssr.map((r) => (
              <li key={r.app} data-own={r.app === "borgo" ? "" : undefined}>
                <span className="bar-name">{r.label.replace(/\s*\(.*\)$/, "")}</span>
                <span className="bar-track">
                  <i style={{ width: `${(r.median / top) * 100}%` }} />
                </span>
                <span className="bar-num">
                  {fmt(r.median)} <small>req/s</small>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="band tinted" aria-labelledby="not-h">
        <div className="wrap">
          <p className="eyebrow" data-reveal>
            Said plainly
          </p>
          <h2 id="not-h" data-reveal>
            What borgo is not.
          </h2>
          <p className="sub" data-reveal>
            Everything here is a deliberate choice, with its reason and its bill attached.
          </p>
          <ul className="nots">
            {NOT.map((n) => (
              <li key={n.title} data-reveal>
                <h3>{n.title}</h3>
                <p>{n.say}</p>
              </li>
            ))}
          </ul>
          <p className="more" data-reveal>
            <a href="/docs/why">Every position, argued: why borgo works this way →</a>
          </p>
        </div>
      </section>

      <section className="band" aria-labelledby="sponsor-h" id="sponsor">
        <div className="wrap split even">
          <div>
            <p className="eyebrow" data-reveal>
              Sponsors
            </p>
            <h2 id="sponsor-h" data-reveal>
              Free. If you build on it, help keep it maintained.
            </h2>
            <p className="sub" data-reveal>
              borgo is free and MIT-licensed. If your team builds on it, sponsoring it pays for the time that keeps it maintained: the releases, the security
              fixes, the docs.
            </p>
            <p className="actions" data-reveal>
              <a className="btn primary" href={SPONSOR} rel="noopener">
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d="M8 14.2S1.6 10.4 1.6 5.9A3.3 3.3 0 0 1 8 4.6a3.3 3.3 0 0 1 6.4 1.3c0 4.5-6.4 8.3-6.4 8.3Z" fill="currentColor" />
                </svg>
                Sponsor borgo on GitHub
              </a>
              <a className="btn ghost" href={REPO} rel="noopener">
                Or give it a star
              </a>
            </p>
          </div>
          <div className="sponsors" data-reveal>
            <p className="sponsors-h">The sponsors</p>
            <a className="sponsors-empty" href={SPONSOR} rel="noopener">
              <span className="sponsors-seat" aria-hidden="true">
                +
              </span>
              <span>
                <b>Nobody yet.</b> Be the first, and your name goes here.
              </span>
            </a>
          </div>
        </div>
      </section>

      <section className="closing" aria-labelledby="close-h">
        <div className="wrap">
          <img src="/logo.svg" alt="" width={96} height={96} className="crest" data-reveal />
          <h2 id="close-h" data-reveal>
            Small, self-governing, <em>self-hosted</em>.
          </h2>
          <p className="sub" data-reveal>
            You can read the whole thing: roughly thirty thousand lines of TypeScript and Go, comments included, with the reasoning threaded through them.
          </p>
          <p className="actions" data-reveal>
            <a className="btn primary" href="/docs/getting-started">
              Get started
            </a>
            <a className="btn" href={REPO} rel="noopener">
              Star it on GitHub
            </a>
          </p>
          <p className="by" data-reveal>
            Built by{" "}
            <a href={AUTHOR_SITE} rel="author noopener">
              {AUTHOR}
            </a>
            . The case study,{" "}
            <a href={CASE_STUDY} rel="noopener">
              why borgo exists and what building it taught him
            </a>
            , is on his site.
          </p>
        </div>
      </section>
    </main>
  );
}
