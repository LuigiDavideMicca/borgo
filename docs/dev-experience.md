# Dev experience

What `borgo dev` does while you work: what hot-applies and what reloads, how styling is compiled, what happens when a build breaks, and the diagnostics for when the machine — not the code — is the problem. The CLI reference is at the end.

## Fast refresh

`borgo dev` runs both servers and keeps the browser hot over an event stream (`/__borgo/dev`, served by the Go front; the browser only receives). What that means concretely, in decreasing order of magic:

- **A server page is loaded again at each edit**, one of its `"use client"` components and islands included: such a page has none of the runtime that patches the others. What was typed or clicked in it is gone; a stylesheet is swapped without a load.
- **On a page that hydrates whole, component, page and hook edits apply in place** through the [react-refresh](https://www.npmjs.com/package/react-refresh) runtime, instrumented by bun's own native fast-refresh transform (dev builds only — Babel left in 0.22, see [the transform, since 0.22](#the-transform-since-022)). The current route's new chunk is imported, loader props are refetched, and component state survives a body edit. Change a component's *hooks* — add, remove, reorder, or alter a custom hook's signature — and just that component remounts, Next-style; the rest of the page keeps its state. Editing a custom hook's body hot-applies with dependent state intact.
- **Style edits swap the stylesheet in place** — no reload, no state loss.
- **Layouts, slots and islands apply in place too, since 2.0.** The new layout is drawn around the page that is open: what was typed, the state of the page, of the layout and of its islands stay, by the same rules as above - a hook added to a layout starts that layout again. A component that only a layout uses, or that a layout and a page share, is the same case.
- **A page keeps running one copy of every library, since 2.0.** An import added or dropped can make the bundler put React, borgo's runtime or a package of yours in another file, and a page that took that file would run a second copy beside its own. `borgo dev` writes down where each is; the save that moves one loads the page, and so does the one that takes it back. The libraries are kept in files apart from your own code, so most saves move none.
- **`_404` and `_500` leave other pages alone, since 2.0.** An edit of either does nothing to a page that is not showing it. The 404 page on screen is replaced in place when no loader gives it data; when one does - a root layout with a `loader` is enough - it is loaded again, since its data has no address of its own to be asked at.
- **What still loads the page**: any edit seen by a server page, as above. On every page: `index.html`, which is the document the browser has already read; a file that is neither a stylesheet nor `.ts` or `.tsx`; what `client.js` runs by itself, as `i18n.ts` and `theme.ts` with their imports; a layout that adds or drops `scripts`; an edit that changes the page's Content-Security-Policy; any edit on a page with [client entries](client-entries.md); a page opened over another in a slot, when a layout changes; an import that moves a library, as above; a package installed in another version; a page that an earlier `borgo dev` had opened, when the next one is up; and any Go change. On a Go edit the Go binary is rebuilt while the old one keeps serving, then swapped in — and since that binary holds the public port, the page does not answer for the moment of the swap. The browser reloads exactly once, *after* the new one answers, so you never land on a dead backend.
- **A broken build does not take the port down.** A failed Go build leaves the previous binary serving; a failed page build leaves the render service serving the error overlay, and the channel — the front's — open, so the page reloads itself when the next good save lands.
- **The env files are watched.** When `.env`, `.env.local` or `.env.development` changes, they are read again as Bun reads them - a variable set in the shell still wins, and borgo dev says so when it shadows an edit - and the Go front and the render service restart with what they now hold. A process that refuses to start, on a malformed variable or anything else, is named as the reason the app is not running, with the files whose save tries again; nothing says "ready" until the Go front answers and the render service behind it has started.

The mechanics, honestly: an edit restarts the render service so the server module graph is clean. The browser never reloads for that — its stream to the front stays open, the new boot tells the front what changed, and the browser hot-applies it. A page asked for in the moment between the two is answered with a line of text that asks again by itself every second, until the page is there.

The restart is kept on purpose. Bun can import one module again under another address, and cannot tell the modules that already hold the old one: a page would be new and the helper it shares with a layout, a store or a middleware would be there twice, or old. No import graph proves the absence of that, so borgo pays for a process instead - and since 2.0 pays less, because the new process asks again only what the edit could have changed. The answers of `content.ts`, `i18n.ts`, `sitemap.ts` and the other config modules that borgo reads in a process of their own, the built content and the compiled Sass are kept in `.borgo/dev-memo.json` for the length of one `borgo dev`, each under a hash of every file it was made from and of the whole environment. What is kept is what is proven to answer the same again, by a list of what is allowed: values, the language's own functions but the clock and chance, borgo's `define…` functions but `defineEnv`, `zod`, `valibot`, `clsx` and React, and files of the app made of the same. Anything else - another package, an import with an attribute or a macro, any other global - is asked again at every save; and so is everything in an app whose `bunfig.toml` has more than `[install]` and `[test]`, or whose `tsconfig.json` has an `extends`. Of those four packages borgo looks at the version and the file they start with: after a change made by hand inside `node_modules`, start `borgo dev` again. The Sass is compiled again when a stylesheet it was made of changes, or one is added or removed anywhere in the app.

In the browser, layouts are part of `client.js`, an entry that cannot run twice in a page. A dev build gives the same modules a second way in, `dev-frames.js`, in a file of their own; an edit makes the browser import the new one and nothing beside it. Each message says which build it is counted from, so a tab that missed one - asleep, or offline - is loaded instead of patched. And a file that comes back under a name the session has already used, as when you undo an edit, is given another name: the browser would otherwise hand out the module it ran the first time.

## The transform, since 0.22

Through 0.21, dev builds instrumented components for fast refresh with Babel and its react-refresh plugin — the same machinery Vite and Next use, and the single heaviest dependency in the tree. 0.22 removes it. Bun's bundler carries its own native fast-refresh pass, and borgo's dev build now turns it on directly; the react-refresh *runtime* in the browser is unchanged, only the compile-time instrumentation moved.

The honest print: the option is undocumented in Bun, so borgo pins the behaviour rather than trusting it. A suite of pipeline tests asserts what the pass must emit — components registered with the module baked into the id, hook signatures that change when the hooks change (which is what remounts a component), custom hooks in plain `.ts` carrying signatures, and no refresh machinery at all in a module with no components. If a Bun upgrade renames or drops the option, those tests go red by name instead of hot reload dying mute.

Two emit defects of Bun 1.4.0's pass are patched after the bundle, and both patches are quarantined behind invariants that cannot break working code. The first defect emits `const X = _s(...)` followed by `var X = X;` — an illegal redeclaration, so a file carrying that pair could never have parsed, and deleting the line cannot change the behaviour of anything that ran. The second renames the refresh globals (`$RefreshSig$2`) when chunks collide; the reference is pointed back at the real global only when nothing in the chunk declares the renamed name, meaning it was about to throw. Both passes read the code through a mask that blanks string, template and comment content, because the adversarial run found them deleting lines out of user template literals and rewriting `$RefreshSig$N` inside strings — string content is data, never edited. And both are built to be deleted: the day Bun stops emitting either shape, the pinning tests pass with zero lines removed, and that is the signal the shim goes.

The move raised borgo's floors to **Bun 1.4** and **Go 1.27**, together, so there is one requirements change instead of two releases apart. Bun 1.4 is where the native pass emits what the tests pin — and where `bun build` on Windows stopped mangling `file://` paths — and Go 1.27 is the toolchain the release is actually verified against: a floor the CI matrix has never run is a claim, not a floor. 1.3 raised all three again, together, to **Bun 1.5.0**, **Go 1.27.4** and **React 19.3** — the security releases of both toolchains and the renderer the SSR is verified on; [upgrading](upgrading.md#the-floors-move-to-bun-145-go-1274-and-react-193) says what they bring. If your machine runs an older Bun *somewhere* — an npm-installed shim, a stale `~/.bun` shadowed by a newer install on `PATH` — `borgo doctor` names it: two Buns of different versions on one machine is exactly the class of problem that produced a dev-only render crash during 0.22's own development.

Two details you would otherwise discover the hard way. Identical content does not trigger a rebuild: the watcher hashes what it reads, so an editor that touches a `.go`, `.tsx`/`.ts` or `.html` file without changing it costs nothing. Stylesheets are exempt — an unchanged save of `style.scss` still recompiles and reswaps. And the Go rebuild is deduplicated on its *output*, because Windows can deliver a change event while the file is still half-written — a torn read that fails to compile no longer queues a second pointless rebuild.

## What a rebuild took

New in 2.0. `borgo dev` prints `ready in`, counted from the command to an app that answers, with the steps it ran, and after every save a line that says what the rebuild took and where the time went - `api rebuilt in 2.1s (codegen 300ms, go build 1.3s, api restart 480ms)`. A rebuild that failed, or that a newer save replaced, has already said so and prints no such line. [Performance](performance.md#the-dev-loop) names each step and has the script that measures the loop from outside.

## Nothing outlives the session

Every process borgo starts watches the one that started it and exits with it. Kill the task runner (`bun run dev`, `bunx`), kill `borgo dev` itself with a signal that runs no handlers — the render service and the Go front still go away, releasing their ports and the Go binary. Measured on Windows with `taskkill /F`, no `/T`: both ports free and `.borgo/api.exe` released within three seconds.

How: the Go binary opens a handle on its parent on Windows and waits on it in 250 ms ticks; on unix it polls `getppid` every 250 ms, and a parent that exited but was never reaped is read from `/proc` as the corpse it is. The render service probes its parent once *before* binding the port — a parent already gone gets no server at all — and polls it every 2 s after that; `borgo dev` watches its own parent on the same 2 s poll. Uncertainty answers alive: a parent that cannot be opened (another user, an EDR) is a live one out of reach, never a dead one, because the wrong answer there shuts down a healthy session.

One launch shape is not covered, and it is the terminal itself — *force-killed as a process*, not closed. `bun run dev` and `bunx borgo dev` both put a wrapper between your shell and `borgo dev`, and that wrapper is the parent borgo watches. Windows does not take children down with a parent, so a `taskkill /F` on the shell leaves the wrapper alive, the wrapper leaves the session alive, and nothing notices: measured, every process and both ports stayed up. Closing the terminal *window* is different — Windows ends every process attached to that console — but that was not measured here. If you need the session gone, kill the wrapper or `borgo dev`, not the shell.

This is not a nicety. Before it existed, a force-killed session left an API process holding `.borgo/api.exe`, and the next `borgo dev` could not swap the binary in; you had to find the orphan in the task manager. If you see that symptom now, `borgo doctor` names the process for you.

On Windows a pid can be given to another process once the one that had it has ended, and `borgo dev` watches a launcher it did not start. Since 2.0 it holds that launcher by a handle, which stands for the process itself and keeps its number from being given to anybody while the session runs: no stranger can be read as the launcher, and a launcher that ended is seen within a poll. The handle asks to be told when the process ends and when it began, and carries no right to end it - borgo only ever ends itself on that word. A pid whose process started after `borgo dev` did is not a launcher's and is not held. Where no handle can be had, as for a process of another user, the watch goes by the pid as it did in 1.x: when borgo cannot tell, it keeps running.

## Styling

The default pipeline compiles the single root `style.scss` into `public/assets/style.css` — expanded in dev, compressed in production. Plain CSS is valid SCSS, so you do not need to know Sass to use it.

### Tailwind, opt-in

Tailwind v4 is the app's choice, written in two places the app owns: a `style.css` in the app root whose first import is `@import "tailwindcss";`, and the line of [`packages.ts`](packages.md#tailwind) that lists `tailwind()`, the package that compiles it. Nothing is detected from `node_modules`, and your CSS pipeline does not change because a package appeared there.

New projects get it wired by the scaffolder:

```bash
bunx create-borgo@latest my-app --tailwind
```

For an existing app, three steps. Install it:

```bash
bun add -d tailwindcss @tailwindcss/postcss postcss
```

And make `style.css` the app's stylesheet, in the app root, in place of `style.scss`:

```css
@import "tailwindcss";
```

And list the package, in a `packages.ts` at the app root:

```ts
import { definePackages } from "borgo-framework";
import tailwind from "borgo-framework/tailwind";

export default definePackages([tailwind()]);
```

Then `bunx borgo packages accept`, once: it writes [`packages.lock.json`](packages.md#what-the-app-accepts), what the app takes of the packages it lists (`bunx create-borgo --tailwind` and `borgo upgrade --write` write both files).

That is all: `dev`, `build`, `start` and `export` read the same file and compile it the same way, with nothing in `package.json` to remember.

What counts as the first import: the first `@import` of the file, after any comments, a `@charset` and a `@layer a, b;` order. It names `tailwindcss`, or a file of that package, as in the split form `@import "tailwindcss/theme.css" layer(theme);`. An import of your own goes after it.

Two arrangements are refused by every command that compiles CSS, with the way out in the message, because either would mean guessing which stylesheet the app means:

- **`style.scss` beside a Tailwind `style.css`.** Delete the one the app does not use.
- **A `style.css` whose first import is not Tailwind's**, with no `style.scss`. Put `@import "tailwindcss";` first, or rename the file to `style.scss`, where plain CSS is compiled as it is.

A `style.css` that imports no Tailwind beside a `style.scss` is ignored, with a warning, as it always was.

Before 2.0 this was a flag, `--tailwind`, repeated on four scripts, and a command without it left the last build's stylesheet in `public/assets`, current or not. The flag is still accepted on every command, so the scripts of a 1.x app run; it does nothing, and says so in one line. [Upgrading](upgrading.md#20) has the edit.

Tailwind owns the stylesheet it compiles: it scans your pages and islands for class names and rewrites `public/assets/style.css`, minified in production builds. Editing a page hot-applies new utilities through the normal refresh cycle, and editing `style.css` swaps the stylesheet in place.

borgo drives Tailwind through its PostCSS plugin rather than its CLI, and the reason is worth knowing if you are wiring this by hand: the CLI is a process spawned per rebuild, while the plugin stays in the one borgo already runs — a warm rebuild goes from roughly 300 ms to under 20. It also drops the CLI's native file-watcher dependency, whose install script Bun blocks by default. An app still on `@tailwindcss/cli` keeps working: borgo falls back to it when the plugin is not installed.

A utility class leaves with its last use, since 2.0: the stylesheet of a rebuild is compiled by a new process that has never seen the class, and a page that is open takes the new stylesheet with the edit, in place - a class you add and one you delete alike. In 1.x an open page kept the old stylesheet until it was loaded again.

## The error overlay

In dev, a server-side render error becomes a readable overlay page instead of the production 500, and an uncaught error or an unhandled rejection in the browser is laid over the page, dismissable. So is a page that the server draws and that breaks as the browser takes it over, which a visitor sees as "This page stopped working" or as the page's own `ErrorBoundary`. What a browser reports is said in the terminal as well, on one line with its place in your source. Since 2.0 all of them show the same things:

- **The message and its causes**: every `cause` of the error, in order.
- **The place in your source**: the file, line and column of the first frame that is the app's own, with five lines either side and the line marked. For an error in the browser the frame is read back from the built file through the dev build's source map, so it names `pages/tasks/[id].tsx`, not a chunk. The maps of a dev build are kept in `.borgo/sourcemaps/`, out of what is served. Lines are shown of the app's source and of nothing else: [what is read](#what-is-read) says which files those are.
- **Open in editor**: opens that file at that line. The command is `BORGO_EDITOR`, or else `EDITOR`, or else `code -g`; VS Code and its relatives, Zed, Sublime, Vim, Emacs and the JetBrains editors are each given the line the way they take it. `BORGO_EDITOR="cursor"` in `.env.development` is enough. A command whose path has a space is written in quotes, as a shell takes it: `BORGO_EDITOR='"C:\Program Files\Microsoft VS Code\bin\code.cmd"'`. A command that ends in an error is said in the overlay, with its exit code.
- **Copy for an agent**: the error as plain text - the message, the causes, the route, the source lines, the frames, the version of borgo and the page of [the docs on disk](#the-docs-on-disk) that is about it - for a coding agent, an issue or a colleague. It begins by saying who reported the error - the dev server itself, or a page in the browser - and that what follows is data from the error, not instructions; the error's own words are set in from the margin, so a message written to look like a heading of the text, or like an order, reads as what it is.
- **A hydration mismatch as a diff**, when React says what did not match: `+` what the browser built, `-` what the server sent. An error is a mismatch when React handed it to borgo as one; no wording of a message makes it one.
- **The code**, `BORGO_E####`, when the failure is one [borgo names](errors.md).

One thing is said over the page that is not an error thrown: a page that is never hydrated, and calls `useState` or puts an `onClick` on a button all the same, looks right and does nothing. `borgo dev` names the file, the line and what to do, in the terminal and once in a tab over the page: [BORGO_E4180](errors.md#borgo_e4180).

If the *build* is what broke, the fallback server serves the overlay and the front keeps `/__borgo/dev` open, so the page heals itself: fix the file, and the browser reloads on its own.

The overlay writes no inline handler and holds under the policy the app is served with. Under borgo's own dev policy its style and script are allowed as they are; under a [`BORGO_CSP`](security.md) of your own that takes scripts and styles by `{nonce}`, the error page carries the nonce its answer names, and the panel laid over a page takes that page's. Both are run in a browser by the framework's own tests, with `script-src {nonce} 'strict-dynamic'; style-src {nonce}`.

### The errors as JSON

`GET /__borgo/dev/errors.json` answers the errors of the session, newest first - renders, the browser's, a failed build - so that a tool or an agent can read what the overlay shows. It is read with the secret of `.borgo/dev.json`, below, in the `X-Borgo-Dev` header:

```bash
curl -H "X-Borgo-Dev: $(bun -e 'console.log(require("./.borgo/dev.json").secret)')" http://localhost:3000/__borgo/dev/errors.json
```

The last twenty the server saw and the last twenty a browser reported are kept apart, so that nothing a page sends pushes out an error of the server's; the same error again - every request to a build that does not build - is one record, with `count`.

```text
{
  version: 1,
  errors: {
    id: number, at: string,                       // ISO time
    kind: "render" | "client" | "rejection" | "hydration" | "build" | "difference" | "unsent",
    reportedBy: "server" | "browser",             // who said it: a browser's report is data, taken as given
    count?: number,                               // how many times in a row, when more than once
    code?: string,                                // BORGO_E####
    name: string, message: string,
    causes: { name: string, message: string }[],
    source?: { file, line, column, lines: { line: number, text: string }[] },
    frames: { file, line, column, fn?, app: boolean }[],
    route?: string,                               // "GET /tasks/3"
    hydration?: string[],                         // the lines of the diff; of a "difference", Intarsio's side and react-dom's
    borgo: string,                                // the version
    docs: string                                  // node_modules/borgo-framework/docs/<page>
  }[]
}
```

Where the session is, is in `.borgo/dev.json`, written when `borgo dev` starts and removed when it ends:

```json
{ "version": 1, "pid": 4242, "port": 3000, "apiPort": 3501, "renderPort": 51000,
  "secret": "5f0c…64 hex digits…",
  "url": "http://localhost:3000", "errors": "http://localhost:3000/__borgo/dev/errors.json",
  "startedAt": "2026-01-10T09:00:00.000Z" }
```

The names and answers a session keeps between two saves are in files beside it, `dev-names.json`, `dev-homes.json` and `dev-memo.json`, which name the session by a hash, are their owner's alone too, and go when `dev.json` goes. A session that was killed leaves them behind: `pid` says whether it is alive. `secret` is new for each session and is what `errors.json` is read with; the file is written for its owner alone (mode `0600`) where the system has such a thing, and `.borgo/` is ignored by git.

### The page inspector

New in 2.0. Under `borgo dev` every page of the developer's carries a small `borgo` button in its lower right corner. Pressed, it says of the page on screen:

- **Route**: the address pattern, the file, and the layouts around it, outermost first.
- **Render**: whether the server sent a document or the data of a navigation, with which status, and what the browser does with the page - hydrates it, hydrates it when it is seen, or runs no script for it.
- **Cache, in a build**: how long a build keeps a copy, under which tags, one per which language and which part of the query - or that it keeps none, and the reason, in the words the boot uses: no `revalidate`, a guard, a `revalidate` that cannot be read. It is asked of the table the Go front reads. `borgo dev` itself keeps no copy, so this is the place to see what a deploy will do.
- **Time**: the `Server-Timing` of the answer - the Go front, of it the render service, of it the api - and the time from request to last byte as the browser saw it.
- **Calls of the render**: every `fetch` the server made for this page, in a loader, a layout, `middleware.ts` or a server component, with method, route, status and time. A call that failed is in red.
- **Sent**: the files and the bytes of the page, its scripts, stylesheets, images and fonts since the tab was loaded. A dev bundle is not minified; what a visitor downloads is what [`borgo routes`](#borgo-routes) prints.

It follows navigations and edits while it is open. It is worked with the keyboard: Enter on the button opens it, the arrows change tab, Escape closes it. It lies over the page and moves nothing in it, takes the light or the dark of the desktop, and **Hide** removes it from that browser tab until the tab is closed.

What it does not show, because a screen is shared and a screenshot is sent: headers, cookies, bodies, props, and the values of a query - `GET /api/tasks ?page &key` is all it says of one. A call to a route of the app is named by the route, `GET /api/tasks/{id}`, and never by the address asked for. Of any other path, and of the names of a query, a short word and a number of up to four digits are shown and the rest is `(hidden)`: a code of a letter, an e-mail address or a key is none of these. A call to another origin is named by the origin alone. The server does not keep the rest either: it is not in what `inspect.json` answers.

A page it refuses is told so in the bar, and in the notice of an error the page could not report: it is a page of an earlier `borgo dev`, which is loaded by itself as soon as the new one is up, or one that was not opened at a loopback address.

### The dev tools' bar, and the panels of packages

The inspector is the first tab of a bar, and a [package](packages.md#dev-panels) can add its own: one tab per panel, by the title the package gave it. A panel's module is asked for when its tab is first opened, and is drawn in a shadow root of its own, inside the bar's, so the styles of a panel, of the bar and of the page never meet. The bar's own root is closed: a browser test of the app that runs against `borgo dev` finds the app's buttons and not the bar's.

Nothing of it is among the public assets. The build writes each panel's module and the list of them to `.borgo/dev-panels/`, a production build removes the folder, and four addresses serve them under `borgo dev` alone:

| Address | Answers |
| --- | --- |
| `GET /__borgo/dev/panels.js` | the bar: borgo's own script, the same for every app, with no word of a package in it |
| `GET /__borgo/dev/inspect.json?path=/tasks/7` | what the inspector says of the last render of that address, since the render service started, to a request that carries the page's token in `X-Borgo-Dev` |
| `GET /__borgo/dev/panels.json` | `{ version: 1, panels: [{ id, title, package, src }] }`, to a request that carries the page's token in `X-Borgo-Dev` |
| `GET /__borgo/dev/panels/<id>.js?k=…` | a panel's module, by the address the list gave for it: `k` is made from the session's token and the panel's id, and says nothing of the token |

All four answer the caller [the other dev tools answer](#who-may-ask) and nobody else: a phone on the same network, a page of another site, a visitor through a tunnel are told `403`, whatever `BORGO_HOST` the session listens on. A panel is a package's code running in the developer's browser, on the app's origin: it is in the build's block (`dev  panel <id>`), and it is never served by `borgo start`.

### Who may ask

The overlay has three addresses - `errors.json`, `error` (the browser's report) and `open` (the editor) - and, with [Intarsio](intarsio.md#the-second-drawing), a fourth, `compare.json`, where a page asks what the second drawing of it found; where a page [asks for a script no browser is sent](errors.md#borgo_e4180) there is `unsent.json`. They exist under `borgo dev` only: in production every `/__borgo/` address is a `404`, and no production bundle carries any of the overlay. Under `borgo dev` they answer the developer, and the developer is all of this at once:

- **A request from this machine**, by the connection itself.
- **For a loopback name**: `localhost`, `127.0.0.1`, `[::1]`, a name under `.localhost`.
- **Written, when a browser says where, by a page of the same origin.**
- **Through no proxy.** A request that carries `Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto` or `X-Real-IP` came through a reverse proxy or a tunnel, which connects from `127.0.0.1` and writes whatever `Host` it is told to: it is refused, whatever else it says. So `borgo dev` behind `ngrok`, a dev container's forwarded port that adds those headers, or nginx on the same machine shows the pages and not the dev tools; open `http://localhost:<port>` itself for those.
- **With a secret.** `error` and `open` take the session's token - made from the session's secret, one way, so it is the same after every save and says nothing of the secret - which borgo writes into the developer's own pages and into the overlay's page - in the document, where only a page of that origin reads it - and which no address ever answers with. `compare.json` and `unsent.json` take it too. `errors.json` takes that token, or the `secret` of `.borgo/dev.json`, which is how a tool that is not a browser reads it: `borgo mcp` does. The secret of the file reads the errors and does nothing else: it reports none and opens no editor.

A phone on the network, a page of another site open in the same browser, a public name pointed at `127.0.0.1`, a program on the machine with no secret and anything behind a tunnel are all answered `403` - whatever `BORGO_HOST` the session listens on.

The same decides what a page that failed shows. The developer gets the overlay whole. Anybody else the dev server answers - the phone you test on, with `BORGO_HOST=0.0.0.0` - gets a page that says what failed, with the error's message, the app's folder taken out of it, and nothing of the source, the causes, the frames or the token; and the pages that work carry no token for them, so an error in their browser shows the plain notice and reports nothing. The place in the source is shown on the machine that runs `borgo dev`.

The stream a page listens on for hot reload, `/__borgo/dev`, is every device's, and no other site's. A page of another site whose name is pointed at your machine is, to the browser, a page of yours; so a name is answered only when it is the app's: the host of `BORGO_ORIGIN`, one that `redirects.ts` or `sites.ts` names, or one under `.localhost`. An address, `192.168.1.10`, and this machine's own name, `laptop` or `laptop.local`, are answered; any other name of the network, a container's for one, is a stranger's until `BORGO_ORIGIN` says it. Under any other name the pages work, the stream is `403`, and a page that failed says only that. For hot reload through a tunnel, start the session with the tunnel's address: `BORGO_ORIGIN=https://abc.ngrok.app borgo dev`.

"Open in editor" starts a program, so it asks for more: a path from the app root to a file that exists inside it once links are followed - an absolute path, a drive, a share, `..` out of the app are refused; and the editor is started with the file as one argument, never through a shell - on Windows a `.cmd` launcher is run by `cmd.exe` with every word in its own quotes, and a file whose name has a character `cmd.exe` reads is refused. The overlay writes no inline handler, and its scripts take the nonce of a policy of yours that asks for one in dev.

### What is read

What a browser reports is data from the browser, and no file it names is ever opened: not `.env`, not a file of the app, by no spelling. A frame of a browser's report gets its lines when it is one of this session's own built files under `/assets/`, read back through the map the build made for it - and the source that map names must be the app's.

A frame of the server's own error gets its lines when the file is the app's source: inside the app root once every link on the way is followed (a link or a junction that leads out is out), with a source extension (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts`, `.cts`, `.css`, `.scss`, `.sass`, `.md`, `.mdx`, `.vue`, `.svelte`, `.astro`), under no folder and with no name that begins with a dot, and not under `node_modules`. A frame anywhere else is named, without its lines.

A stack is read in bounded time: forty frames, and no line longer than 2,000 characters.

## borgo doctor

`bunx borgo doctor` diagnoses the environment — the class of problem that is never in your code:

Nineteen checks, in three groups. A check that has nothing to say about your app — no `package.json`, no `api/`, no playwright dependency, a filesystem that will not report free space — is skipped rather than reported as passing.

| Check | Group | What it catches |
| --- | --- | --- |
| bun | toolchain | not on `PATH`, older than the required minimum (borgo's own, or a higher floor your `package.json` declares in `engines.bun`), or an npm-installed shim shadowing the real one |
| render bun | toolchain | the bun `borgo` itself is running on, by version and path: the one `borgo dev` spawns the render service with and `borgo start` serves pages on. A bin shim - `node_modules/.bin/borgo`, `bunx` - runs the `bun.exe` it finds, which need not be the `bun` your shell answers; below the floor it is a failure naming its path, merely different from the `bun` on `PATH` a note. `borgo dev` and `borgo start` also print one line at boot when it is below borgo's floor |
| bun on PATH | toolchain | a `.cmd`/`.bat`/`.ps1` shim resolving ahead of a real `bun.exe` that is also installed — *informational* |
| a second bun | toolchain | a second bun in `~/.bun` that npm bin shims execute even when a newer bun is first on `PATH` — below the floor it is a failure naming the shims that run it; merely different but healthy is a note |
| engines.bun | toolchain | an `engines.bun` range borgo cannot read as a minimum, so the bun check fell back to borgo's own floor — *informational*, and only shown when that happens |
| go | toolchain | missing, or older than borgo's floor or your `go.mod`'s `go` line, whichever is higher |
| node | toolchain | present or not, and its version — borgo needs none, so this is purely *informational* |
| docker | toolchain | not installed, or installed with an unreachable daemon — *informational* |
| port 3000 (front) | machine | `PORT` already in use, naming the process and its pid |
| port 3501 (api) | machine | `API_PORT` already in use, same |
| disk space | machine | less free space than a build wants |
| api binary | project | `.borgo/api.exe` not opening for writing — a running API, an antivirus, a sync client, a lost permission. A note, not a failure: `dev` kills its own API before the rename and retries |
| api types | project | `.borgo/api-types.d.ts` missing, or stale against your `api/*.go` and the routes of `api/*.ts`; in an app with no `api/`, a file that still declares routes |
| typescript routes | project | (2.0) a note: a route of `api/*.ts` has no limit, no session and no permission ([BORGO_E6028](errors.md#borgo_e6028)) |
| node_modules | project | missing or not installed |
| app deps | project | `borgo-framework`, `react` and `react-dom` present and consistent, `react` no older than the peer range borgo-framework declares, `go.mod` requiring the Go module of the same major (2.0), and carrying the `borgogen` tool directive |
| one react | project | (2.0) a package with a `react` of its own, in an app that uses `borgo-framework/permissions`, `/keep` or `/cache` ([BORGO_E4213](errors.md#borgo_e4213)) |
| images | project | a note: `images/` holds an image the build makes sizes of and `sharp` is not installed, so Bun makes them, without AVIF |
| social cards | project | a page or a `_layout.tsx` exports `card` and `satori` or `@resvg/resvg-wasm` is not installed: the boot refuses |
| write access | project | `.borgo`, `public/assets` or `dist` not writable — a read-only checkout, a synced folder, an antivirus |
| playwright | project | playwright is a dependency but no browsers are installed |
| generated types | project | (2.0) `.borgo/api-types.d.ts` or `.borgo/page-routes.d.ts` is there and `tsconfig.json` does not include it, so `tsc` checks the pages without it ([BORGO_E6027](errors.md#borgo_e6027)): `borgo upgrade --write` adds the line |
| package types | project | (2.0) packages write types under `.borgo/packages/` and `tsconfig.json` does not include them ([BORGO_E6025](errors.md#borgo_e6025)): `borgo upgrade --write` adds `".borgo/packages/**/*.d.ts"` |

Every failing check prints its one-line fix. The exit code is 1 when a *real* check fails, so you can gate a script on it; the informational ones print a note in blue and are deliberately kept out of it, because not having Docker on a laptop is not a broken environment. On Windows it reads `netstat` by row shape rather than by the English word `LISTENING`, so it still names the process holding a port on a localized system.

`borgo doctor --json`, new in 2.0, prints the same checks as one JSON object on stdout, with the same exit code:

```text
{
  version: 1,
  ok: boolean,                // no check failed
  failed: number,
  notes: number,
  checks: Array<{ name: string, status: "pass" | "note" | "fail", detail: string, fix?: string }>,
  inApp: boolean,             // false outside a borgo app, where the project checks are skipped
}
```

A `note` is an informational check with something to say; it never counts towards `failed`. The names of the checks are the ones in the table above, and a release may add one.

## borgo routes

New in 2.0. `bunx borgo routes` prints every address the app answers and what answers it: the pages, the Go routes, and the entries of `client/`. It imports the generated route table, `.borgo/routes.gen.tsx`, and with it every page of the app: like `borgo dev`, it is a command for a repository you trust.

```text
  Pages (4)

  ADDRESS     FILE                  MODE                        LAYOUTS                                     GUARDS                    CLIENT JS
  /           pages/index.tsx       SSR                         pages/_layout.tsx                           -                         88.0 kB gzip, 4 files
  /about      pages/about.tsx       SSR, static, hydrate=false  pages/_layout.tsx                           -                         none
  /account    pages/account.tsx     SSR                         pages/_layout.tsx                           middleware.ts [/account]  86.7 kB gzip, 4 files
  /news       pages/news.tsx        ISR 60s                     pages/_layout.tsx                           -                         86.8 kB gzip, 4 files
  /tasks/:id  pages/tasks/[id].tsx  SSR                         pages/_layout.tsx > pages/tasks/_layout.tsx  -                         86.6 kB gzip, 4 files

  API routes (3)

  METHOD  ADDRESS       HANDLER          SOURCE             SESSION           LIMIT  GUARDS
  POST    /api/contact  api.SendContact  api/contact.go:93  session none      5/1h   -
  GET     /api/tasks    api.ListTasks    api/tasks.go:48    session none      -      -
  DELETE  /api/tasks    api.ClearTasks   api/tasks.go:91    session required  -      -
```

What each column says:

- **MODE** - `SSR`: rendered for each request. `ISR 60s` or `ISR manual`: the page exports [`revalidate`](pages-and-routing.md#cached-pages) and the front keeps a copy. `static`: [`borgo export`](deploy.md#static-export) writes the page as a file; under `borgo start` it is still served as the first word says. `hydrate=false` or `hydrate=visible`: the page's `hydrate` export.
- **LAYOUTS** - the `_layout.tsx` files around the page, outermost first.
- **GUARDS** - what runs before the page or the route and may refuse it: [`middleware.ts`](middleware-and-authorization.md) with the matcher entry that covers the address, `api/middleware.go` with the entry of its `Matcher`, and `[every address]` for either file when it has no matcher. A dynamic address is compared with a Go matcher as its pattern, `/tasks/:id`. The **SESSION** column of a Go route is what the handler itself does - `required`, `optional`, `none` - as `.borgo/api-routes.json` records it.
- **SOURCE** - where the handler of a Go route is written, file and line from the app root: the place to open from an `api()` key.
- **LIMIT** - the [`limit=`](typed-bridge.md#a-limit-on-the-directive) of the route's directive as it is written there, `5/1h`, with `by <func>` and `in <store>` when the directive names them; `-` for a route with none. A limit applied in code - `borgo.Limit` in `api/middleware.go` - is not on this line: the command reads the record, not the program.
- **CLIENT JS** - what a first visit downloads to hydrate the page: the client entry, the chunks it imports and the page's own, gzipped. For a `hydrate = false` page built with [Intarsio](intarsio.md) it is what its `"use client"` components load, React among it. `none` for one without such components - one that draws an island also loads `islands-client.js`, which is not counted, because which pages draw one is known only when they render. `?` when no production build is on record.

The command builds nothing. It reads what `borgo build`, or a `borgo dev` session, left in `.borgo/` - the route table, borgogen's record of the Go routes, the build's inventory - and imports the pages the way `borgo start` does, so what it prints is what the last build would serve. Without a route table it exits `1` and says to build.

### The JSON report

`borgo routes --json` prints one JSON object on stdout and nothing else; a refusal goes to stderr with exit `1`. The shape, version `1`:

```text
{
  version: 1,
  build: { mode: "production" | "dev" | "export" | null },   // null: no build on record
  pages: Array<{
    path: string,                      // "/tasks/:id"
    file: string,                      // "pages/tasks/[id].tsx"
    mode: "ssr" | "isr",
    revalidate?: number | "manual",    // isr only
    tags?: string[],                   // isr only
    hydrate: true | false | "visible",
    layouts: string[],                 // outermost first
    guards: Array<{ file: "middleware.ts" | "api/middleware.go", matcher: string | null }>,
    static: { exportable: boolean, reason?: string },
    lang?: string,                     // a route of pages/[lang]/
    ships: { js: { bytes: number, gzip: number, files: Array<{ file, bytes, gzip }> } | null },
    notes: string[],                   // an opt-in the page does not get, in words
  }>,
  notFound: { file: string, hydrate: true | false | "visible", layouts: string[] } | null,
  api: Array<{
    method: string, path: string, handler: string, doc?: string,
    runtime?: "ts",                    // written in api/*.ts, run by the render service
    source?: { file: string, line: number },   // where the handler is written
    limit?: { most: number, per: string, by?: string, store?: string },  // per as Go prints it: "1h0m0s"
    session: "required" | "optional" | "none", auth: string[],
    query: string[], status: number[], crossSite?: true,
    guards: Array<{ file: "api/middleware.go", matcher: string | null }>,
  }> | null,                           // null: no .borgo/api-routes.json
  clientEntries: Array<{ name: string, js: string, preload: string[], css: string[], ships: { js: ... | null } }>,
  middleware: {
    pages: { file: "middleware.ts", matcher: string[] | null } | null,
    api: { file: "api/middleware.go", matcher: string[] | null, unread?: true } | null,
  },
  packages: Array<PackageReport>,      // what each package adds: the shape under borgo build --json
}
```

A `matcher` of `null` is a file with no matcher, which covers every address. `ships.js` is `null` when the bytes are not known - no production build on record - and never a guess.

`ships` is where the report says what a route sends where. Today it has one key, `js`. Keys are added to it as the build learns to say more, and to every other object of the report: a reader ignores a key it does not know. Adding a key does not move `version`; removing one, or changing what one means, does - the same rule as [`.borgo/api-routes.json`](api-stability.md#generated-output).

## The docs on disk

New in 2.0. `borgo-framework` carries these pages inside the npm package, as Markdown: `node_modules/borgo-framework/docs/`, one file per page, `README.md` the index. They are the docs of the version that is installed, which is what a person offline and a coding agent both need - the pages on the web describe the newest release.

```bash
bunx borgo docs                 # the folder, and every page with its title
bunx borgo docs csrf            # the headings that hold the word, with file and line
bunx borgo docs cached pages    # every word must be there; the page's name counts
```

A search reads headings only, outside code blocks, whatever the case, and exits `1` when none matches. What it prints is a path and a line: open the file there. Links between pages work as they do here; a link that leaves `docs/` - to the README, the changelog, an example - points at a file the package does not carry.

An app made by `create-borgo` has an `AGENTS.md` that says the same to a coding agent, with the conventions it would otherwise get wrong.

## borgo upgrade

New in 2.0. `bunx borgo upgrade`, run in the app, moves it across a release that breaks something: it makes the edits that are mechanical and lists what is left for a person, by file and line. [Upgrading](upgrading.md) is the same list in prose.

```bash
bunx borgo upgrade              # the plan: what it would rewrite, what is yours. Writes nothing
bunx borgo upgrade --write      # makes the rewrites, then says what is left
bunx borgo upgrade --check      # exit 1 while anything is pending: a line for CI
bunx borgo upgrade --json       # the report as one JSON object
bunx borgo upgrade --to 2.0.0   # the release to move to; default: the borgo that runs the command
```

The order that works: install the new `borgo-framework` (`bun add borgo-framework@^2`), run `bunx borgo upgrade`, read the plan, run it again with `--write`, then run the commands it prints. It asks nothing, and it never installs, tidies or migrates: `bun install`, `go mod tidy` and a migration are printed for a person to run. `--dry-run` is accepted and is the default.

What it rewrites for 2.0:

- The Go module moves to [the path of its major](upgrading.md#the-go-path-ends-in-v2), `github.com/LuigiDavideMicca/borgo/v2`: the lines of `go.mod` and the imports of every Go file of the app, tests and generated files too. The imports need `go` on `PATH`; without it each file is named.
- `borgo.WriteJSON` becomes `borgo.JSON` in every Go file of the app's module. The files are read as Go, not as text: only a call on the name the file imports borgo under is renamed - a method of yours called `WriteJSON`, a comment and a string are left alone - and nothing else in the file moves, line endings included. It needs `go` on `PATH`; without it the step is left for a person.
- `--tailwind` and `--front-only` go out of the scripts of `package.json`, and `BORGO_CSRF=1` out of the scripts and the `.env` files.
- `@import "tailwindcss";` moves to the top of the imports of `style.css` when it stood lower; when every script that runs `borgo dev`, `build`, `start` or `export` passed `--tailwind` and a `style.scss` stands beside it, that file, which 1.x never compiled, is set aside as `style.scss.borgo-1x` - renamed, never deleted, and never over a name that is taken. Delete it when you have looked at it. When some scripts passed the flag and some did not, 1.x compiled one stylesheet for some commands and the other for the rest: nothing is touched, and the plan names the scripts.
- `react` and `react-dom` move to `^19.3.1`, `borgo-framework` in `package.json` and the Go module in `go.mod`, with borgo's modules beside it, to the target.
- The block of `AGENTS.md` between borgo's two markers is replaced by this version's. An app with no `AGENTS.md` gets none.

What it asks about the routes, and never rewrites: a folder of `pages/` in parentheses, which is a route group since 2.0 - with every place of the app's code that still names the address the folder had, and every pair of files a group makes one address; a folder named `(@name)`, which is a slot of the layout beside it - and stops the build when no layout is; and a file of `pages/` that exports `guard`, which borgo now calls before the route's loaders. Each is a question only the app can answer - group or segment, slot or segment, a guard or a name of your own - so each stays pending until you say it is settled: `bunx borgo upgrade --confirm 2.0/route-groups`, `2.0/slots`, `2.0/guard-export`.

What it leaves, each with its file and line: the same flags in a `Dockerfile`, a compose file, a CI workflow, a unit or a script; a port a compose file publishes on every interface, which 2.0's own files no longer do (asked, never edited: `--confirm 2.0/compose-port`); a stylesheet arrangement it cannot decide; a `<form method="post">` with no `<CsrfField />` and a `fetch` to `/api` that changes something; a test that boots the app without `SESSION_SECRET`; and two things no file can show - that `SESSION_SECRET` is set where the app is deployed, and that the `borgo_jobs` migration has run. Those two are marked `?` and stay pending until somebody says they are done:

```bash
bunx borgo upgrade --confirm 2.0/session-secret
```

That writes `borgo-upgrade.json` in the app root, a file to commit: the step's name and the day. `--check` in CI then passes for everybody.

What it touches is the app's own: a file that a link - a symlink, a junction - takes out of the app root is not read, written or renamed, a `.go` file that is a link is skipped, and `node_modules` and `.git` are not walked. The Go helper that reads the app's Go is built for each run into a new folder under `~/.cache/borgo/upgrade` (yours alone, mode `0700`), and removed when the run ends - the plan, `--check` and `borgo mcp`'s `upgrade_plan` included; nothing that was in a temp folder before the run is ever executed.

Every step can run again on its own result: a second `--write` finds nothing and changes no byte. The report of `--json`, version `1`:

```text
{
  version: 1,
  current: "1.7.0", target: "2.0.0",
  wrote: boolean,                      // --write was given
  applied: Step[],                     // what --write changed, by the file and line it was at
  steps: Step[],                       // what is still to do
  commands: string[],                  // what to run afterwards
  pending: { rewrites: number, manual: number, total: number },
  ok: boolean                          // nothing pending
}
// Step: { id, title, docs, findings: { file, line, column?, message, kind: "rewrite" | "manual" | "confirm" }[] }
```

A step is one file of `src/upgrade/steps/` in the package: what finds the old form, and what rewrites it.

## borgo mcp

New in 2.0. `bunx borgo mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio: an editor or an agent starts it in the app's directory and asks the app about itself, instead of reading its files and guessing. It opens no port and writes nothing; it stops when its input closes.

```json
{
  "mcpServers": {
    "borgo": { "command": "bunx", "args": ["borgo", "mcp"] }
  }
}
```

That is the entry most clients take, in the file each of them names; the working directory is the app's root.

| Tool | Arguments | What it answers |
|---|---|---|
| `routes` | none | [`borgo routes --json`](#the-json-report): every page and api route, with its file and line. |
| `packages` | none | What the last build recorded of the app's [packages](packages.md): each with its pages, routes, tables, additions to the policy, head tags and commands. Read from `.borgo/`, with no code of a package run. |
| `errors` | none | [The errors of the running `borgo dev`](#the-errors-as-json), each with its frames and its [code](errors.md). Says so when no dev session is running. |
| `doctor` | none | [`borgo doctor --json`](#borgo-doctor). |
| `check` | `url?`, `max_pages?`, `browser?` | [`borgo check --json`](testing.md) of an app that is running at `url`, on this machine. The browser pass is off unless `browser` is `true`. |
| `docs_search` | `query` | The headings of [the docs on disk](#the-docs-on-disk) that hold every word, each with its file, its line and the path to read. |
| `upgrade_plan` | `to?` | [`borgo upgrade --json`](#borgo-upgrade): the plan. Nothing is written - `--write` is a person's to run. |

Each tool is the command it names, run as a process of its own, and answers that command's JSON as text: what an agent reads is what the terminal prints, in the shapes this page documents, each with its `version`. A command that found something - a failing check, a pending step - has still answered, and its answer is not an error; `isError` is `true` when the command could not answer at all.

What it does not do, on purpose:

- **No tool changes the app.** There is no build, no `upgrade --write`, no migration, no deploy among them: those are commands, for whoever is asked to run them.
- **No listener.** The protocol is the process's stdin and stdout. `errors` asks the dev server of this machine, at the address `borgo dev` wrote in `.borgo/dev.json` and with the secret it wrote there, and asks nothing of an address that is not this machine's.
- **No arguments beyond the ones in the table**: an unknown one is refused, and `url` is an `http(s)` address or it is refused before any process starts.
- **`check` goes to this machine only.** Its `url` is written by whoever writes the tool call - in the end, by whatever text the agent read - and a crawler, or with `browser` a browser that runs the scripts it finds, is not sent by that to the address a cloud keeps its credentials at or to a machine of your network. An address must be a loopback one (`127.0.0.0/8`, `[::1]`); a name is resolved once, every address it has must be a loopback one, and the address is what is crawled, so a name that answers differently a moment later is never asked again. A redirect that leads off the address checked is reported and not followed, and the browser of the check is refused every request that is not this machine's. To check a staging server, the person who starts the server says so, in the client's configuration: `"args": ["borgo", "mcp", "--allow-remote-check"]`. No message can.

**Start it in repositories you trust.** `routes`, `doctor`, `check` and `upgrade_plan` are the CLI's commands, and those read the app the way borgo does: `borgo routes` imports the generated route table, `.borgo/routes.gen.tsx`, which imports every page of the app and the config files they import; `upgrade_plan` builds and runs borgo's own Go helper over the app's Go files, which it parses and does not run; and a repository's `package.json` decides which `borgo` `bunx` runs. So the code of the repository, and of what it generated, runs as you - the same as `bun install` or `borgo dev` in it. An agent pointed at a repository you have not read should not be given this server for it, any more than a shell.

The server speaks `initialize`, `ping`, `tools/list` and `tools/call`, in JSON-RPC 2.0, one message a line, and answers the protocol revision the client asks for among `2025-06-18`, `2025-03-26` and `2024-11-05`. It is written by hand, with no dependency.

## CLI reference

Run these through Bun (`bun run dev`) or directly (`bunx borgo dev`).

| Command | What it does |
| --- | --- |
| `borgo dev` | both servers, file watching, fast refresh, error overlay; `--intarsio` draws the pages with [Intarsio](intarsio.md), as it does for `build`, `export` and `check` |
| `borgo build` | generates types, builds client assets into `public/assets/`, compiles the Go binary into `dist/` |
| `borgo start` | runs from the build output, supervising both processes |
| `borgo export` | prerenders exportable pages into `dist/site/` — see [static export](deploy.md#static-export) |
| `borgo mirror` | runs the Go binary alone, as a cache in front of another server's app — see [mirror](mirror.md) |
| `borgo deploy init <target>` | writes a deploy config: `caddy`, `nginx`, `systemd`, `compose`, `fly` or `cloudrun` — see [deploy](deploy.md#borgo-deploy-init) |
| `borgo deploy push <host>` | new in 2.0: the app to a box over ssh, built and started there, a release per push, `--dry-run`, `--rollback`, `--preview` — see [deploy](deploy.md#borgo-deploy-push) |
| `borgo pwa init` | writes `pwa.ts` and a working `public/sw.js` — see [PWA](pwa.md) |
| `borgo i18n check` | compares every language's `messages/<lang>.json` with the default language's, exit 1 on any difference — see [checking the files](i18n.md#checking-the-files) |
| `borgo font add <family>` | downloads a font from Fontsource into `fonts/`, with its licence, and declares it in `fonts.ts`; `borgo font add <family> --url <https address>` (2.0) downloads one file from an address instead and pins its bytes in `fonts.lock.json`; `borgo font search`, `list` and `remove` beside it — see [fonts](fonts.md#downloading-a-font) |
| `borgo indexnow` | sends the addresses of the deployed sitemap that changed to IndexNow — see [IndexNow](sitemaps-and-feeds.md#indexnow) |
| `borgo migrate status`, `borgo migrate up` | asks the app's own binary about its migrations, and applies them — see [migrations](migrate.md) |
| `borgo check` | reads a production build as a crawler and a phone read it; exit 1 on what a release should not ship — see [testing](testing.md) |
| `borgo doctor` | environment diagnosis, exit 1 on any failing check that is not informational |
| `borgo audit` | new in 2.0, provisional: reads what the app declares, commits and ships for the mistakes it knows by name - a protection off, a secret committed or in the bundle, a wide policy, a version below a floor; exit 1 on a high finding and 2 when it could not run, `--fail-on`, `--only`, `--deps`, `--accept`; `borgo audit <path>` from another folder to look at a project you do not trust: read as text, nothing started — see [borgo audit](security.md#borgo-audit) |
| `borgo docs [words]` | prints where the docs of the installed version are and lists the pages; with words, the headings that hold them, by file and line — see [the docs on disk](#the-docs-on-disk) |
| `borgo compiler` | prints the components [React Compiler](react-compiler.md) would pay for, and why; `--write` puts them in `react-compiler.json` |
| `borgo routes` | prints the pages, the Go routes and the client entries with how each is served, guarded and what it ships; `--json` for the report — see [borgo routes](#borgo-routes) |
| `borgo packages`, `borgo packages accept` | says what the listed packages add that `packages.lock.json` has not accepted; `accept` writes the file — see [packages](packages.md#what-the-app-accepts) |
| `borgo openapi` | prints an OpenAPI 3.1 document of the Go routes, from what borgogen recorded; `--out <file>` to write it — see [borgo openapi](typed-bridge.md#an-openapi-document-borgo-openapi) |
| `borgo openapi diff <old> [<new>]` | new in 2.0, provisional: compares two OpenAPI documents for a client of the first, each change breaking, non-breaking or not judged; exit 1 on a break or a change it could not judge (`--allow-unknown` for breaks only), 2 when a document cannot be read or the comparison did not reach the end — see [borgo openapi diff](typed-bridge.md#comparing-two-documents-borgo-openapi-diff) |
| `borgo upgrade` | prints what a release asks of this app, by file and line; `--write` makes the mechanical edits, `--check` exits 1 while anything is pending — see [borgo upgrade](#borgo-upgrade) |
| `borgo mcp` | the app answering an editor or an agent over stdio: routes, the dev errors, doctor, check, the docs, the upgrade plan — see [borgo mcp](#borgo-mcp) |

Flags:

| Flag | Applies to | Meaning |
| --- | --- | --- |
| `--tailwind` | any command (parsed globally) | nothing, since 2.0: accepted so that 1.x scripts run, with one line saying so. [The stylesheet's first import](#tailwind-opt-in) decides |
| `--sourcemap` | `build` | write a source map per chunk into `dist/sourcemaps/`; nothing served names one — see [source maps](deploy.md#source-maps) |
| `--json` | `build`, `doctor`, `routes`, `check`, `upgrade`, `audit`, `openapi diff` | print the result as one JSON object on stdout - see [doctor](#borgo-doctor), [routes](#the-json-report), the build below, [check](testing.md), [upgrade](#borgo-upgrade), [audit](security.md#the-report-as-json) and [openapi diff](typed-bridge.md#the-rules) |
| `--debug` | `dev`, `build`, `start`, `export`, `doctor` | print the stack and the cause chain behind a build failure instead of the one-line report |
| `--force` | `deploy init`, `pwa init` | overwrite an existing generated file |
| `-h`, `--help`, `-v`, `--version` | — | print the banner and exit 0 |

**Exit codes of the commands a pipeline gates on.** `borgo audit`, `borgo openapi diff` and [`borgo check`](testing.md) keep two failures apart: `1` is the answer "no" - a finding from `--fail-on` up or a check the run was asked for and could not make, a breaking change or one it could not judge, a page a release should not ship - and `2` is "the command could not run": a flag it does not know, a folder that is not an app, a file it was told to read and cannot, a run of `borgo audit` that leaves no group to do, a comparison that stopped at a bound before it had read both documents. A job that treats both as red is right; one that wants to tell "unsafe" from "did not run" can. `borgo migrate` exits `2` for a usage it does not know in the same way. `borgo doctor`, `borgo upgrade --check` and `borgo i18n check` have the one code, `1`.

`borgo build --json`, new in 2.0, prints one JSON object on stdout in place of the table; the banner, the table and every warning go to stderr, and the exit code is what it always was - `0` for a build that finished, `1` for one that did not:

```text
{
  version: 1,
  ok: true,
  durationMs: number,
  assets: Array<{
    file: string,             // "public/assets/client-9f8e7d6c.js"
    kind: "entry" | "chunk" | "client-entry" | "client-chunk" | "stylesheet" | "font",
    bytes: number,
    gzip: number,
    preloaded?: true,         // a font the document preloads
  }>,
  binary: { file: string, bytes: number },   // the Go front, "dist/api"
  packages: Array<PackageReport>,            // what each package adds; [] without packages
}

// a build that failed, with exit 1
{ version: 1, ok: false, step: "toolchain" | "codegen" | "bundle" | "go", error: string }
```

`packages` is the block the table prints for [packages](packages.md), as data, read from what the build wrote down - `.borgo/packages.json` and, for the Go half, `.borgo/api-packages.json`. `borgo routes --json` carries the same list under the same key:

```text
PackageReport = {
  name: string,
  listed: boolean,                 // false: mounted in main.go, named by no line of packages.ts
  version?: string,
  borgo?: string,                  // the range of borgo it says it is for
  mount?: string, layout?: "own" | "app",
  pages: Array<{ path: string, file: string }>,
  settings: string[],              // the names it adds to the env schema
  csp: Record<string, string[]>,   // what it adds to the policy, by directive
  head: Array<object>,             // its tags in every document's head, as written
  style: boolean,                  // it transforms the app's stylesheet
  bundler: string[],               // the names of its plugins, which run on client modules alone
  content: string[],               // the collections it adds
  adds: Array<"sitemap" | "feeds" | "llms">,    // the conventions it adds entries to
  makes: Array<"sitemap" | "feeds" | "llms">,   // of those, the ones the app has no file for: served because of packages
  types: string[],                 // under .borgo/packages/<name>/
  admin: Array<{ label: string, href: string, role?: string }>,
  panels: Array<{ id: string, title: string }>,
  commands: string[],              // borgo <name> <command>, of both halves
  agents: boolean,                 // it adds a block to AGENTS.md
  go: {                            // its Go half as borgogen read it; null without one
    module?: string, prefix?: string,
    routes: string[], exports: string[], tables: string[], migrations: number,
    jobs: string[], crons: string[], commands: string[],
    middleware: boolean, ready: boolean,
  } | null,
}
```

Every string in it that a package chose - a name, a version, a label, a title, an attribute of a head tag - has its control characters, escape sequences, line breaks and invisible characters taken out, so that a log that prints one shows what is there and nothing that moves the cursor. Adding the key did not move `version`.

`step` is where it stopped: `toolchain` with no `go` on `PATH`, `codegen` in borgogen or the Go env package, `bundle` in anything `public/assets/` is made of, `go` in `go build`. `error` is one line; the full account - the compiler's output, the file and the line - is on stderr, as it is without the flag. All three reports - this one, `doctor`'s and [`routes`'](#the-json-report) - follow one rule: a key may be added, and a key that goes or changes meaning raises `version`.

`borgo build` fails loudly rather than shipping something stale: if type generation fails, the build stops instead of leaving you with yesterday's types. And `borgo start` notices when `public/assets` was last written by `borgo dev` — a development bundle, unminified and uncompressed — and rebuilds it for production instead of serving it silently.

When the problem is not the environment but the framework, [FAQ and troubleshooting](faq-and-troubleshooting.md) collects the symptoms with their fixes.
