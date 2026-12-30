import type { Head, HeadContext, LoaderContext } from "borgo-framework";
import { content, href, Image, Island } from "borgo-framework";
import piazzaShot from "@/images/showcase/piazza.png";
import { Scene } from "@/components/Scene";
import { version } from "@/lib/releases";
import { AUTHOR, AUTHOR_GITHUB, AUTHOR_SITE, CASE_STUDY, COMMAND, DESCRIPTION, PIAZZA, PIAZZA_REPO, RELEASES, REPO, SPONSOR, doc, seo } from "@/lib/site";

// Not one byte of page JavaScript: the things on this page that move are
// islands, and each ships only itself.
export const hydrate = false;
// rendered once and shared for half a minute: the strip's numbers are a few seconds old on arrival, and the island brings them up to the second
export const revalidate = 30;

const MODES: Array<{ write: string; name: string; what: string; weight: number; href: string }> = [
  { write: "nothing", name: "SSR", what: "Rendered on every request, streamed through Suspense.", weight: 100, href: doc("pages-and-routing") },
  { write: "export const revalidate = 300", name: "ISR", what: "Rendered once, cached and shared; rendered again when the clock runs out, or, with tags, the moment Go says the data changed.", weight: 100, href: doc("pages-and-routing", "cached-pages") },
  { write: 'export const hydrate = "visible"', name: "Deferred", what: "Hydration waits until the marked part of the page scrolls into view.", weight: 100, href: doc("client-navigation", "partial-hydration") },
  { write: '<Island name="Counter" />', name: "Islands", what: "Only that component's JavaScript, inside an otherwise static page. This page is built that way.", weight: 22, href: doc("client-navigation", "islands") },
  { write: "export const hydrate = false", name: "Zero JS", what: "Server HTML only. Not one byte of JavaScript shipped.", weight: 0, href: doc("client-navigation") },
  { write: "export const prerender = true", name: "Static", what: "Baked to plain HTML by borgo export, for nginx or any CDN. No borgo process at all.", weight: 0, href: doc("deploy", "static-export") },
];

const APP_BOX: Array<{ title: string; say: string; href: string }> = [
  { title: "Layouts and streaming SSR", say: "A file is a route, a folder's _layout wraps it, and a slow part of a page streams in behind a Suspense boundary.", href: doc("pages-and-routing") },
  { title: "Form actions", say: "A form posts to the page that drew it and works with JavaScript off. With it on, the same form answers without a reload.", href: doc("pages-and-routing", "form-actions") },
  { title: "SSE and typed WebSockets", say: "An event stream is a hub and a goroutine. A WebSocket topic carries payloads typed from the Go call that pushed them.", href: doc("realtime") },
  { title: "Sessions and auth", say: "Signed cookies, password hashing, login, logout and register handlers, CSRF on every action. The user store stays yours.", href: doc("auth-and-sessions") },
  { title: "Middleware, in both halves", say: "A guard in Go in front of the API and the pages, and one in TypeScript in front of loaders, props and actions.", href: doc("middleware-and-authorization") },
  { title: "A nonced CSP by default", say: "Security headers and a strict Content-Security-Policy are on from the first request, with a nonce per response.", href: doc("security") },
  { title: "A typed environment", say: "Variables declared once, validated before the server binds, typed at every read, and the same contract on the Go side.", href: doc("environment") },
  { title: "Health, readiness, metrics", say: "/healthz, /readyz with your own checks, a stop that drains, a request id on everything and metrics you can alert on.", href: doc("deploy", "health-and-metrics") },
  { title: "Deploy files, written for you", say: "A Dockerfile in every scaffold, and borgo deploy init for Caddy, nginx, systemd or Compose.", href: doc("deploy") },
  { title: "Tests that say what they are about", say: "borgotest for handlers in Go, and loaderContext and actionContext for loaders and actions in TypeScript.", href: doc("testing") },
  { title: "A second instance", say: "FanOut and Deliver put the realtime relay on a bus of your choosing, so Push reaches every instance.", href: doc("more-than-one-instance") },
];

// what 1.7 added: off until asked for, except the pictures, which an app
// without sharp gets by itself
const NEW: Array<{ title: string; say: string; href: string }> = [
  { title: "Pages on more than one core", say: "BORGO_RENDER_PROCESSES=2 runs two render processes behind the one Go front, and each request goes to the less busy one. The page cache and the limits stay shared; variables in your page modules do not.", href: doc("deploy", "more-than-one-core-for-the-pages") },
  { title: "Switched off when idle", say: "borgo deploy init fly and borgo deploy init cloudrun write the platform's configuration, for the image your Dockerfile already builds. An app with cron or jobs keeps one instance on.", href: doc("deploy", "switched-off-when-idle-fly-cloud-run") },
  { title: "Every module of a folder", say: "import.meta.glob imports them all in one line, on the server and in the browser.", href: doc("recipe-import-glob") },
  { title: "Pictures without sharp", say: "In an app without sharp, Bun now makes each picture in several sizes, in WebP and its own format. With sharp nothing changes, and you still get AVIF.", href: doc("images", "the-encoder") },
];

