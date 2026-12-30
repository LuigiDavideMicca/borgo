import type { ReactNode } from "react";
import type { Head, HeadContext, LoaderContext } from "borgo-framework";
import { content, href, Image, Island } from "borgo-framework";
import piazzaShot from "@/images/showcase/piazza.png";
import { BuildingOf, HOUSES, LastHill, LIVE, Plan, Scene } from "@/components/Scene";
import { Team } from "@/components/Team";
import { PLACES } from "@/components/walls";
import { version } from "@/lib/releases";
import { AUTHOR, AUTHOR_GITHUB, AUTHOR_SITE, CASE_STUDY, COMMAND, DESCRIPTION, PIAZZA, PIAZZA_REPO, REPO, SPONSOR, doc, seo } from "@/lib/site";

// A server page, drawn by Intarsio (package.json): the browser is sent it
// finished, and code for the pieces that move alone. There are four of them,
// a "use client" component and three islands, and the village at the top has
// one yellow house for each (LIVE, in components/Scene.tsx).
export const hydrate = false;
// drawn once and shared for half a minute: the figures under "Follow a
// request" are a few seconds old on arrival, and their island brings them up to the second
export const revalidate = 30;

export async function loader({ api }: LoaderContext) {
  const status = await api("GET /api/status");
  // the newest campaign of bench/results, as content.ts's schema cut it down
  const bench = content.getCollection("bench")[0]?.data;
  if (!bench) throw new Error("no benchmark run in bench/results");
  const rows = (id: string) => new Map((bench.scenarios.find((s) => s.id === id)?.rows ?? []).map((r) => [r.app, r.median]));
  const [pages, files] = [rows("ssr-page"), rows("static-asset")];
  const of = (from: Map<string, number>, app: string) => {
    const value = from.get(app);
    if (value === undefined) throw new Error(`the newest benchmark run has no figure for ${app}`);
    return Math.round(value);
  };
  return {
    version: version(),
    status,
    bench: {
      day: bench.capturedAt.slice(0, 10),
      drift: bench.driftCount,
      of: bench.comparisons,
      pages: { borgo: of(pages, "borgo"), astro: of(pages, "astro"), next: of(pages, "nextjs") },
      files: { borgo: of(files, "borgo"), elysia: of(files, "elysia") },
    },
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

const fmt = (n: number) => n.toLocaleString("en-US");
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const Out = ({ to, children }: { to: string; children: ReactNode }) => (
  <a href={to} rel="noopener">
    {children}
  </a>
);

/** a block of content/snippets, coloured by the build */
const Snippet = ({ id, copy }: { id: string; copy?: boolean }) => {
  const html = content.getEntry("snippets", id)?.html;
  if (!html) throw new Error(`content/snippets/${id}.md is not there`);
  return (
    <div className="snip" data-copy-root={copy ? "" : undefined}>
      <div dangerouslySetInnerHTML={{ __html: html }} />
      {copy && (
        <button type="button" className="copy" data-copy="">
          <span data-copy-label="">Copy</span>
        </button>
      )}
    </div>
  );
};

const STORIES: Array<{ title: string; steps: Array<[where: string, what: ReactNode]> }> = [
  {
    title: "A page nobody has asked for yet",
    steps: [
      ["Go front", "Go answers the port. It has no copy of this page, so it asks Bun."],
      ["Bun + Intarsio", "The engine draws the whole page. What it needs to know, it asks your API."],
      ["Your API and the database", "Your Go handler reads the rows and answers. borgo has written the TypeScript type of that answer."],
      ["Cache", <>The finished page goes out. If it says <code>revalidate</code>, Go keeps a copy.</>],
    ],
  },
  {
    title: "The same page, a second later",
    steps: [
      ["Go front", "Go has a copy of this page that is still good."],
      ["Cache", "The copy goes out. Bun is not asked, and neither is your database."],
    ],
  },
  {
    title: "Somebody saves a form",
    steps: [
      ["Go front", "Go checks that the form was sent from your own site."],
      ["Your API", "Your handler checks the fields, and your permission function says whether this person may do it."],
      ["Database", "The change is written."],
      ["Cache", <>One call, <code>borgo.RevalidateTag</code>, and the copies that are now old are thrown away.</>],
    ],
  },
];

// what each home page transfers on a first visit, and how much of it is code:
// measured on 30 December 2026, one run each, 1440 x 900, an empty cache
const HOMES: Array<[name: string, total: number, code: number]> = [
  ["borgo", 229, 74],
  ["SolidStart", 310, 98],
  ["Astro", 338, 9],
  ["Nuxt", 1363, 827],
  ["Next.js", 1623, 1104],
];

const NOT: Array<[need: string, say: ReactNode]> = [
  ["You need the edge, or a function per request.", "borgo is a process that lives on a machine of yours. It will not deploy you to somebody else's runtime."],
  ["Your code, or a library you rely on, is written for React Flight.", "Server components here run on borgo's own engine. If your team already writes for React's protocol, Next.js is the honest recommendation."],
  ["You want plugins that change the framework.", "Packages can add pages, routes, tables and jobs to an app. They get no hook into the pages and handlers you wrote."],
  ["You want users and roles decided for you.", "Cookies, hashing, sign-in and CSRF are provided. The user store, and who may do what, stay in your hands."],
];

export default function Home({ status, bench }: Props) {
  return (
    <main className="home">
      <section className="hero" aria-labelledby="home-h">
        <Scene />
        <div className="hero-text">
          <h1 id="home-h">Finished pages, with live pieces set in.</h1>
          <p>
            borgo is a React framework with a Go server inside. Its engine, Intarsio, draws the whole page on your machine and sends code only for the pieces that
            move.
          </p>
          <div className="go">
            <a className="btn primary" href={doc("getting-started")}>
              Start building
            </a>
            <button type="button" className="btn cmd" data-copy={COMMAND}>
              <span data-copy-label="">bunx create-borgo@latest</span>
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d="M5.5 5.5v-3h8v8h-3m-8-5h8v8h-8z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
              <span className="sr">, copy the command</span>
            </button>
          </div>
        </div>
        {/* a checkbox, so that it works without a script: style.scss does the rest */}
        <label className="joints">
          <input type="checkbox" role="switch" aria-label="Show the joints" aria-describedby="joints-say" />
          <span aria-hidden="true" className="joints-off">
            Show the joints
          </span>
          <span aria-hidden="true" className="joints-on">
            Close the joints
          </span>
        </label>
        <p className="joints-say" id="joints-say">
          <b>
            {HOUSES.all} houses, and only the {HOUSES.code} yellow ones send code.
          </b>{" "}
          The {HOUSES.kept} blue ones are kept and used again for the next visitor. The rest is finished HTML. This page is built the same way: its {LIVE.length} live
          pieces now have a yellow edge.
        </p>
      </section>

      <section className="pick" aria-labelledby="modes-h">
        <div className="pick-say">
          <h2 id="modes-h">You choose the pieces that move</h2>
          <p>
            The list is made on the server, and its code stays there. The search box says <code>"use client"</code>, so the browser gets its code too, and
            nothing else. Try it, and point at the code to see which piece it draws.
          </p>
        </div>
        <Team />
        <div className="pick-code">
          <pre>
            <code>
              <span className="lit" data-lights="server">
                async function <button type="button" data-lights="server" aria-describedby="say-server">Members</button>() {"{"}
                {"\n  "}const team = await readTeam();
                {"\n  "}return &lt;ul&gt;{"{"}team.map(…){"}"}&lt;/ul&gt;;
                {"\n}"}
              </span>
              {"\n\n"}export const Team = () =&gt; ({"\n  "}&lt;div&gt;{"\n    "}
              <button type="button" data-lights="page" aria-describedby="say-page">&lt;h3&gt;The team&lt;/h3&gt;</button>
              {"\n    "}
              <button type="button" data-lights="client" aria-describedby="say-client">&lt;Search&gt;</button>
              {"\n      "}
              <button type="button" data-lights="server" aria-describedby="say-server">&lt;Members /&gt;</button>
              {"\n    "}
              <span className="lit" data-lights="client">&lt;/Search&gt;</span>
              {"\n  "}&lt;/div&gt;{"\n"});
            </code>
          </pre>
          <ul className="pick-key">
            <li id="say-client" data-lights="client">
              <b>Search</b> sends its code to the browser.
            </li>
            <li id="say-server" data-lights="server">
              <b>Members</b> runs on the server and sends its list.
            </li>
            <li id="say-page" data-lights="page">
              <b>The rest</b> is HTML, finished before it leaves.
            </li>
          </ul>
          <p className="more">
            Intarsio is new in 2.0 and stays off until you ask for it, with one line in <code>package.json</code>.{" "}
            <a href={doc("intarsio")}>How Intarsio works</a>
          </p>
        </div>
      </section>

      <section className="follow" aria-labelledby="ideas-h">
        <div className="follow-head">
          <h2 id="ideas-h">Follow a request</h2>
          <p>Every visitor comes in through one gate, a server written in Go. Choose who is at the gate.</p>
          <fieldset>
            <legend className="sr">Which request to follow</legend>
            {STORIES.map((s, i) => (
              <label key={s.title} id={i === 2 ? "gate-h" : undefined}>
                <input type="radio" name="story" value={i} defaultChecked={i === 0} />
                <span>{s.title}</span>
              </label>
            ))}
          </fieldset>
        </div>
        <div className="follow-map">
          <Plan />
        </div>
        <div className="follow-body">
          {STORIES.map((s, i) => (
            <div key={s.title} className={`story r${i}`}>
              <ol aria-label={s.title}>
                {s.steps.map(([where, what]) => (
                  <li key={where}>
                    <b>{where}</b> {what}
                  </li>
                ))}
              </ol>
              {i === 2 && (
                <div className="try-form">
                  <h3>Save one yourself</h3>
                  <p>
                    This form goes to a Go handler on the machine that sent you this page. Get it wrong, and Go answers <code>422</code> with what it has to say
                    about each field. <Out to={`${REPO}/blob/main/site/api/greet.go`}>Its source</Out>
                  </p>
                  <noscript>
                    <p>The form needs JavaScript, because its answer is JSON.</p>
                  </noscript>
                  <Island name="Gate" />
                </div>
              )}
            </div>
          ))}
          <div className="follow-live">
            <Island name="Pulse" props={{ borgo: status.borgo, go: status.go, here: status.here, up: status.up }} />
          </div>
        </div>
      </section>

      <section className="walls" aria-labelledby="box-h">
        <div className="walls-say">
          <h2 id="box-h">Everything inside the walls</h2>
          <p>
            <i lang="it">Borgo</i> is Italian for a small walled village, with all it needs inside. An app needs eight places.
          </p>
        </div>
        <div className="places">
          {PLACES.map((p) => (
            <article key={p.id} className="place">
              <BuildingOf name={p.id} />
              <h3>{p.title}</h3>
              <p>{p.say}</p>
              {p.id === "api" ? <Rename /> : <Snippet id={p.id} />}
              <ul>
                {p.first.map(([name, to]) => (
                  <li key={name}>
                    <a href={to}>{name}</a>
                  </li>
                ))}
              </ul>
              <details>
                <summary>
                  {p.more.length} more<span className="sr"> in {p.title}</span>
                </summary>
                <ul>
                  {p.more.map(([name, to]) => (
                    <li key={name}>
                      <a href={to}>{name}</a>
                    </li>
                  ))}
                </ul>
              </details>
            </article>
          ))}
        </div>
        <p className="walls-new" id="new-h">
          <a href={href("/changelog")}>What changed in each release</a>
          <a href={href("/docs")}>All the documentation</a>
        </p>
      </section>

      <section className="numbers" aria-labelledby="bench-h">
        <h2 id="bench-h">The numbers, with their conditions</h2>
        <div className="engine">
          <h3>Pages drawn in a second</h3>
          <ul className="beams">
            <li data-own="">
              <span>Intarsio</span>
              <b style={{ width: "100%" }}>4,748</b>
            </li>
            <li>
              <span>react-dom/server</span>
              <b style={{ width: "60.2%" }}>2,856</b>
            </li>
          </ul>
          <p>
            One page of our benchmark app with 64 connections pushing. The median visitor waits 12.0 ms instead of 20.5. Medians of 27 rounds, on one laptop that was
            busy with other work. <a href={doc("performance", "the-page-renderer")}>The ranges, and the rows where the two are level</a>
          </p>
        </div>
        <div className="weights">
          <h3>What a home page weighs, in kB</h3>
          <ul className="beams">
            {HOMES.map(([name, total, code]) => (
              <li key={name} data-own={name === "borgo" ? "" : undefined}>
                <span>{name}</span>
                <b style={{ width: `${Math.round((total / 1623) * 1000) / 10}%` }}>
                  <i style={{ width: `${Math.round((code / total) * 1000) / 10}%` }} />
                  <em>{fmt(total)}</em>
                </b>
              </li>
            ))}
          </ul>
          <p>
            <span className="key">The strip along the bottom is code.</span> A first visit to each site on 30 December 2026: one run, 1440 × 900, nothing in the cache. borgo's
            figure is this site as it was on 1.7. What the page in front of you weighs is written at its foot.
          </p>
        </div>
        <div className="slower">
          <h3>Where borgo is slower, or heavier</h3>
          <ul>
            <li>
              <b>Static files.</b> {fmt(bench.files.borgo)} requests a second, where Elysia serves {fmt(bench.files.elysia)}.
            </li>
            <li>
              <b>An empty page with one API call.</b> With 8 visitors at once, 2.0 serves about 3% fewer pages a second than 1.7.
            </li>
            <li>
              <b>Code on the home page.</b> 74 kB here, 9 kB at Astro. React is most of it.
            </li>
          </ul>
          <p>
            Against other frameworks, on {day(bench.day)} and with borgo 1.1: {fmt(bench.pages.borgo)} server-rendered pages a second, Astro {fmt(bench.pages.astro)},
            Next.js {fmt(bench.pages.next)}. The harness is ours, and in {bench.drift} of {bench.of} comparisons two sweeps differed by more than their own noise.{" "}
            <a href={href("/benchmarks")}>Every scenario, and how to run them yourself</a>
          </p>
        </div>
      </section>

      <section className="not" aria-labelledby="not-h">
        <h2 id="not-h">When not to choose borgo</h2>
        <dl>
          {NOT.map(([need, say]) => (
            <div key={need}>
              <dt>{need}</dt>
              <dd>{say}</dd>
            </div>
          ))}
        </dl>
        <p className="more">
          <a href={doc("why")}>Each of these choices, with its reason and its price</a>
        </p>
      </section>

      <section className="built" aria-labelledby="piazza-h">
        <a className="shot" href={PIAZZA} rel="noopener" aria-label="piazza, running at piazza.luigimicca.com">
          <Image src={piazzaShot} alt="A room in piazza: rooms on the left, a conversation with reactions" sizes="(min-width: 1000px) 56vw, 100vw" />
        </a>
        <div>
          <h2 id="piazza-h">piazza, a team chat that runs on it</h2>
          <p>
            Rooms, threads, files, search, bots and sign-in with a company account, in nine languages, on one small server. It is the largest thing built with borgo,
            and its hardest test: what was difficult there changed the framework.
          </p>
          <p className="go">
            <a className="btn primary" href={PIAZZA} rel="noopener">
              Open piazza
            </a>
            <a className="btn" href={PIAZZA_REPO} rel="noopener">
              Read its source
            </a>
          </p>
        </div>
      </section>

      <section className="behind">
        <div>
          <h2>Who is behind it</h2>
          <p>
            <Out to={AUTHOR_SITE}>{AUTHOR}</Out> makes borgo. The first commit is from February 2024, a proof of concept called Go-React-Bun. In July 2026 it was rebuilt
            from the ground up and took the name of a village. Version 1.0 came out on 5 December 2026.
          </p>
          <p className="more">
            <Out to={CASE_STUDY}>Why borgo exists, and what building it taught him</Out>
          </p>
        </div>
        <div id="sponsor">
          <h2 id="sponsor-h">Free, and kept up by hand</h2>
          <p>
            borgo is MIT-licensed. If your team builds on it, sponsoring pays for the releases, the security fixes and the docs. Nobody does yet: the first name goes
            here.
          </p>
          <p className="go">
            <a className="btn" href={SPONSOR} rel="noopener">
              Sponsor borgo
            </a>
            <a className="btn ghost" href={REPO} rel="noopener">
              Star it on GitHub
            </a>
          </p>
        </div>
      </section>

      <section className="start" aria-labelledby="start-h">
        <h2 id="start-h">Three steps to a page of your own</h2>
        <ol id="close-h">
          <li>
            <h3>Make the app</h3>
            <Snippet id="start-1" copy />
            <p>
              You need <Out to="https://bun.sh">Bun</Out> 1.5 and <Out to="https://go.dev">Go</Out> 1.27.5, or later.
            </p>
          </li>
          <li>
            <h3>Run it</h3>
            <Snippet id="start-2" copy />
            <p>
              Open <code>localhost:3000</code>. What you save shows at once.
            </p>
          </li>
          <li>
            <h3>Write a page</h3>
            <Snippet id="start-3" copy />
            <p>
              It is at <code>/hello</code>. <a href={doc("getting-started")}>From here to a working feature</a>
            </p>
          </li>
        </ol>
        <LastHill />
      </section>
    </main>
  );
}

// The example of the API's place: a field renamed in Go, and the page that
// read the old name. A checkbox and :has() in style.scss, and no script.
function Rename() {
  return (
    <div className="snip rename">
      <pre>
        <code>
          <span className="hljs-comment">// api/notes.go</span>
          {"\n"}
          <span className="was">Title string `json:"title"`</span>
          <span className="now">Headline string `json:"headline"`</span>
          {"\n"}
          <span className="hljs-comment">// pages/note.tsx</span>
          {"\n"}&lt;h1&gt;{"{"}
          <span className="read">note.title</span>
          {"}"}&lt;/h1&gt;
        </code>
      </pre>
      <label>
        <input type="checkbox" />
        <span id="bridge-h">Rename the field in Go</span>
      </label>
      <p className="tsc" role="status">
        <span className="was">The page compiles.</span>
        <span className="now">The page no longer compiles: property 'title' does not exist on type 'Note'.</span>
      </p>
    </div>
  );
}
