import type { HeadContext } from "borgo-framework";
import { href } from "borgo-framework";
import { Chosen, Dyed, Picker } from "@/components/Dye";
import { Panel } from "@/components/Pictures";
import { Grain, LastHill } from "@/components/Scene";
import { Snippet } from "@/components/Snippet";
import { ENGINE, SENT } from "@/lib/figures";
import { doc, seo } from "@/lib/site";

const WORDS = "How borgo's engine draws a React page: finished HTML from the server, and code only for the pieces that move. What is ours, what is React's, and where it ends.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/intarsio"), "Intarsio", WORDS);
export const hydrate = false;
export const revalidate = 3600;

const fmt = (n: number) => n.toLocaleString("en-US");
/** where a figure stands on a scale that begins at zero */
const at = (value: number, end: number) => `${Math.round((value / end) * 1000) / 10}%`;

type Range = readonly [number, number];
const Row = ({ name, median, range, end, own }: { name: string; median: number; range: Range; end: number; own?: boolean }) => (
  <li data-own={own ? "" : undefined}>
    <span>{name}</span>
    <div className="track" aria-hidden="true">
      <i style={{ left: at(range[0], end), width: at(range[1] - range[0], end) }} />
      <b style={{ left: at(median, end) }} />
    </div>
    <em>
      {end < 100 ? median.toFixed(1) : fmt(median)}{" "}
      <small>
        {fmt(range[0])} to {fmt(range[1])}
      </small>
    </em>
  </li>
);

/** the example page as a visitor has it, before and after React */
const Mini = ({ awake }: { awake?: boolean }) => (
  <div className="mini" data-awake={awake ? "" : undefined} aria-hidden="true">
    <b>The team</b>
    <span className="mini-field">{awake ? "des" : "Search by name or role"}</span>
    <span>
      Ada Ferri <small>Design</small>
    </span>
    {!awake && (
      <span>
        Bruno Conti <small>Backend</small>
      </span>
    )}
  </div>
);

