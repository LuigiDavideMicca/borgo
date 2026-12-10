import type { HeadContext } from "borgo-framework";
import { href, Image } from "borgo-framework";
import piazzaShot from "@/images/showcase/piazza.png";
import piazzaNight from "@/images/showcase/piazza-night.png";
import { ISSUES, PIAZZA, PIAZZA_REPO, REPO, SOURCE_OF_SITE, seo } from "@/lib/site";

const WORDS = "What is built with borgo: piazza, a self-hosted team chat in nine languages, this site, and the example app the framework's own tests run against.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/showcase"), "Showcase", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

const PIAZZA_HAS = [
  "Workspaces, rooms, private rooms and direct conversations",
  "Threads, reactions, polls, reminders and messages sent later",
  "Files, a PDF preview, and search with filters",
  "Realtime over WebSockets, and web push",
  "A second step at sign-in, sign-in through an identity provider over OIDC, a record of what was done",
  "Bots and webhooks, against the same API the pages use",
  "Nine languages, rendered on the server",
  "One command to install, on a machine with Docker",
];

export default function Showcase() {
  return (
    <main className="showcase">
      <header className="page-head">
        <p className="eyebrow">Showcase</p>
        <h1>
          Built with borgo, <em>and run in the open</em>.
        </h1>
        <p className="lede">A framework is a claim until something real stands on it. These do, and you can read every line of each.</p>
      </header>

      <section className="wrap feature">
        <a className="shot" href={PIAZZA} rel="noopener" aria-label="piazza, running at piazza.luigimicca.com">
          <span className="shot-bar" aria-hidden="true">
            <i />
            <i />
            <i />
            <b>piazza.luigimicca.com</b>
          </span>
          <Image src={piazzaShot} alt="A room in piazza: the village skyline above, rooms on the left, a conversation with reactions" sizes="(min-width: 901px) 38rem, 100vw" priority />
        </a>
        <div className="feature-text">
          <h2>piazza</h2>
          <p className="sub">
            Workspace chat you host yourself. It began as a way to find out what breaks, and what is missing, when something real is built on borgo the way a stranger
            would build it: from the registry, reading the docs and not the framework's source.
          </p>
          <ul className="ticks">
            {PIAZZA_HAS.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="actions">
            <a className="btn primary" href={PIAZZA} rel="noopener">
              Open piazza
            </a>
            <a className="btn" href={PIAZZA_REPO} rel="noopener">
              Read its source
            </a>
            <a className="btn ghost" href={`${PIAZZA_REPO}/blob/main/FRICTION.md`} rel="noopener">
              What building it changed in borgo
            </a>
          </p>
        </div>
      </section>

      <section className="wrap feature flip">
        <a className="shot" href={PIAZZA} rel="noopener" aria-label="piazza after dark, running at piazza.luigimicca.com">
          <span className="shot-bar" aria-hidden="true">
            <i />
            <i />
            <i />
            <b>piazza.luigimicca.com</b>
          </span>
          <Image src={piazzaNight} alt="The same room after dark: the square keeps the visitor's hour" sizes="(min-width: 901px) 38rem, 100vw" />
        </a>
        <div className="feature-text">
          <h2>The friction log</h2>
          <p className="sub">
            Every place where borgo got in piazza's way was written down as it happened, and many of them were answered in a release. A layout that loads its own data, and a session
            for a request the app authenticated its own way, are two of them: each exists because piazza needed it.
          </p>
          <p className="actions">
            <a className="btn" href={`${PIAZZA_REPO}/blob/main/FRICTION.md`} rel="noopener">
              Read the log
            </a>
          </p>
        </div>
      </section>

      <section className="wrap" aria-labelledby="also-h">
        <h2 id="also-h" className="also">
          Also built with borgo
        </h2>
        <ul className="box three">
          <li>
            <a href={SOURCE_OF_SITE} rel="noopener">
              <h3>This site</h3>
              <p>
                A borgo app from the published packages: pages that ship no page bundle, five islands, a Go process that answers the port, and the docs
                and the changelog rendered from the repository's Markdown as content collections. On 1.4 since the day 1.4 shipped.
              </p>
              <span className="go" aria-hidden="true">
                Its source →
              </span>
            </a>
          </li>
          <li>
            <a href={`${REPO}/tree/main/examples/tasks`} rel="noopener">
              <h3>The tasks example</h3>
              <p>The app the framework's own end-to-end tests drive: loaders, actions, auth, middleware, a cached page, islands, SSE and WebSockets in one place.</p>
              <span className="go" aria-hidden="true">
                Its source →
              </span>
            </a>
          </li>
          <li>
            <a href={href("/benchmarks")}>
              <h3>The benchmark apps</h3>
              <p>The same routes written in borgo, Next.js, Astro, Hono, Elysia, Express, Fastify and plain Go, checked against one contract. Only the three that render pages take the page scenario.</p>
              <span className="go" aria-hidden="true">
                The numbers →
              </span>
            </a>
          </li>
        </ul>
      </section>

      <section className="closing">
        <div className="wrap">
          <h2>
            Built something <em>on borgo</em>?
          </h2>
          <p className="sub">Open an issue with the address and a line about it, and it goes on this page.</p>
          <p className="actions">
            <a className="btn primary" href={ISSUES} rel="noopener">
              Open an issue
            </a>
          </p>
        </div>
      </section>
    </main>
  );
}
