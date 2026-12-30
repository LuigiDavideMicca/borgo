import type { HeadContext } from "borgo-framework";
import { href } from "borgo-framework";
import { AUTHOR, AUTHOR_SITE, REPO, seo } from "@/lib/site";

const WORDS = "What borgo.luigimicca.com keeps about a visit: no cookie while you read, a visit count that stores no IP address, and an access log with shortened IP addresses, kept for about a month.";

export const head = (_: unknown, ctx: HeadContext) => seo(ctx, href("/privacy"), "Privacy", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export default function Privacy() {
  return (
    <main className="doc-plain">
      <header className="page-head">
        <h1>What this site keeps about a visit</h1>
        <p className="lede">Very little, and all of it is on this page. The site is one small app on one server, and you can read its source.</p>
      </header>
      <article className="prose wrap narrow">
        <h2>What it does not do</h2>
        <ul>
          <li>
            <strong>No cookie for reading.</strong> No page sets one, not even the 404 page. There are two exceptions, and each is your choice. Switching
            the colours makes your browser keep <code>borgo_theme</code>, described below. Sending the form under "Follow a request" on the home page, or trying the house on "New in 2.0", makes
            it keep <code>borgo_csrf</code>, a random value the framework uses to tell this site's own forms from forged ones. That one says nothing about
            you, is not written to the log, and is deleted when you close the browser.
          </li>
          <li>
            <strong>Nothing from anyone else.</strong> Every file a page loads comes from this server, the visit counter included: no fonts, scripts,
            images or trackers from a third party. The site's Content-Security-Policy would block them.
          </li>
          <li>
            <strong>No account, no newsletter, no form whose answers are kept.</strong>
          </li>
        </ul>

        <h2>What it does keep</h2>
        <ul>
          <li>
            <strong>A count of visits.</strong> On each page, a small script sends one request to <code>/_u/api/send</code> at this same address, where
            Umami, running on this same server, records it: the page, the page you came from, your browser, operating system and screen size, your
            language, and your country, which the server works out from your IP address. Umami sets no cookie and stores no IP address. It tells visits
            apart by a value derived from your address and browser; that value is never stored and cannot be turned back into either. What it keeps are
            counts, which only the site's owner reads. Blocking <code>/_u/script.js</code> stops the counting and nothing else.
          </li>
          <li>
            <strong>An access log, for about a month.</strong> The server in front of the site writes one line per request: the time, the method and the
            address asked for, the answer's status, size and duration, the headers of the answer, and the headers the browser sent, such as its user-agent,
            its languages and the page that linked here. The address the request came from is cut to its network before
            it is written (the last of the four numbers of an IPv4 address, and everything after the first 48 bits of an IPv6 one, are dropped), what follows a{" "}
            <code>?</code> is removed from the address asked for and from the address of the linking page, and cookies are not recorded. The same cuts are
            made in the server's own log, where a request it could not pass on is written. It is there to count visits and to notice an attack, not to follow anyone: it holds no full address, no cookie
            and no identifier of its own. The log starts a new file every day, and files older than thirty days are deleted.
          </li>
          <li>
            <strong>How fast the page was, and nothing about who read it.</strong> When you leave a page or switch away from it, a small script that is part of the page
            itself sends one report to <code>/_vitals</code> at this same address: the address of the page, whether the device is a touch one, such as a
            phone, or a desktop, and five numbers, the Web Vitals. They are how long the first byte, the first paint and the largest paint took, how far the page moved while it
            loaded, and how long the slowest tap or key press took to show on screen. No cookie is sent with the report and none is set, the name of your browser
            is not read, and your IP address is not stored: for one minute a scrambled form of it is held in memory, to refuse a flood of reports, and
            that is never written anywhere. The report is a request like any other, so it leaves the same line in the access log described above
            and nothing more. The address of the page is turned into the kind of page it is before anything is counted, and what is kept
            are totals by kind of page and kind of device, which only the site's owner reads. Nothing in them can say which visitor had the slow page.
          </li>
          <li>
            <strong>Your choice of colours, in a one-word cookie.</strong> If you switch between light, dark and your system's colours, your browser
            keeps the choice for a year in the cookie <code>borgo_theme</code>, which holds that one word and nothing else. Your browser sends it with
            each request, so that the page arrives already in your colours. The server does not store it, and cookies are not written to the log.
          </li>
        </ul>

        <h2>What talks to the server after a page has loaded</h2>
        <ul>
          <li>
            <strong>The live line under "Follow a request"</strong> holds one event stream open for as long as the home page is open. The server counts the open streams
            and shows the number; it keeps nothing else about them.
          </li>
          <li>
            <strong>The form beside it</strong> sends what you type in its two fields to a Go handler, which answers and forgets it. Nothing you typed is
            written to disk.
          </li>
          <li>
            <strong>Two things to try on "New in 2.0".</strong> The house sends the name of the piece you put, and Go answers and forgets it. The bench holds one connection open
            until you cut it or leave the page, and its pieces are the same for everybody.
          </li>
          <li>
            <strong>The docs search</strong> fetches one file, the index, and searches it in your browser. What you type never leaves your browser.
          </li>
          <li>
            <strong>The report of how fast the page was</strong>, described above: one request, when you leave the page or switch away from it.
          </li>
        </ul>

        <h2>Where it runs, and who answers for it</h2>
        <p>
          The site runs on a server rented from Hetzner, in Finland, and is operated by{" "}
          <a href={AUTHOR_SITE} rel="author noopener">
            {AUTHOR}
          </a>
          , who is also the person to write to about any of this, through{" "}
          <a href="https://luigimicca.com/en/contact" rel="noopener">
            the contact page of his site
          </a>
          . Links out of the site, to GitHub, npm and others, lead to services with policies of their own.
        </p>
        <p>
          The page you are reading is{" "}
          <a href={`${REPO}/blob/main/site/pages/privacy.tsx`} rel="noopener">
            a file in the repository
          </a>
          , and so is{" "}
          <a href={`${REPO}/blob/main/site/deploy/Caddyfile.snippet`} rel="noopener">
            the configuration of the log
          </a>
          : if either changes, the history says when.
        </p>
      </article>
    </main>
  );
}
