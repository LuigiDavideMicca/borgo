import type { ReactNode } from "react";
import type { HeadContext } from "borgo-framework";
import { href } from "borgo-framework";
import { Bench } from "@/components/Bench";
import { Fitting } from "@/components/Fitting";
import { Corner, Everybody } from "@/components/Kept";
import { Workshop } from "@/components/Pictures";
import { Grain, LastHill } from "@/components/Scene";
import { Snippet } from "@/components/Snippet";
import { EMPTY_SLOWER_WITH_INTARSIO, ENGINE, FASTER_WITH_INTARSIO, PACKAGE, SLOWER_WITH_REACT } from "@/lib/figures";
import { AUTHOR, AUTHOR_SITE, ISSUES, doc, seo } from "@/lib/site";

const WORDS = "What borgo 2.0 adds, on a page where most of it can be tried: Intarsio, kept pages with a live corner, changes that show at once, a line that loses nothing.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/new-in-2"), "New in 2.0", WORDS);
export const hydrate = false;
// the page is its own first example: one copy for everybody, thirty seconds
// at a time, with a corner that is each visitor's (components/Kept.tsx)
export const revalidate = 30;
export const cacheQuery = [];

export async function loader() {
  return { made: Date.now() };
}

type Props = Exclude<Awaited<ReturnType<typeof loader>>, Response>;

const fmt = (n: number) => n.toLocaleString("en-US");

const DOORS = [
  ["Ada, who wrote the note", "ada"],
  ["Bob, a colleague", "bob"],
  ["Nobody, not signed in", "nobody"],
] as const;

/** what each door answers: docs/permissions.md, "At each door" */
const ANSWERS: Array<[door: string, code: ReactNode, says: Record<string, string>]> = [
  ["The API route", <code>DELETE /api/notes/7</code>, { ada: "The note is deleted", bob: "403", nobody: "401", down: "503, come again" }],
  ["The page", <code>/notes/7/edit</code>, { ada: "Opens", bob: "403", nobody: "401", down: "503, come again" }],
  ["The button on the list", <code>await can(…)</code>, { ada: "Is drawn", bob: "Is not drawn", nobody: "Is not drawn", down: "The error page, 503" }],
];

const CUSTOMERS = [
  { id: "bakery", name: "Forno Rossi", host: "forno-rossi.example", say: "Bread at seven, every day but Monday." },
  { id: "rowing", name: "Lago Rowing Club", host: "lago-rowing.example", say: "The boats go out at six." },
  { id: "studio", name: "Studio Nove", host: "studio-nove.example", say: "Two architects and a dog." },
] as const;

type Item = [name: string, to: string, say: string, provisional?: true];
const REST: Array<[title: string, items: Item[]]> = [
  [
    "Pages",
    [
      ["Data in a component", doc("typed-bridge", "in-a-server-component"), "it asks your API where it draws the answer"],
      ["React that waits", doc("client-navigation", "react-only-when-a-component-is-near"), "until a live piece is near the screen"],
      ["Route groups", doc("pages-and-routing", "route-groups"), "a folder in parentheses shares a layout and adds nothing to the address"],
      ["Layouts with more than one hole", doc("pages-and-routing", "slots-a-layout-with-more-than-one-hole"), "a page can fill each of them"],
      ["A page shown over another", doc("pages-and-routing", "a-page-shown-over-the-page-one-came-from"), "with an address of its own"],
      ["Moving between server pages", doc("client-navigation"), "only what changed is sent, and the layout keeps what was typed in it"],
      ["Islands in Svelte, Vue and Solid", doc("adapter-islands"), "useful when you move an app one piece at a time", true],
      ["React Compiler", doc("react-compiler"), "only for the components you choose", true],
    ],
  ],
  [
    "Accounts",
    [
      ["Passkeys", doc("passkey"), "sign in with a fingerprint or a key", true],
      ["Authenticator codes", doc("totp"), "six digits that change", true],
      ["Password reset and address confirmation", doc("account"), "the links, and their expiry", true],
      ["Mail", doc("mail"), "letters over SMTP", true],
    ],
  ],
  [
    "Running it",
    [
      ["A new build without a restart", doc("deploy", "a-new-build-without-a-restart"), "nobody's request is dropped, and a broken build is refused"],
      ["borgo deploy push", doc("deploy", "borgo-deploy-push"), "sends the app to your server over ssh, with a way back"],
      ["https and HTTP/2 at the front", doc("deploy", "tls-and-http2-at-the-front"), "without another server before it"],
      ["Jobs that wait for others", doc("jobs", "a-job-that-waits-for-others"), "the last one starts when all are done", true],
    ],
  ],
  [
    "Writing it",
    [
      ["Packages", doc("packages"), "add pages, routes and tables, and cannot change what is there", true],
      ["Errors with a code", doc("errors"), "they show your source and open your editor"],
      ["borgo audit, routes and mcp", doc("api-reference"), "three new commands; audit is the provisional one"],
    ],
  ],
];

