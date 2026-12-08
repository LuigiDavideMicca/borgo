import { AUTHOR, AUTHOR_SITE, REPO, seo } from "@/lib/site";

const WORDS = "What borgo.luigimicca.com keeps about a visit: no cookie while you read, a visit count that stores no IP address, and an access log with shortened IP addresses, kept for about a month.";

export const head = () => seo("/privacy", "Privacy", WORDS);
export const hydrate = false;
// the same for every reader until the next deploy: rendered once and shared, an hour at a time
export const revalidate = 3600;

export default function Privacy() {
  return (
    <main className="doc-plain">
      <header className="page-head">
        <p className="eyebrow">Privacy</p>
        <h1>
          What this site keeps <em>about a visit</em>.
        </h1>
        <p className="lede">Very little, and all of it is on this page. The site is one small app on one server, and you can read its source.</p>
      </header>
      <article className="prose wrap narrow">
        <h2>What it does not do</h2>
        <ul>
          <li>
            <strong>No cookie for reading.</strong> No page sets one, not even the 404 page. There is one exception, and it is your choice: submitting the form
            in the gate section of the home page makes your browser keep <code>borgo_csrf</code>, a random value the framework uses to tell this site's
            own forms from forged ones. It says nothing about you, is not written to the log, and is deleted when you close the browser.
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
            <strong>Your choice of colours, in your own browser.</strong> If you switch between light and dark, the choice is kept in your browser's local
            storage under <code>borgo-theme</code>. It is never sent anywhere.
          </li>
        </ul>

        <h2>The three things that talk to the server after a page has loaded</h2>
        <ul>
          <li>
            <strong>The strip under the village</strong> holds one event stream open for as long as the home page is open. The server counts the open streams
            and shows the number; it keeps nothing else about them.
          </li>
          <li>
            <strong>The form at the gate</strong> sends what you type in its two fields to a Go handler, which answers and forgets it. Nothing you typed is
            written to disk.
          </li>
          <li>
            <strong>The docs search</strong> fetches one file, the index, and searches it in your browser. What you type never leaves your browser.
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