// what 1.6 added: in the box since, beside the rest
const SINCE_1_6: Array<{ title: string; say: string; href: string }> = [
  { title: "An app on the desktop and the phone", say: "Declared once, in pwa.ts: the page drawn into the title bar, shortcuts, the iPhone's icon and start screens, and useInstall, which tells you how the visitor's browser installs the app.", href: doc("pwa", "on-a-desk") },
  { title: "Sign-in with a company account", say: "borgo/saml for a company's identity provider and borgo/ldap for its directory, both ending in borgo's own session. Separate Go modules: an app that does not import them downloads nothing extra.", href: doc("auth-and-sessions", "signing-in-through-a-saml-provider-borgosaml") },
  { title: "Themes of your own", say: "A theme that turns dark between two hours of the visitor's clock, extra choices such as density or contrast, and pages painted in the theme saved with an account.", href: doc("theme") },
  { title: "Fewer writes, fewer sockets", say: "borgo.Coalesce gathers the events of a busy topic into one write per socket, and a page's subscriptions marked shared use one WebSocket between them.", href: doc("realtime", "a-busy-topic") },
];

// what 1.4 added: in the box since, beside the rest
const SINCE_1_4: Array<{ title: string; say: string; href: string }> = [
  { title: "Content in Markdown", say: "A folder of Markdown is a collection: its frontmatter checked by your schema, its code coloured, its images sized, and every link it makes checked when the app builds.", href: doc("content") },
  { title: "Light and dark, with no flash", say: "The visitor's theme is a cookie the server reads, so a page leaves the server already painted in it. No script in the head, and the toggle works with JavaScript off.", href: doc("theme") },
  { title: "Several sites from one process", say: "One app answers under several names, each with its own origin, sitemap, feeds, cards and analytics.", href: doc("sites") },
  { title: "A CDN in front, or a mirror of your own", say: "Pages a CDN may keep and a purge that reaches it, or a second small borgo near the visitors that keeps what the app shares with everybody.", href: doc("cdn") },
  { title: "Web Vitals from real visitors", say: "LCP, INP and CLS measured in your visitors' browsers and written on /metrics by route and device. No cookie, and nothing sent to anyone else.", href: doc("deploy", "web-vitals-from-real-visitors") },
  { title: "The whole site, checked", say: "borgo check crawls the production build and opens it at a phone's width, and reports a broken link, a missing canonical, a page wider than the screen.", href: doc("testing", "the-whole-site-borgo-check") },
  { title: "Scheduled jobs and migrations", say: "borgo.Cron runs work on a schedule, each run in one instance only. Package migrate keeps the schema current from ordered SQL files, on Postgres or SQLite.", href: doc("cron") },
  { title: "Files in a bucket", say: "Uploads stored in a directory or in S3-compatible storage through one interface, received as they stream, and downloaded from an address that expires.", href: doc("storage") },
  { title: "Sign-in through a provider", say: "OpenID Connect, ending in borgo's own session: the code flow with PKCE, and the ID token checked against the provider's keys.", href: doc("auth-and-sessions", "signing-in-through-a-provider-borgooidc") },
  { title: "Scripts that are not React", say: "A widget in Vue, Solid or Svelte, or plain DOM code, bundled from client/ with a hashed name and the page's nonce, and loaded only where a page asks for it.", href: doc("client-entries") },
  { title: "Typed links and structured data", say: "href() is checked against your pages by the compiler, a page's head takes JSON-LD, and llms.ts and IndexNow tell language models and search engines what is there.", href: doc("pages-and-routing", "links-to-pages") },
  { title: "Coming from Next.js", say: "A guide written while moving a real site: what each convention of the App Router and next-intl becomes in borgo, and what changes on the way.", href: doc("porting-from-nextjs") },
];

// what 1.3 added for a public site: in the box since, beside the rest
const SITE_BOX: Array<{ title: string; say: string; href: string }> = [
  { title: "A site in several languages", say: "A URL per language, next-intl message files used as-is, hreflang alternates in the head, and a check that every language has every key.", href: doc("i18n") },
  { title: "Catch-all routes and redirects", say: "One page for a path of any depth, and a table of moved URLs the Go server answers before anything is rendered.", href: doc("pages-and-routing", "catch-all-routes") },
  { title: "The visitor's country", say: "From your CDN's header or a country database on the server, in Go, middleware and loaders. Nothing about the visitor leaves the server.", href: doc("middleware-and-authorization", "the-visitors-country") },
  { title: "Fonts the app serves", say: "One command downloads a family into the app. A fallback matched to its metrics keeps the page from shifting when the font loads.", href: doc("fonts") },
  { title: "Images made at build time", say: "Every width in AVIF, WebP and the original, metadata stripped, and no image codec in the production container.", href: doc("images") },
  { title: "Social cards", say: "The image a shared link displays, drawn from JSX with the page's own data, one per page and per language.", href: doc("social-cards") },
  { title: "Sitemap, robots.txt and feeds", say: "Generated from your pages and data, with alternates for every language, on the origin you set.", href: doc("sitemaps-and-feeds") },
  { title: "Background jobs", say: "A queue in your own Postgres: enqueued in the same transaction as the change, retried with backoff, shut down cleanly with the server.", href: doc("jobs") },
];