const BREAKS: Array<[what: ReactNode, then: ReactNode]> = [
  [<>The Go module is <code>…/borgo/v2</code></>, "The command rewrites your imports."],
  [<><code>SESSION_SECRET</code> is required</>, "In production, an app with sessions does not start without one of 32 bytes or more."],
  ["CSRF protection is on in development", <>A form without <code>&lt;CsrfField /&gt;</code> fails on your machine, not on the day of the deploy.</>],
  [<><code>borgo.WriteJSON</code> is gone</>, <>It is <code>borgo.JSON</code>, with the same arguments.</>],
  ["Folders in parentheses are route groups", <><code>pages/(shop)/cart.tsx</code> is now <code>/cart</code>.</>],
  [<>An export called <code>guard</code> runs</>, "Rename it if it was something else."],
  ["React 19.3.1 or later", "Bun and Go stay where 1.7 left them."],
  [<>Apps with <code>jobs</code></>, "Run the migration before you deploy. The two versions can share the table meanwhile."],
];

export default function NewIn2({ made }: Props) {
  return (
    <main className="story-page new2">
      <Grain />
      <header className="head-band">
        <div className="head-say">
          <h1>New in 2.0</h1>
          <p>
            <i lang="it">Intarsio</i> is the Italian word for wood inlay: the panel is finished first, then small pieces are set into it. It is also the name of the
            engine inside borgo 2.0, and most of the release grew around it.
          </p>
          <p className="head-more">Where something can be tried, you can try it here. This page runs on it.</p>
        </div>
        <Workshop />
      </header>

      <section className="n-engine" aria-labelledby="engine-h">
        <h2 id="engine-h">An engine of our own</h2>
        <div>
          <p>
            Your pages are finished on the server, and only the components that say <code>"use client"</code> are sent to the browser. There, they run on React. The
            page is not described a second time for the browser: its HTML is enough.
          </p>
          <Snippet id="engine-page" />
          <p className="more">
            <a href={href("/intarsio")}>How Intarsio works, step by step</a>
          </p>
        </div>
        <figure>
          <dl>
          <div>
            <dt>Pages drawn in a second</dt>
            <dd>
              {fmt(ENGINE.pages.intarsio)} <small>{fmt(ENGINE.pages.react)} with react-dom/server</small>
            </dd>
          </div>
          <div>
            <dt>What the median visitor waits</dt>
            <dd>
              {ENGINE.wait.intarsio.toFixed(1)} ms <small>{ENGINE.wait.react} ms with react-dom/server</small>
            </dd>
          </div>
          </dl>
          <figcaption>
            One page of our benchmark app, {ENGINE.connections} connections pushing, medians of {ENGINE.rounds} rounds on one idle laptop, {ENGINE.day}.{" "}
            <a href={doc("performance", "the-page-renderer")}>Ranges and other loads</a>
          </figcaption>
        </figure>
      </section>

      <section className="n-kept" id="kept" aria-labelledby="kept-h">
        <div className="n-say">
          <h2 id="kept-h">One page for everybody, with a corner that is yours</h2>
          <p>
            borgo could always keep a finished page and send the same copy to all. A page with your name in a corner could not be kept. Now it can: the corner is{" "}
            <code>live</code>, drawn for each visitor while the copy is on its way.
          </p>
        </div>
        <div className="kept-demo">
          <Everybody made={made} />
          <Corner made={made} />
        </div>
        <div className="kept-foot">
          {/* a form, so that it asks again with JavaScript off too */}
          <form action="#kept">
            <button className="btn primary">Ask for the page again</button>
          </form>
          <p>The time drawn for you changes with every request, the kept one only when the copy is drawn again. No JavaScript is involved.</p>
        </div>
        <div className="n-code">
          <Snippet id="live" />
          <p>
            A piece of a page can be kept too, with <code>keep</code>. borgo sees what a component reads while it draws it: one that reads the session without saying
            so is never kept, and the log says which it was. <a href={doc("kept-components")}>Kept components and live parts</a>
          </p>
        </div>
      </section>

      <section className="n-now" aria-labelledby="now-h">
        <div className="n-say">
          <h2 id="now-h">The screen answers first</h2>
          <p>
            Set a piece, and it is in its place at once. The route behind it takes most of a second to answer, on purpose. When Go says no, the piece is taken back and
            the reason stays.
          </p>
          <Snippet id="mutation" />
          <p className="more">
            <a href={doc("mutations")}>Changes that show at once</a>
          </p>
        </div>
        <div>
          <Fitting />
          <noscript>
            <p>The four pieces need JavaScript.</p>
          </noscript>
        </div>
      </section>

      <section className="n-line" aria-labelledby="line-h">
        <div className="n-say">
          <h2 id="line-h">A cut line loses nothing</h2>
          <p>
            Pieces come off a bench on the server and reach this page numbered. Cut your line and it stays cut for a few seconds, as in a tunnel. When it is back, the
            pieces you missed come first, in blue.
          </p>
        </div>
        <Bench />
        <noscript>
          <p>The line needs JavaScript.</p>
        </noscript>
        <div className="n-code">
          <Snippet id="resume" />
          <p>
            The server keeps the last events of a topic, for as long as you say. If too much was missed, or the server restarted, your code is told, and asks for the
            state again. <a href={doc("realtime", "a-topic-that-can-be-resumed")}>A topic that can be resumed</a>
          </p>
        </div>
      </section>

      <section className="n-permit" aria-labelledby="permit-h">
        <div className="n-say">
          <h2 id="permit-h">One function decides who may</h2>
          <p>
            You write it in Go, and every door asks it: routes, pages, form actions, server components. If it cannot decide, the door stays closed.
          </p>
          <Snippet id="permit" />
          <p className="more">
            <a href={doc("permissions")}>Permissions</a>
          </p>
        </div>
        <div className="doors">
          <fieldset>
            <legend>Who wants to delete Ada's note?</legend>
            {DOORS.map(([name, id], i) => (
              <label key={id}>
                <input type="radio" name="who" value={id} defaultChecked={i === 0} />
                <span>{name}</span>
              </label>
            ))}
            <label className="down">
              <input type="checkbox" name="down" />
              <span>The database is down</span>
            </label>
          </fieldset>
          <dl>
            {ANSWERS.map(([door, code, says]) => (
              <div key={door}>
                <dt>
                  {door} {code}
                </dt>
                <dd>
                  {Object.entries(says).map(([who, answer]) => (
                    <span key={who} className={`a-${who}`}>
                      {answer}
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
          <p className="fine">An illustration: the answers are those the documentation gives for each door.</p>
        </div>
      </section>

      <section className="n-many" aria-labelledby="many-h">
        <div className="n-say">
          <h2 id="many-h">Many customers from one app</h2>
          <p>Each has a domain, a configuration and a look of its own. A new customer is a row in your database, not a deploy.</p>
          <fieldset>
            <legend className="sr">Which customer to show</legend>
            {CUSTOMERS.map((c, i) => (
              <label key={c.id}>
                <input type="radio" name="customer" value={c.id} defaultChecked={i === 0} />
                <span>{c.name}</span>
              </label>
            ))}
          </fieldset>
          <p className="more">
            borgo keeps their caches, files, jobs and live connections apart. <a href={doc("tenancy")}>Many customers from one app</a>
          </p>
        </div>
        <div className="shops">
          {CUSTOMERS.map((c) => (
            <div key={c.id} className={`shop c-${c.id}`}>
              <p className="shop-bar">{c.host}</p>
              <div>
                <h3>{c.name}</h3>
                <p>{c.say}</p>
                <span className="shop-go">Write to us</span>
              </div>
            </div>
          ))}
          <p className="fine">Three made-up customers.</p>
        </div>
      </section>

      <section className="n-ts" aria-labelledby="ts-h">
        <div className="n-say">
          <h2 id="ts-h">A route in Go, or in TypeScript</h2>
          <p>
            Go is still where the server lives. For the small route that only needs an npm library, there is now TypeScript, in the same folder, with the same types
            and the same checks before it. It is the slower lane of the two.
          </p>
          <p className="more">
            <a href={doc("typed-bridge", "routes-in-typescript")}>Routes in TypeScript</a>
          </p>
        </div>
        <Snippet id="route-go" />
        <Snippet id="route-ts" />
      </section>

      <section className="n-rest" aria-labelledby="rest-h">
        <h2 id="rest-h">And the rest</h2>
        <p>
          <i>Provisional</i> means ready to use, but a detail may still change in a 2.x release, always with a note.
        </p>
        <div className="rest">
          {REST.map(([title, items]) => (
            <div key={title}>
              <h3>{title}</h3>
              <ul>
                {items.map(([name, to, say, provisional]) => (
                  <li key={name}>
                    <a href={to}>{name}</a>
                    {provisional && <em>provisional</em>}
                    <span>{say}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="n-cost" aria-labelledby="cost-h">
        <h2 id="cost-h">What it costs</h2>
        <ul>
          <li>
            <b>Thousands of lines to maintain.</b> That is the main reason an app that upgrades keeps <code>react-dom/server</code> until you ask for the engine.
          </li>
          <li>
            <b>One version of React.</b> Intarsio is checked against 19.3.1. On another, pages go back to <code>react-dom/server</code> until a release names it.
          </li>
          <li>
            <b>Without Intarsio, 2.0 is slower than 1.7.</b> About {SLOWER_WITH_REACT.page}% fewer pages a second, and {SLOWER_WITH_REACT.empty}% fewer when the page has almost nothing in it: it checks more on every request.
            With Intarsio a normal page is {FASTER_WITH_INTARSIO}% faster than in 1.7, and an almost empty one {EMPTY_SLOWER_WITH_INTARSIO}% slower.
          </li>
          <li>
            <b>A bigger package.</b> {PACKAGE.now} MB on npm instead of {PACKAGE.before}, and a parser of about {PACKAGE.parser} MB beside it. Neither is sent to the browser.
          </li>
        </ul>
      </section>

      <section className="n-up" aria-labelledby="up-h">
        <div className="n-say">
          <h2 id="up-h">Before you upgrade</h2>
          <p>This is a major version, and some things break. One command does the mechanical part.</p>
          <Snippet id="upgrade" copy />
          <div className="first">
            <h3>Check this first</h3>
            <p>
              In 1.x, a page with <code>hydrate = false</code> could still be asked for its loader's data, at its address with <code>?__borgo=props</code>. 2.0 no longer
              answers it. If a loader of yours returned something the page did not show, consider that data already read.
            </p>
          </div>
        </div>
        <div>
          <dl>
            {BREAKS.map(([what, then], i) => (
              <div key={i}>
                <dt>{what}</dt>
                <dd>{then}</dd>
              </div>
            ))}
          </dl>
          <p className="more">
            Nobody is signed out by the upgrade. <a href={doc("upgrading", "20")}>Every change, and what to do for each</a>
          </p>
        </div>
      </section>

      <section className="n-how" aria-labelledby="how-h">
        <h2 id="how-h">How we got here</h2>
        <div>
          <p>
            For all of 1.x, our documentation explained why borgo would never have server components. React's own come with a protocol that describes the page a second
            time, and we could not carry it and stay small. In December we asked another question: what if the page itself is enough?
          </p>
          <p>
            There are about 1,200 commits between 1.7 and 2.0. Whatever touches sign-in, permissions or a cache was given to somebody who had not written it, to break it
            before it was merged. They often could. In one round, a rare way of waiting for data put Ada's name on Bob's page. It never reached a release, and it changed
            how the engine is built: one place answers whose page it is, and when the answer is not certain, borgo refuses the page.
          </p>
          <p className="more">
            <a href={ISSUES} rel="noopener">
              Tell me what breaks
            </a>
            , and what you build. <a href={AUTHOR_SITE} rel="author noopener">{AUTHOR}</a>
          </p>
        </div>
        <LastHill />
      </section>
    </main>
  );
}
