# Testing your app

A handler is a function of a request, a loader is a function of its context, and both are tested by calling them. borgo ships two small sets of helpers so that a test says what it is about and not how a request is built.

Nothing on this page listens on a port but [`borgo check`](#the-whole-site-borgo-check), which looks at the production build from outside. For the app as a whole — a build, a browser, a database — use whatever you already use; this repository's `e2e/` directory is Playwright against the example app under `borgo start`.

## Go: `borgotest`

```go no-check
package api

import (
	"net/http"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/borgotest"
)

func TestOnlyTheOwnerDeletes(t *testing.T) {
	// a request as the generated client sends it, made by user 2
	r := borgotest.As(borgotest.Request(t, "DELETE /api/tasks/7", nil), Me{UserID: 2})
	borgotest.SetPath(r, "id", "7")
	borgotest.Do(t, http.HandlerFunc(DeleteTask), r).Status(t, http.StatusForbidden)
}

func TestCreateAnswersWhatWasMade(t *testing.T) {
	r := borgotest.As(borgotest.Request(t, "POST /api/tasks", NewTask{Title: "write the docs"}), Me{UserID: 7})
	var made Task
	borgotest.Do(t, http.HandlerFunc(CreateTask), r).Status(t, http.StatusCreated).JSON(t, &made)
	if made.Title != "write the docs" {
		t.Fatalf("%+v", made)
	}
}
```

| Helper | What it does |
| --- | --- |
| `Request(t, "METHOD /path", body)` | A request for that path. A body that is not `nil` is sent as JSON with the `Content-Type` `borgo.Bind` asks for; with `nil` there is neither, and `Bind` answers 415 as it does to a browser that sends none. |
| `As(r, session)` | The request made by whoever `session` describes: `borgo.GetSession` in the handler reads it. It is [`borgo.WithSession`](auth-and-sessions.md#a-session-that-did-not-come-in-a-cookie): no cookie, no `SESSION_SECRET`, and `CheckSession` is not asked. |
| `SetPath(r, "id", "7")` | The values a route's pattern would have taken from the path, for a handler called without a mux. Through a mux the pattern fills them. |
| `Do(t, handler, r)` | Runs the handler inside the chain `borgo.Serve` puts around every route, so a panic answers 500 and the cookie-and-cache guard runs, and returns what was written. |
| `.Status(t, want)` | Fails the test when the status is another, and prints the body, which is usually where the reason is. |
| `.JSON(t, &v)` | Decodes the body into `v`. |
| `Allowed(t, session, action, id)`, `Denied(…)` | Since 2.0: asks the app's [permission](permissions.md#testing-who-may-do-what), with a `nil` session for nobody. |
| `.Cookie(name)` | The cookie of that name the handler set, or `nil`. |
| `.Invalidated(t, tags...)` | New in 2.0. Fails the test unless the handler invalidated exactly these tags with `borgo.InvalidateTags`; with none given, unless it invalidated none. See [mutations](mutations.md#testing). |

What `Do` does not run is `api/middleware.go` and the CSRF check: those belong to the server, not to a handler. To test a middleware of your own, wrap the handler in it before handing it to `Do`. To test a rule that depends on a real session cookie — a revocation in `CheckSession`, say — set `SESSION_SECRET` with `t.Setenv`, write a session with `borgo.SetSession` in one request and send its cookie on the next.

A handler that reads a database is tested against a database: borgo has no opinion on which, and nothing to fake one with.

## TypeScript: `borgo-framework/testing`

For loaders and actions. A server component that asks with [`useApi()`](typed-bridge.md#in-a-server-component) is not drawn by these helpers, and outside a page the hook throws: test the route it asks, and the page itself in a browser.

```ts no-check
import { expect, test } from "bun:test";
import { actionContext, loaderContext, refused } from "borgo-framework/testing";
import { action, loader } from "../pages/tasks";

test("the page shows the tasks of whoever is signed in", async () => {
  const context = loaderContext({
    url: "/tasks?done=1",
    session: { userId: 7 },
    api: { "GET /api/tasks": ({ query }) => ({ tasks: [{ id: 1, title: "x", done: query?.done }] }) },
  });
  const props = await loader(context);
  expect(props.tasks).toHaveLength(1);
  expect(context.calls[0].query).toEqual({ done: true });
});

test("a name that is taken comes back as the form's error", async () => {
  const data = await action(
    actionContext({
      form: { title: "write the docs" },
      session: { userId: 7 },
      api: { "POST /api/tasks": refused(409, { error: "there is one by that name" }) },
    }),
  );
  expect(data).toEqual({ error: "there is one by that name" });
});
```

`loaderContext(init)` builds everything a loader is handed, [`once`](pages-and-routing.md) included, from the few things a test cares about:

| Field | |
| --- | --- |
| `url` | A path or a whole address. Default `/`. |
| `params` | The values of the route's `[param]` segments. |
| `session` | Who is signed in. Nobody when absent. |
| `locals` | What `api/middleware.go` would have handed over. |
| `headers`, `method`, `body` | For the `Request`. |
| `can` | (2.0) What the visitor [may do](permissions.md#testing-who-may-do-what), by action: `true`, `false`, or the ids it is a yes for. `denied` answers from it too: 401 with no `session`, 403 with one. An action that is asked and not listed fails the test with its name. |
| `api` | The answers of the api routes the loader calls, by route: a value, or a function of the `params`, `query` and `body` it was called with. An `Error` as an answer is what the call throws; `refused(status, body)` makes the `ApiError` a refusal is. |

A route the loader calls and the test gave no answer for fails the test with the route's name: a loader that starts calling another route should say so in its tests. The calls made are in `context.calls`, in order.

`actionContext` is the same for an action, with `form` for the fields a form posts — a string, or several for a field sent more than once — and `POST` for a method.

The `api` given here is not typed against your routes: a wrong route name is caught by the loader's own types, where it is called, and an answer of the wrong shape by whatever the loader does with it.

## The whole site: borgo check

`borgo check`, new in 1.4, looks at a production build the way a crawler and a phone do, and says what a release should not ship. Run in the app's root, it starts the build with `borgo start` on `127.0.0.1` and two free ports, and stops it at the end; given an address, `borgo check http://127.0.0.1:3000`, it checks the app already running there instead.

```bash
bun run build
borgo check                 # starts the build, checks it, stops it
borgo check --strict --json # in CI: warnings fail too, and the report is JSON
borgo check --ignore /_u/   # an address the reverse proxy answers, not the app
borgo check --all-sites     # every site of sites.ts, one after the other
```

It reads `/sitemap.xml` (an index's parts too), starts at `/` and every address listed, and follows every link of the site from there, up to `--max-pages` pages (500). Addresses the sitemap and the pages write at the production origin - `https://example.com/about` - are read from the copy being checked, so a build on this machine is checked as it will be deployed. Links to other sites are not followed.

| Finding | Severity | What it means |
| --- | --- | --- |
| `broken` | error | an address of the site - a page, a link, an image, a script, a stylesheet, an `og:image` - answers 4xx or 5xx, or not at all; the report names the page that links to it, or the sitemap |
| `redirect-chain` | warning | an address that redirects to another redirect before it answers, with the chain |
| `sitemap` | warning, or error | the sitemap lists an address that redirects, or one of another site - the site's origin being the one its first address names; an error when a part of a sitemap index does not answer 200 |
| `fragment` | warning | new in 1.4.1: a link names a place on a page - `#install`, `/docs/start#install` - and the page it leads to has no element with that `id` (nor an `<a name>`); the report names the page the link is on |
| `canonical` | warning | a page with no `<link rel="canonical">`, or one whose canonical redirects or does not answer 200 |
| `hreflang` | warning | in a site whose pages name their languages with `hreflang`, a page that names none |
| `og` | warning | a page with no `og:title` or no `og:image` |
| `viewport` | warning | a page with no `<meta name="viewport" content="width=device-width">`, which a phone lays out 980px wide |
| `overflow` | error | at a phone's width, a page wider than the screen: by how much, and the first elements that reach past the edge |
| `csp` | error | what the browser said the Content-Security-Policy refused on a page: the directive and what it blocked |
| `console` | warning | another error the page wrote to the console, or threw |
| `limit` | warning | the crawl stopped at `--max-pages`, or left links unvisited for want of room: the report is of a part of the site |

A page marked `noindex` is not asked for a canonical, languages or social tags.

**A link to a section.** A `fragment` finding is a warning, so it fails a run under `--strict` and not otherwise; `--fragments=error` makes it an error whether or not the run is strict, `--fragments=off` does not look, and `--fragments=warn` is the default spelled out. The ids are the ones in the HTML the server sent: the crawl runs no script, so an id an island adds after it hydrates is not seen, and a link to one is reported - give the element its id in what the server renders. `#top`, an empty `#` and a text directive (`#:~:text=`) name no id and are never reported; a link into a page the crawl did not read, past `--max-pages`, or into a file that is no document, is not judged either way. An address is read as a browser reads it wherever it is written - in a link, a canonical, an `hreflang` alternate, an `og:image` - so the `&amp;` a serializer writes in an attribute is the `&` of the address.

**What the app does not answer: `--ignore`.** New in 1.4.1. A production site often has addresses answered by what stands in front of the app: a visit counter the reverse proxy serves at the site's own `/_u/`, as [the Umami recipe](recipe-counting-visits.md) and [`analytics` of `sites.ts`](sites.md) write it. On this machine nothing answers there, and the page's `<script src="/_u/script.js">` would be a `broken` error on every page. `--ignore /_u/` says so: an address under a path that ends in `/`, or exactly the path given, is never asked for and never reported - in the crawl, and in the browser, where it is answered empty so that it is no error in the console either. Repeat the flag or separate paths with commas; a query, a wildcard and `/` itself are refused. It hides nothing else: a page that links to `/_u/` and a page that links to a missing `/about` still reports the second.

**One site of several: `--site`, `--host`, `--all-sites`.** New in 1.4.1. A process with [`sites.ts`](sites.md) tells its sites apart by the `Host` of each request, and a check of `127.0.0.1` reads the default site. `--site react` reads the site of that id, and `--all-sites` each of them in turn: the id is looked up in `.borgo/site.json`, which the build wrote in this folder, and every request is sent with the first name the site answers under as its `Host`; with Playwright, Chromium is sent to that name, resolved to the server being checked, so the server sees what a visitor's browser sends. `--host react.example.com` does the same from anywhere, by the name itself. The process is not restarted and `BORGO_SITE` is not needed - a process started with `BORGO_SITE` is pinned to one site whatever it is asked. A link from one site to another is another site's, and is not followed. A name no site answers under exits `2`.

**At a phone's width.** With Playwright in the app - `@playwright/test`, `playwright` or `playwright-core` - and its Chromium installed (`bunx playwright install chromium`), every page is opened at 360, 393 and 430 pixels (`--widths` changes them), as a phone with touch and a pixel ratio of 3, and measured after it loads and hydrates: the overflow and the policy's refusals above. Without it that part is skipped, and the report says so; `--browser` makes a skip a failure, `--no-browser` skips it on purpose. borgo depends on no Playwright of its own.

**Exit codes, for CI**: `0` when nothing is wrong (warnings allowed), `1` when something is - an error, or a warning under `--strict` - and `2` when the check could not run: an unknown option, a build that would not start, an address that does not answer. `--json` prints the report as one JSON object, `{ target, pages, findings, browser, errors, warnings }`, each finding `{ severity, kind, url, detail }`; with `--site` or `--host` it also says `site` and `host`, and with `--all-sites` it is `{ target, sites, errors, warnings }`, `sites` being one such report per site and the two counts their totals. A check that could not run has no report: with `--json` too, exit `2` says why in a line of plain text.

Every request it makes is to the site it checks; the server it starts listens on `127.0.0.1` alone.