const BOX = [...APP_BOX, ...SITE_BOX, ...SINCE_1_4, ...SINCE_1_6];

const NOT: Array<{ title: string; say: string }> = [
  { title: "No React Flight", say: "Server components run on borgo's own engine, when you ask for it. Libraries that need React's protocol for them do not work here." },
  { title: "No edge or serverless targets", say: "One box, two processes, a reverse proxy. borgo will not deploy you to someone else's runtime." },
  { title: "Packages add, and never change", say: "Code from elsewhere can add pages, routes, tables and jobs, listed in a file of yours. It gets no hook into your own pages and handlers." },
  { title: "Auth is mechanics, not policy", say: "Cookies, hashing, handlers, CSRF and sign-in through an OpenID Connect provider are provided. The user store, and who may do what, stay in your hands." },
];

export async function loader({ api }: LoaderContext) {
  const status = await api("GET /api/status");
  // the newest campaign of bench/results, as content.ts's schema cut it down
  const bench = content.getCollection("bench")[0]?.data;
  if (!bench) throw new Error("no benchmark run in bench/results");
  const page = bench.scenarios.find((s) => s.id === "ssr-page");
  const rows = (page?.rows ?? []).map((r) => ({ app: r.app, label: r.label, median: r.median }));
  return {
    version: version(),
    status,
    // the two blocks of code are Markdown of content/snippets, coloured by the build
    quickstart: content.getEntry("snippets", "quickstart")!.html,
    greetGo: content.getEntry("snippets", "greet")!.html,
    ssr: rows,
    drift: { count: bench.driftCount, of: bench.comparisons },
  };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

export const head = ({ version }: Props, ctx: HeadContext): Head => {
  const { origin } = ctx;
  return {
    ...seo(ctx, href("/"), "borgo"),
    // what a search engine reads about the project beyond the page's text
    jsonLd: origin
      ? {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "SoftwareSourceCode",
              "@id": `${origin}/#software`,
              name: "borgo",
              description: DESCRIPTION,
              url: origin,
              codeRepository: REPO,
              programmingLanguage: ["TypeScript", "Go"],
              runtimePlatform: ["Bun", "Go"],
              license: "https://opensource.org/licenses/MIT",
              version,
              author: { "@id": `${AUTHOR_SITE}/#person` },
              maintainer: { "@id": `${AUTHOR_SITE}/#person` },
            },
            { "@type": "Person", "@id": `${AUTHOR_SITE}/#person`, name: AUTHOR, url: AUTHOR_SITE, sameAs: [AUTHOR_GITHUB] },
            { "@type": "WebSite", "@id": `${origin}/#website`, url: origin, name: "borgo", description: DESCRIPTION, inLanguage: "en", publisher: { "@id": `${AUTHOR_SITE}/#person` } },
          ],
        }
      : [],
  };
};

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

export default function Home({ status, quickstart, greetGo, ssr, drift }: Props) {
  const top = Math.max(1, ...ssr.map((r) => r.median));
  return (
    <main className="home">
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
            <a className="btn primary" href={doc("getting-started")}>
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
            <a href={doc("typed-bridge")}>How the bridge reads your Go, and where it stops →</a>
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
            <div dangerouslySetInnerHTML={{ __html: greetGo }} />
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
            New in 1.7
          </p>
          <h2 id="new-h" data-reveal>
            More cores for your pages, and an app that sleeps when idle.
          </h2>
          <p className="sub" data-reveal>
            1.7 requires Bun 1.5 or later. On the repository's example app, measured on a laptop, a second render process takes an uncached page that reads from the API
            from 2,774 to 4,176 requests a second, and a container starts and answers its first page in about half a second. Most of the release is another bug hunt,
            and four of its fixes close leaks of server code or sign-in data: read the release notes before you upgrade. Your existing calls still work, and the two new
            ways to run an app are off until you choose them.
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
            <a href={`${RELEASES}/tag/v1.7.0`} rel="noopener">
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
              1.5 or later and{" "}
              <a href="https://go.dev" rel="noopener">
                Go
              </a>{" "}
              1.27.5 or later. Four templates: <code>base</code> is a tour of loaders, actions, islands and SSE; <code>minimal</code> is one page and one route;{" "}
              <code>full</code> is notes on SQLite with auth, middleware, a cached page and typed WebSockets; <code>site</code> is a public website, every page
              zero-JS and cached.
            </p>
            <p className="more" data-reveal>
              <a href={doc("getting-started")}>From here to a working feature, in about half an hour →</a>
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
            <div dangerouslySetInnerHTML={{ __html: quickstart }} />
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
              <a className="btn ghost" href={href("/showcase")}>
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
              <a href={href("/benchmarks")}>Every scenario, including the ones borgo does not win →</a>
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
            <a href={doc("why")}>Every position, argued: why borgo works this way →</a>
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
            The source is there to read, in TypeScript and Go, with a comment line for every four of code saying why.
          </p>
          <p className="actions" data-reveal>
            <a className="btn primary" href={doc("getting-started")}>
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