export default function Intarsio() {
  return (
    <main className="story-page engine-page">
      <Grain />
      <header className="head-band">
        <div className="head-say">
          <h1>Intarsio</h1>
          <p>
            The engine that draws borgo's pages. It finishes the page on the server, and then only the pieces that have to move are set into it, each in its own place.
          </p>
          <p className="head-more">You need to know what a React component is, and nothing about how React works inside.</p>
        </div>
        <Panel />
      </header>

      <section className="i-steps" aria-labelledby="steps-h">
        <div className="n-say">
          <h2 id="steps-h">One page, in five steps</h2>
          <p>A page with a list from a database, and a search box over it. The list never changes in the browser. The box does.</p>
        </div>
        <ol>
          <li>
            <div>
              <h3>You write components</h3>
              <p>
                <code>Members</code> asks the Go API for its rows, so it belongs on the server. <code>Search</code> answers to typing, so its file begins with{" "}
                <code>"use client"</code>. One stands inside the other, as components do.
              </p>
            </div>
            <Snippet id="engine-page" />
          </li>
          <li>
            <div>
              <h3>The server draws the whole page</h3>
              <p>
                Intarsio runs every component once, both kinds, and writes HTML. <code>Members</code> gets its rows from Go before a byte is sent. Two comments mark where <code>Search</code> begins and ends. The code of{" "}
                <code>Members</code> goes no further than this.
              </p>
            </div>
            <Snippet id="engine-html" />
          </li>
          <li>
            <div>
              <h3>It leaves a note for the live piece</h3>
              <p>
                At the end of the page: the props of <code>Search</code>, and an outline of what the server put inside it, so that React can find its way around the
                list. The names of the people are not in the note. They are in the HTML already.
              </p>
            </div>
            <Snippet id="engine-note" />
          </li>
          <li>
            <div>
              <h3>The visitor reads</h3>
              <p>The page is complete before any code arrives, and it stays readable if none ever does.</p>
            </div>
            <Mini />
          </li>
          <li>
            <div>
              <h3>React wakes the piece where it stands</h3>
              <p>
                The browser loads React, the code of <code>Search</code>, and {SENT.finder} kB of ours that reads the note. React takes over the box and the list it
                filters. The heading, and everything else, is never touched.
              </p>
            </div>
            <Mini awake />
          </li>
        </ol>
        <p className="fine">The HTML and the note are those of the example on the home page, shortened.</p>
      </section>

      <section className="i-twice" aria-labelledby="twice-h">
        <div className="n-say">
          <h2 id="twice-h">The page is described once</h2>
          <p>
            React has server components of its own. They come with a format called Flight: beside the HTML, the server sends a second description of what it drew, and
            the browser rebuilds the page from that. It is what lets React update the server's part in place later.
          </p>
          <p>
            Intarsio does without it. The HTML already says what the server drew. The browser is told only where the live pieces are and what they were given.
          </p>
        </div>
        <div className="sent">
          <div>
            <h3>React's way</h3>
            <span className="s-html">The page, as HTML</span>
            <span className="s-again">
              <b>The page again, for the browser</b>
            </span>
            <span className="s-code">Code of the client components</span>
          </div>
          <div>
            <h3>Intarsio</h3>
            <span className="s-html">The page, as HTML</span>
            <span className="s-note">The note: props and an outline</span>
            <span className="s-code">Code of the client components</span>
          </div>
          <p className="fine">What each sends. The sizes are not to scale.</p>
        </div>
      </section>

      <Dyed>
        <section className="i-tree" aria-labelledby="tree-h">
          <div className="n-say">
            <h2 id="tree-h">All the pieces are one tree</h2>
            <p>
              With islands, each piece on a page is a React app of its own, and two of them cannot share a context. Here they can, however much finished HTML lies
              between them. Choose a wood.
            </p>
          </div>
          <div className="tree">
            <Picker />
            <p className="tree-wood">
              This paragraph was written by the server. It stands between the two live pieces, inside the same provider, and the browser has no code for it.
            </p>
            <Chosen />
          </div>
          <p className="more">
            Suspense, error boundaries and events cross the server's part in the same way. <a href={doc("client-navigation", "use-client-in-a-server-page")}><span className="whole">"use client"</span> in a server page</a>
          </p>
        </section>
      </Dyed>

      <section className="i-limits" aria-labelledby="limits-h">
        <div className="n-say">
          <h2 id="limits-h">Three limits we hold it to</h2>
          <p>An engine that is almost like React would be worse than none.</p>
        </div>
        <ul>
          <li>
            <h3>You choose, app by app</h3>
            <p>
              A new app is asked, and yes is suggested. An app that upgrades keeps what it has: without the setting, its pages are drawn by <code>react-dom/server</code>, as in 1.x, and nothing of Intarsio is loaded.
            </p>
          </li>
          <li>
            <h3>The same bytes as React</h3>
            <p>
              Its tests compare its HTML with that of <code>react-dom/server</code>, byte for byte. What it does not know how to draw, it hands over. While you work,{" "}
              <code>borgo dev</code> draws each page a second time with React and tells you if the two differ.
            </p>
          </li>
          <li>
            <h3>React in the browser</h3>
            <p>Your components, their hooks and their events run on React itself. We did not write another one.</p>
          </li>
        </ul>
      </section>

      <section className="i-reads" aria-labelledby="reads-h">
        <div className="n-say">
          <h2 id="reads-h">It sees what a component reads</h2>
          <p>
            Keeping the HTML of a component and using it again has one danger: showing one visitor what was drawn for another. Because the engine is ours, it notices
            when a component asks for the session, a cookie or a permission while it is drawn. If the component did not say so, its HTML is not kept.
          </p>
          <p className="more">
            <a href={doc("kept-components")}>Kept components</a>
          </p>
        </div>
        <Snippet id="engine-log" />
      </section>

      <section className="i-speed" aria-labelledby="speed-h">
        <h2 id="speed-h">How fast, and when it makes no difference</h2>
        <div>
          <h3>Pages in a second, more is better</h3>
          <ul className="ranges">
            <Row own name="Intarsio" median={ENGINE.pages.intarsio} range={ENGINE.pages.intarsioRange} end={5600} />
            <Row name="react-dom/server" median={ENGINE.pages.react} range={ENGINE.pages.reactRange} end={5600} />
          </ul>
        </div>
        <div>
          <h3>Median wait in milliseconds, less is better</h3>
          <ul className="ranges">
            <Row own name="Intarsio" median={ENGINE.wait.intarsio} range={ENGINE.wait.intarsioRange} end={34} />
            <Row name="react-dom/server" median={ENGINE.wait.react} range={ENGINE.wait.reactRange} end={34} />
          </ul>
        </div>
        <p>
          The mark is the median of {ENGINE.rounds} rounds, the bar goes from the slowest round to the fastest. One page of our benchmark app,{" "}
          {ENGINE.connections} connections, {ENGINE.day}, on {ENGINE.machine}. The laptop was busy with other work, which is why the bars are long.
        </p>
        <p>
          <b>At half that load the two are level</b>: the slowest request in a thousand takes {ENGINE.halfLoad.react.toFixed(1)} ms with one and {ENGINE.halfLoad.intarsio} ms with the
          other. If your server is mostly idle, or your pages wait for a slow database, you will not feel the engine.{" "}
          <a href={doc("performance", "the-page-renderer")}>Every load we measured</a>
        </p>
      </section>

      <section className="i-ours" aria-labelledby="ours-h">
        <h2 id="ours-h">What is ours, and what is not</h2>
        <div>
          <h3>Ours</h3>
          <ul>
            <li>The renderer that writes the HTML on the server.</li>
            <li>The marks and the note that say where a live piece stands.</li>
            <li>The {SENT.finder} kB that find the pieces in the browser and hand them to React.</li>
            <li>What is kept, and for whom.</li>
          </ul>
        </div>
        <div>
          <h3>Not ours</h3>
          <ul>
            <li>React: components, hooks, context, and all that happens in the browser.</li>
            <li>
              <code>react-dom/server</code>, which draws the pages Intarsio hands back.
            </li>
            <li>
              The idea of server components, and the words <code>"use client"</code>. They are React's.
            </li>
          </ul>
        </div>
        <div>
          <h3>Where it ends</h3>
          <ul>
            <li>It is checked against React 19.3.1 and no other version. On another one, React draws the pages until a borgo release names it.</li>
            <li>
              A library that needs Flight does not work, and there is no <code>"use server"</code>.
            </li>
            <li>Functions, dates and class instances cannot be passed from the server to a live piece. borgo names the prop.</li>
            <li>
              React itself is still sent, about {SENT.react} kB of code, compressed. A piece below the first screen can say <code>export const hydrate = "visible"</code>: React then
              waits until the visitor is near it. This page does that, and the count at its foot grows when you reach the woods.
            </li>
          </ul>
        </div>
        <p>
          As far as we know, no other framework sets React client components inside server ones without sending the page's description a second time. If you know of one,
          tell us, and this line will change.
        </p>
      </section>

      <section className="i-on" aria-labelledby="on-h">
        <h2 id="on-h">Turn it on, and off again</h2>
        <ol>
          <li>
            <h3>Try it for one build</h3>
            <Snippet id="engine-try" copy />
          </li>
          <li>
            <h3>Keep it, in package.json</h3>
            <Snippet id="engine-on" copy />
          </li>
          <li>
            <h3>Go back, and build again</h3>
            <Snippet id="engine-back" copy />
          </li>
        </ol>
        <p className="more">
          <a href={doc("intarsio")}>All about Intarsio, in the documentation</a>
        </p>
        <LastHill />
      </section>
    </main>
  );
}
