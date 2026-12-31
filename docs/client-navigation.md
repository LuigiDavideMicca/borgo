# Client navigation and hydration

What reaches the browser, and what happens there: which components are sent and when they start, how one page follows another, and what a keyboard and a screen reader are told of it.

There are two kinds of page, and an app may have both:

| | A server page | A page that hydrates whole |
| --- | --- | --- |
| How it is written | `export const hydrate = false` | nothing, the default of 1.x |
| What is sent as code | its [`"use client"` components](#use-client-in-a-server-page) and its [islands](#islands) | the page, its layouts and all they import |
| A link | a document; or [the values of the next page](#going-between-server-pages-without-a-document), with `"navigation": true` | [the next page's code and props](#client-side-navigation-and-code-splitting) |

Server pages come first here. They need [Intarsio](intarsio.md#turn-it-on), borgo's own engine, which `create-borgo` asks about; for an app that has none, it is one line of `package.json`: `"borgo": { "engine": "intarsio" }`. [Navigating from code](#navigating-from-code), [prefetching](#prefetching), [scroll](#scroll-restoration), [view transitions](#view-transitions) and [what the keyboard is told](#what-a-navigation-tells-the-keyboard-and-the-screen-reader) are the same for both kinds of page, wherever a page follows another without a document.

## Server pages

New in 2.0. A page that exports `hydrate = false` is a tree of server components: it is drawn on the server, and React never reads its markup in the browser. What lives in it are the `"use client"` components and the islands it draws. How to write one is in [pages and routing](pages-and-routing.md#server-pages); here is what such a page is made of.

```tsx no-check
// pages/team.tsx
import { useApi, type ApiReader } from "borgo-framework";
import { cache } from "borgo-framework/cache";
import { Search } from "@/components/search"; // begins with "use client"

export const hydrate = false;

// asked once per request, however many components ask
const loadTeam = cache((api: ApiReader) => api("GET /api/team"));

async function Members() {
  const { team } = await loadTeam(useApi());
  return (
    <Search>
      <ul>
        {(team ?? []).map((one) => (
          <li key={one.id}>{one.name}</li>
        ))}
      </ul>
    </Search>
  );
}

async function Count() {
  const { team } = await loadTeam(useApi());
  return <p>{(team ?? []).length} people</p>;
}

export default function Team() {
  return (
    <main>
      <Count />
      <Members />
    </main>
  );
}
```

The browser is sent the page's HTML, React, and the code of `Search`. `Members`, `Count` and the page are not sent.

What is particular to such a page:

- **Each island has an id scope of its own.** The server gives each `<Island>` marker a `data-borgo-iid`, renders the island's ids under it, and the islands entry hands it to `hydrateRoot` as `identifierPrefix`: the id in the HTML is the id the hook returns, and no two islands share one. (Without the engine every island of such a page is a separate root with React's default ids: `useId` in two of them returns the same value in the browser, `_r_0_` twice, and a value other than the server's, so that a `<label htmlFor>` points at the wrong field.) An island drawn by another island is part of that one's tree, as in the browser.
- **The markup outside the islands is written for a reader that is not React**: no `<!-- -->` between adjacent texts, which React needs only to hydrate.
- **A component may be `async`**, as above, and is awaited where it stands. (`react-dom/server` also awaits it; the difference is the next line.) It asks your api with [`useApi()`](typed-bridge.md#in-a-server-component), as the page's visitor.
- **`cache(fn)`, from `borgo-framework/cache`, answers once per request**: every component that calls the returned function with the same arguments gets the same result, the same promise when `fn` is async. It is a saving and not a guarantee — with `BORGO_SSR=react`, on a page the renderer handed back, in a loader and in the browser it calls `fn` each time — so `fn` must be right when called twice. Call what it returns in a component, never in a callback that another visitor's page may run, as in `batch.then(() => loadTeam())`: the answer comes from the page of whoever runs it. (It is also in effect on hydrated pages whenever borgo's renderer renders them.) "The same arguments" means what it means to React's `cache`: an object or a function is the same when it is the same object, anything else when it has the same value (`1` is not `"1"`). Two objects holding the same data are two calls — pass an id rather than a freshly built object. A throw is remembered like a result, and nothing outlives the request: a timer that fires after the page was sent calls `fn` afresh.

A page without a client component or an island ships no JavaScript at all.

### What goes without the engine

An app drawn by `react-dom/server` may export `hydrate = false` too, as in 1.x: it gets the page's HTML, `async` components included, and its [islands](#islands). It does not get `"use client"`: such a component is then markup, its handlers never run, and `borgo build` and `borgo dev` name each one ([BORGO_E4180](errors.md#borgo_e4180)). `cache()` calls the function each time.

The engine is asked for and never assumed, because borgo's rule for 2.0 is that no app that upgrades ships more than it did, and the islands entry is one line longer with it: on the example app 1,030 bytes and not 954 (583 and 550 gzipped, 501 and 473 as Brotli). Every other file of that build is the same bytes, by hash.

There is a middle way, for an app that wants server pages and leaves its other pages to `react-dom/server`: the variable `BORGO_ENGINE=2` at `borgo build`, in place of the setting. borgo's renderer then draws the pages that export `hydrate = false`, and those alone, unless `BORGO_SSR=borgo` is set too. [The variables](deploy.md#environment-reference), and [which of them is heard](intarsio.md#turn-it-on).

A server follows its build. Started with `BORGO_ENGINE=2` on a build made without it, it would write scopes the browser does not read: it logs `borgo: BORGO_ENGINE=2 needs a build made with it` once and renders as without the variable. With `BORGO_SSR=react`, or on a React the renderer is not pinned to, `react-dom/server` draws every page; the client components of server pages are there [under every renderer](#one-page-whatever-renders-it).

### `"use client"` in a server page

A module that begins with `"use client"` is where the browser's part of a server page starts. The page imports such a module and draws its components like any other; borgo renders them on the server, sends their code and their props, and hydrates each where it stands, with real React. Nothing else of the page is sent as code: a module only server components reach — the one that reads the database, the one that formats the list — is in no file a browser is given.

- **Where the directive counts.** At the top of the module, before any statement, written as `"use client"` or `'use client'`. In the app and in `node_modules`: a UI kit that ships its components with the directive works as it is, and of a kit imported by name (`import { Dialog } from "ui-kit"`) only the modules that hold those names are sent. A page, a layout or a slot page that itself begins with the directive is refused at build ([BORGO_E4150](errors.md#borgo_e4150)): a page of client components is a page without `hydrate = false`.
- **What may be passed.** Text, numbers, booleans, `null`, lists and plain objects of those — what JSON writes — and elements. A function, a class instance (a `Date`, a `Map`, a promise), a symbol or a bigint cannot cross, and the page fails with [BORGO_E4151](errors.md#borgo_e4151), which names the prop: `props.items[2].onClick of <Menu>`. `-0` arrives as `0`, and a prop that is `undefined` arrives absent.
- **Server children.** An element passed as `children`, or as any other prop, is rendered by the server: `<Disclosure><Members /></Disclosure>` with `Members` reading the database works, and the code of `Members` is not sent. The client component gets elements it may read, count and clone, as under React, with one difference: what a component that calls a hook drew, `useApi()` included, [cannot be read](#server-children-in-detail).
- **A boundary is known by its value.** A component is a client component of the page when a `"use client"` module exports it — also one that only exports it again from a module without the directive (`"use client"; export { UserRow } from "./UserRow"`). It is then a boundary wherever the page draws that value, including where a server module imports it straight from `./UserRow`: its props there are sent too. The build names the case ([BORGO_E4155](errors.md#borgo_e4155)); import it from the client module everywhere, or put the directive where the component is written.
- **`useId`.** Each boundary has an id scope of its own, the same on both sides: the id in the HTML is the id the hook returns in the browser, and no two boundaries share one. A trigger that names its panel with `aria-controls` finds it.
- **`<ViewTransition>` of a server page.** Such a page is rendered by `react-dom/server`, and its client components are hydrated as elsewhere. A client component directly inside a named one is written with the name `name_1` and not `name`, which matters only to an animation that pairs the two names across pages.
- **A hundred deep.** Client components may stand in one another a hundred deep - a thread of replies, each drawing the next among its children. The browser's stack is what ends it, sooner the more each component is made of. The deeper ones keep the server's markup and have no code, and the console names each. For a thread that can be longer, write a flat list with the depth of each reply as a number, or make the whole thread one client component.
- **Context crosses server children.** A provider in a client component reaches the client components among its server children, as in one tree: a theme, a session or a query-client provider drawn by the root layout around `{children}` is read by every client component of the page, on the server and in the browser, and a new value reaches them in the same commit. What a *server* component provides is another matter: it is read while the server renders, by server and client components alike, and is not sent — in the browser a client component finds that context's default. Provide from a client component what client components read.
- **Events** bubble as in one tree: a click inside a boundary that sits in another's server children reaches the outer component's handlers.
- **An error nothing catches.** An error boundary of your own, in a client component, catches what the client components below it throw, server children among them, and the rest of the page stays as it is. An error no boundary of yours catches does what it does on a page that hydrates whole: the page is replaced by the plain notice — "This page stopped working", with a button that loads the page again — and nothing of the error is in it. It is the same boundary and the same notice (`makeRouteBoundary`), and it stands where the page stood: the layouts stay as they are, and their client components keep their state and go on answering. Where the page exports an `ErrorBoundary` and the export is a client component of the page (it comes from a `"use client"` module the page imports), it is shown instead of the notice, with the error; its `reset` loads the page again, since what the server wrote of the page cannot be drawn again in the browser. An `ErrorBoundary` written in the page's own file is a server component there and is not shown: the notice is. The handler given to `onClientError` is told once, where a client module of the page imports `borgo-framework`. An error thrown by a client component of a *layout* that nothing catches still costs the whole content of `#root`, with the notice in its place. React says the error in the console once. Under `borgo dev` the error overlay opens over the notice with the message, the components React was rendering and the line of your own source.
- **Islands beside them.** A server page may draw `<Island>` and client components on the same page, and an island among a client component's server children: an island stays a root of its own, hydrated by the islands' entry as on any `hydrate = false` page, and keeps its state when the server children it stands in are hidden and shown again. One that waits among server children the component has not drawn yet (a closed dialog) is hydrated when they are first shown. A client component drawn *by* an island is part of that island, not a boundary.

**What it costs: about 66 kB for the first one**, nearly all of it React. That is what a visitor's browser is sent, in Brotli, for a server page with one small button (measured on 31 December 2026 with React 19.3.1; the same files are 76 kB gzipped). The next components add their own code alone, and one far down the page [can wait](#react-only-when-a-component-is-near).

In detail, on a test app (`packages/borgo/test/fixtures/boundaries-app`, which has a hydrated page and an island beside its server pages; gzipped, React included): a server page with one boundary is the document and four scripts, 76.3 kB — React, the page's entry, the component in a file of its own because other pages draw it too, and the boundary both kinds of page are rendered in (the notice of an error nothing caught); a page hydrated whole is 80.0 kB, and the same counter as an island 70.4 kB. The page's entry is generated for that page: its client components and about 7.1 kB (14.8 kB minified, 6.4 kB in Brotli) of code that finds them, hydrates them as one React tree, and makes elements of the server children a client component is handed - at once, or when it first looks into one. In an app of server pages alone the boundary is in the entry, which is then about 7.3 kB. `packages/borgo/test/boundaries-budget.test.ts` holds that code to its measured size.

A document in which a client component stands among the server children of another — a provider around `{children}`, a counter inside a disclosure — asks for nothing more: every client component of the page is in one React tree, mounted by the page's entry, and a context provided by one reaches the others as it would in a page hydrated whole. There is no file of its own for this (until 2.0's one-tree runtime there was one, `b--nest-<hash>.js`; a build no longer writes it).

An app that has islands as well pays for the two to meet: each page's entry is 37 bytes longer (23 gzipped) and the islands' entry 79, so that an island among server children shown later is hydrated then. An app with boundaries and no island does not pay the 37; an app with islands and no boundary pays nothing.

In an app that has hydrated pages or islands as well, the entries are built with the pages' bundle, and there is one React in `/assets/`: a page with an `<Island>` and a boundary is seven requests and 78.1 kB, and a visitor who goes from a hydrated page to a server page fetches 7.1 kB more, not React again. The price is paid in requests by the other pages of such an app: the bundler keeps React apart from what only hydrated pages use, and each module both kinds of page import in a file of its own, so on the test app the hydrated page asks for eight files where it asked for four, and the island page for five where it asked for three, of the same bytes in all. An app whose pages are all server pages is not touched by this, and neither is any build without boundaries. Under `borgo dev`, and where `client.config.ts` sets `islands: true` or `shared`, the entries are a bundle of their own with a React of their own.

When several server pages share a client component, the bundler moves it into a file of its own, and each of those pages asks for one file more, however small it is: one module in the browser whichever entries are loaded, which is what keeps a store or a context one.

#### React only when a component is near

A server page asks for React and the code of its client components as it loads. A component can say that it may wait:

```tsx
"use client";
import { useState } from "react";

export const hydrate = "visible";

export function Reviews({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  return <button onClick={() => setOpen(!open)}>{open ? "Hide" : `Show ${count} reviews`}</button>;
}
```

**A page waits when every client component of it says so**, those of its layouts included. It then loads one script of 1.5 kB (gzipped), and React and the components when the first of them is within half a screen of the window, or when the visitor first presses, clicks, touches, types a key or moves the focus anywhere on the page. A component that has no box as the server draws it - a banner that shows itself once it runs, a `<style>` - counts as near when the element that holds it is. The whole page starts then, as one tree: `useId`, context and portals are what they are on a page that does not wait. One component without the line keeps the page as it was, to the byte, and `borgo build` names it: `pages/product.tsx: its client components do not wait to be near, and React comes with the page: components/Nav.tsx does not say export const hydrate = "visible"`.

- **How it is written.** In the component's own file, one that begins with `"use client"`, as `export const hydrate = "visible"` with the value written out: the build reads it without running the file. Another value, a variable or an `export { hydrate }` stops the build ([BORGO_E4150](errors.md#borgo_e4150)). A file that only hands on other files' components says it for itself. A client component of a package that does not say it keeps the page from waiting: import it from a file of your own that begins with `"use client"` and says it, and the page imports yours.
- **When not to write it.** On a component that is on the screen as the page opens. The page starts at once there too, but after a trip to the server more: on a page with one such button, behind 150 ms of delay, it answered after 980 ms and not 790. Far below the fold it is the other way round: the same page asked for 1.8 kB of script and not 65.7, in Brotli, had loaded after 445 ms and not 796, and the button answered 533 ms after the visitor jumped to it.
- **Before React is here** the page is the server's HTML. Links and native forms work. A click on a component is not kept: the press that wakes the page is not played again. What was typed stays, in a field the component controls too: the component is told with an `input` event (`change` for a `<select>`) as it starts, which any other listener of the page hears as well. It covers what is typed while React arrives and every choice of a `<select multiple>`. A checkbox or a radio button it controls is not told, and shows the component's own value the next time that is drawn; where a tick must not be lost, leave the line out. The same for text typed in an element with `contentEditable`: nobody is told of it, and it is lost.
- **A form that may be sent before React is here** is sent by the browser, not by your `onSubmit`. Without a `method` that is a GET, and its fields go in the address: a login form with only `onSubmit` puts the password there, in the history and in the logs. Write `method="post"` on it, and an [`action`](pages-and-routing.md#form-actions) of the page that answers it; or leave the line out, which makes that time shorter and does not end it.
- **What your own scripts change in the page before React is here** they change under a component that has not started: React expects the server's HTML there, and draws the component anew where it finds something else, or reports it. Change only what no client component draws, or wait for the component.
- **Links.** On a page that waits a link loads a document, also in an app with [`"navigation": true`](#going-between-server-pages-without-a-document). Once the page is live its links are as elsewhere, and a page that is reached by data is live at once, whatever its components say. A page over which [another may open](pages-and-routing.md#slots-a-layout-with-more-than-one-hole) in a slot does not wait.
- **A download that fails** is reported once, after a second - a visitor who leaves the page ends its downloads, and that is no failure; where the page being opened takes more than about a second to answer, Firefox and Safari may report it all the same - to `window`'s `error` event and so in the console, and the page stays the server's HTML. It is tried again when another component comes near, when something is touched, or when the network is back; in Safari a file that another one imports is not asked for again before the page is loaded again. After a deploy that took the old files away, the same: [files of the build before](deploy.md#files-of-the-build-before).
- **Islands** of such a page go by [their own `client`](#islands), and React is downloaded once for both.

#### Server children, in detail

What a client component may do with the elements a server component gave it. If it only draws them, as most do, there is nothing to know.

**It reads them as under React.** `Children.count`, `Children.map`, `Children.toArray` and `Children.only` see each child. `cloneElement` puts a class, a handler or a ref on one: `<Button asChild><a href="/pricing">See pricing</a></Button>`. A child's `type`, `key` and `props` are its own, a compound component finds its `<Tab>`s by type, and it may draw some children and not others. A server component among the children is replaced by what it draws; a client component among them is an element of the component around it.

**It pays for what it reads.** Beside the markup, the page holds the first level of the children: each one's tag, key and props, and its text. When a component reads `child.props.children` it gets the elements a server component wrote there, to any depth, and that much more is written into the page. A component that only draws its children reads nothing, and its page is not a byte longer. One that looks inside a child for the first time after a click gets the same elements: the browser makes them from the child's own nodes. A child of tags, classes and texts costs nothing more; a keyed row, a `{count}` or a prop the markup does not say (`style`, `href`, a number, a boolean) costs a few bytes each.

**Server components among them run first**, before the client component is rendered and at any depth, and an `async` one is waited for, unless a `<Suspense>` of the page stands around it.

**Some children are kept, and not read.** This is the one difference from React. A server child is handed over as elements only where the server could write all of it. Otherwise it is the server's markup, which the browser places as it is. Nothing is lost when it is drawn, hidden, drawn again or moved in a list, and client components inside it work. But a component that *reads* it finds one element that stands for the whole: `Children.count` says one, and `<Tabs>` cannot find a `<Tab>` in it. A child is kept in these cases:

| What is kept | What to do when it must be read |
| --- | --- |
| What a server component drew that calls a hook (`useApi`, `useId`, `use`, a context) | ask for the data in the component *around* the client one, and write the children between its tags, as `Members` does [above](#server-pages); move another hook into a client component it draws; or wrap the component in an element of the page: in `<li><Row /></li>` the `<li>` is read, and what `Row` drew is kept inside it |
| What a class component drew | write it as a function, or wrap it the same way |
| What a context provider written by a server component holds | wrap it the same way, or provide from a client component |
| What a `<Suspense>` holds, below the first level of a child, or at any level when it came after the first part of the page | wait for the data above the `<Suspense>`, or do not read what it holds |
| A child with a handler or an element in its own props | draw it in the client component |

`borgo dev` says it in the browser's console, once, when a client component reads the props of a kept child: the component, the child, the cause and the way out. It cannot see one that reads only a child's `type`, or only counts.

**`<Kept>` keeps children on purpose** (`import { Kept } from "borgo-framework/kept"`), for a component that only passes on a long list: `<Shell><Kept><Rows /></Kept></Shell>`. Nothing is written of the rows beside their markup, and the browser builds nothing of them. In Chromium, 5,000 rows that a client component passes on take 48 ms to hydrate and 6.8 MB of heap as readable children, and 4 ms and 1.9 MB in `<Kept>`; a page hydrated whole by React takes about 28 ms and 5.9 MB. In development a component handed more than 2,000 elements says so once in the console, with what building them took.

**Three limits:**

- In an `<svg>` that a client component draws, server children whose only tags are ones HTML has too (`<a>`, `<title>`, `<style>`, `<script>`) are written as HTML's and are not seen, and a client component among them is mounted twice. The console says it. Write the `<svg>` in the server component, or put them in a `<g>`.
- A `<script>` among children that were not drawn on the server does not run when they are shown.
- Draw a child that holds markup once.

#### Server children are sent whether or not they are drawn

A client component decides in the browser what it shows. So everything it is given goes to the browser — that is what lets a closed dialog open, or the second tab show, without asking the server — and a client component cannot keep anything from a visitor:

```tsx no-check
// components/Gate.tsx
"use client";
export function Gate({ allowed, children }: { allowed: boolean; children?: React.ReactNode }) {
  return allowed ? children : <p>Sign in to see this.</p>;
}

// pages/admin.tsx - WRONG: the secrets are in the page's source for everyone
<Gate allowed={user.admin}>
  <AdminSecrets />
</Gate>
```

`<AdminSecrets />` is rendered on the server and its markup is sent inside a `<template>` after the gate, for when the gate draws it. A visitor who is not an admin does not see it on the page and reads it in the page's source. This is how React's server components behave everywhere, and it is the same under every renderer borgo has.

Decide on the server, where the answer is known and nothing is sent by deciding:

```tsx no-check
{user.admin ? <AdminSecrets /> : <p>Sign in to see this.</p>}
```

When the decision has to stay in the client component as it is written — a component from a kit, a gate used in fifty places — wrap what it is given in `<OnlyIfDrawn>`:

```tsx no-check
import { OnlyIfDrawn } from "borgo-framework/only-if-drawn";

<Gate allowed={user.admin}>
  <OnlyIfDrawn>
    <AdminSecrets />
  </OnlyIfDrawn>
</Gate>
```

What stands in `<OnlyIfDrawn>` is rendered and sent only if the client component draws it while the server renders the page. It may stand anywhere among that component's children: as the prop itself, beside a sibling, in a list, in a Fragment, inside an element or under a server component. If it does not, `AdminSecrets` does not run at all, and nothing of it is in the document — which also means the component has nothing to show if it changes its mind in the browser: it is for gates, not for dialogs. It goes directly in a prop of a client component (`children`, or any other); drawn anywhere else it guards nothing, and the page fails with [BORGO_E4152](errors.md#borgo_e4152) rather than leak. It adds no code to the browser, and it has an address of its own so that an app which does not use it is built to the same files as before.

`borgo dev` says it the first time it happens: when a client component leaves server children undrawn, one line per component and page ([BORGO_E4153](errors.md#borgo_e4153)) names both and says the children were sent hidden. In production nothing is logged, and `BORGO_SSR_STATS` counts it per route.

Where they are sent: the markup a child holds is in the `<template>`, and the first level of each child - its tag, its props, a text that is all it holds - is in the page's script, with the props of the client components. Both are in the page's source. The line above is said of a component that neither drew a child nor read its props; one that reads its children (`Children.map`, `cloneElement`) and then leaves one of them out is not told of, so do not rely on the line to find a gate: what a visitor must not receive is decided on the server, or stands in `<OnlyIfDrawn>`.

#### Which React

Server pages with client components are held on React 19.3 (`react` and `react-dom` `^19.3.1`, what the package asks for). Two things they rely on are not in React's documented surface: the form of the ids `useId` gives, which the server works out for each boundary's place, and two fields of React's internals by which the browser tells a component's reading of `child.props.children` from React's own. Both are pinned by tests that fail by name on a React that changes them (`boundaries-dom.test.ts`, `boundaries-react.test.ts`, and the comparison pages in Chromium), and the weekly `react-release` job runs them on `latest`, `next` and `canary`. Where they do not hold, nothing breaks: a page whose ids do not agree is drawn anew in the browser instead of hydrated, and a component that looks inside a child for the first time in the browser finds the slot there instead of elements.

A client component that is a class is known while it renders by its own `render`, which the runtime wraps once. A class that is not itself a client component of the page — one a client component draws and hands its children on to — is not known, and what it reads of a child's children for the first time in the browser, in its `render`, is the slot.

#### One page, whatever renders it

A server page has its boundaries under every way borgo renders it. Borgo's own renderer writes each boundary so that the browser hydrates it: the server's nodes are kept, and `useId` returns the ids that are in the HTML. With `BORGO_SSR=react`, and for a page that renderer hands back (something it does not take, such as a part under a `<Suspense>` that [arrives after the first bytes](pages-and-routing.md#streaming-ssr)), `react-dom/server` renders the page: the same markup, the same props sent, the same server children, sent or withheld by the same rules — and the browser hydrates it too. `react-dom/server` numbers the page's ids as one tree, so the ids inside a boundary are those of its place in that tree: the server writes that place beside the boundary's props (a few bytes: `"4.2.3.1"`, the third of four children and then the second of three), and the browser draws the boundary at the same place of its own tree, where `useId` returns what the HTML has. The comparison with plain `react-dom` in a browser (`e2e/boundaries-tree.e2e.ts`) runs every page under both renderers. One case is still rendered anew in place of the server's markup, and a component can tell (new nodes, so what only the markup held starts over): a page on which a Suspense of a server component failed on the server while its fallback holds a client component. A production server says once per page when a page is `react-dom/server`'s ([BORGO_E4154](errors.md#borgo_e4154)).

Whether a page has boundaries is decided by the build: `borgo build` and `borgo dev` write the pages' entries where the app asks for the engine, and a server that finds them serves them, whatever its own variables say: the server follows the build. Where `react-dom/server` draws those pages, it says so once per page ([BORGO_E4154](errors.md#borgo_e4154)). A build made without the engine has none, and a `"use client"` component on a `hydrate = false` page is then what it was in 1.x: markup.

A copy of a page kept by the page cache, an export or a CDN keeps the markers and the records it was written with, and works as the first response did: nothing in them belongs to one request. (Each document marks its boundaries with a short random token, so that a comment in HTML the app itself writes — user content through `dangerouslySetInnerHTML` — is never taken for a boundary. It is not a secret and not the CSP nonce: in a copy everybody can read it. What the copy holds was written before, and borgo takes the token out of what is drawn into the copy for each visitor, its [live parts](kept-components.md).)

What enters the page later is covered too. The last script of a kept or exported document gives its markers another random word, so HTML that a deferred script, an island or an answer you fetch puts in the page is never read as borgo's, even if the page's own entry comes much later. **One case is not covered**: a script of yours that puts visitors' HTML in the page while the document is still being parsed - an inline `<script>`, or an `async` one that arrives early. HTML with the token of the copy could then pass for a client component: it is shown as one, with props the server wrote, and nothing of its own runs. Put such HTML in the page from a `defer` or `type="module"` script, and sanitize it as always. And a page is a kept one when it says `revalidate`: if you let others keep its document with a `Cache-Control: public` header of your own, borgo does not know, and its copies have no word of their own.

Client-side navigation to and between server pages is the full page load `hydrate = false` pages always had, unless the app asks for what follows.

### Going between server pages without a document

New in 2.0, and off by default: a link between server pages loads a document, as links do. Write [`"navigation": true`](intarsio.md#turn-it-on) beside the engine, `"borgo": { "engine": "intarsio", "navigation": true }`, and build. A link to a server page is then answered with the page's **values** instead of its document, and the browser changes the page on screen into the next one. A layout the two pages share stays where it is: its client components keep their state, its fields what is typed in them ([a form that posts](#a-form-that-posts-is-drawn-anew-at-another-address) apart), its boxes their scroll. What the pages do not share is drawn anew. Under `borgo dev` and in a static export the setting does nothing: documents are loaded there.

There is nothing to write. History, scroll, focus, the title that is said, prefetching, [view transitions](#view-transitions) with `prefers-reduced-motion`, `navigate()` and `revalidate()` do what they do between hydrated pages, and a visitor goes from one kind to the other in the same tab. While the next page has no answer the old one stays; a part under `<Suspense>`, or a slot's `Loading`, shows its fallback where it is new, and where the same part was on screen already it keeps showing that until the new one comes.

**What is kept is decided by place, and in a list by `key`.** A component at the same place of the same layout or page is the same component with new props, as in React; at another address the page's own part is another page, whatever it looks like, and so is a page [shown over it](pages-and-routing.md) and the page of a slot whose own parameters changed. A row of a list is known by its key: rows without one, or with the same one twice, are drawn anew. Where the answer is for another visitor - they signed in or out, or are somebody else - nothing is kept.

**The first navigation after a document keeps nothing yet.** The page that came as a document was put on screen by its HTML; the first link followed from it draws the next page whole, the shared layout too, and a menu that was open in it, a counter or a half-typed search starts again, once. From there on, what the pages share is kept as above, until the next document. It is the price of sending no code for a layout with every document ([the reasons](design/navigation-format.md)). What must survive that first link belongs in the address, a cookie or `sessionStorage`.

**Another query is the same page.** From `/tasks?sort=due` to `/tasks?sort=name` a filter keeps its text and a row its state.

#### A form that posts is drawn anew at another address

From `/edit?id=1` to `/edit?id=2` a form that kept its text would send what was written about one record for another. So where the address changes and the form's page or layout stays - another query, or another path under the same layout - every form that posts is drawn anew, with the client components in it, and what was typed in it is gone, as after a document load. borgo does not look at what the form is about.

A form *posts* when it has `method="post"`, or a control with `formMethod="post"`. The controls that belong to it by `form="its-id"` go with it, wherever they stand, and so does one whose form is not on the page. It makes no difference whether the form is in the page, a layout, a slot, a list, a dialog at the end of the document, or in what you give a client component as `children`. A form that gets - a search, a filter - keeps what is typed in it, and so does everything outside a form. borgo reads the form and not your code: **a form without `method="post"` that a script of yours sends** (`onSubmit`, `fetch`) is one that gets. Write `method="post"` on it, or give it a `key`. The same address read again, by `revalidate()` or after a mutation, leaves every form alone.

**A form that is about the same thing at every address keeps its text when you say so**, with `data-borgo-keep`:

```tsx
// app-wide, in a layout: the draft goes along from page to page
<form method="post" action="/api/chat" data-borgo-keep>
  <textarea name="message" />
</form>
```

Say it only of a form that names no record of the page: borgo changes the hidden fields and the action of such a form as the new page says, and leaves the text.

**A file and a password are kept nowhere** at another address, with `data-borgo-keep` too, and a password not while it is shown in clear either. Two fields are the client component's that draws them: a password whose value it holds in its state (`value={password}`), and a file field outside any form.

No handler of yours runs for it, neither `change` nor `reset`, nor `blur` when the field the keyboard is in goes away: one that sends or saves the form would do it by itself, half way between two records. The one exception is a listener of yours on `window` itself, in the capture phase, added before the change: it still hears `reset`, `blur` and `focusout`, so nothing that sends or saves belongs there.

What to know:

- **A form that a client component draws itself is React's.** It keeps its state and what is typed in it, as in React. An editor of one record needs a key: `<Editor key={id} id={id} />`. The same goes for a control that a component draws outside your form, with `form="its-id"` and its value in the component's state, and for a component that takes the form you gave it apart and draws one of its own from the pieces. One that only adds to your form, or shows it twice, is followed.
- **A part that is still to come shows its fallback** when a form that posts, or a control of one, was in it: until the new one came, the old would send to the wrong record. All of the part is anew then, a form with `data-borgo-keep` in it too. Any other part goes on showing what it had. What you type at an address before a part of the form arrives stays when it does. One case is left to you: a form that only gets while its part is late, and posts once a button in that part comes, keeps what was typed at the address before. Put `method="post"` on the form itself.
- **What is in no document is not looked into, and is drawn anew whole**: what you give a component that shows it in a shadow root, open or closed, or in an `<iframe>`, and what a component is not showing at that moment, a closed tab. The text of a form that gets goes with it there, `data-borgo-keep` or not. A form that the component itself, or a custom element, makes in its own shadow root stays its own, as below. A page whose HTML has a `<template shadowrootmode>` is loaded as a document.
- **Another record at the same address** - the visitor changes the project, a cookie says which, and the page calls `revalidate()` - is the same address to borgo, and text stays. Give the form a `key` that names the project.
- **A form without an `action`, under a page shown over it**, posts to the address in the bar, which is that of the page over it. The browser does that. Give the form an `action`.

`key` settles whatever is left: `<form key={id}>` or `<section key={id}>` is another one when `id` is.

**A long page is laid out from the top.** What is on the screen is shown first and the rest a moment after, some 2,000 letters a frame. Until then the browser's "find" does not see the last of it; printing shows all of it at once. An element with a `content-visibility` or a `contain-intrinsic-size` of its own in `style` is left as you wrote it.

**Data that changed.** [`useMutation`](mutations.md) and `revalidate()` read the page again and change it where it stands: what is typed, the focus, the scroll and the state of its components stay. The one exception is the page a visitor landed on, as long as nothing else was shown: its first reading draws it anew, and one that a mutation asks for waits until nothing is typed in it. A `<form method="post">` of a server page still posts and loads a document.

**When a document is loaded all the same.** The page is always the one the visitor asked for; how it comes depends:

- a page the tab has not shown yet is a document, unless the pointer, the finger or the focus was on its link a moment before the click, as it almost always is: the code of its components is still to come, and by data it would be slower. `navigate()` to such a page is a document too, so the state of the layout is lost there: draw a link to it, or go to a page of the same path with another query, which is known;
- after a deploy, a tab that was open before it: its next navigation is a document, and the tab is up to date;
- from a server page that has nothing for the browser in it - no client component, no island: it ships no JavaScript - or only [islands of another framework](adapter-islands.md): it ships no React, and nothing that navigates;
- to and from a page with a [client entry](client-entries.md) that does not [say it stays](client-entries.md#an-entry-that-stays-onpage), or with another [content security policy](security.md#a-pages-own-sources);
- where the page's loader throws, or it answers with a status of its own such as a 404 without a page;
- where the page shows something the answer has no form for.

`borgo_navigation_documents_total{reason}` [on `/metrics`](deploy.md#health-and-metrics) counts them.

A server page may also be [shown over another one](pages-and-routing.md#a-server-page-over-a-server-page), in a slot of a layout they share.

**An app with sessions of its own has one thing to say.** A page is changed in place only where the next answer is for the same visitor, and borgo knows visitors by its own session. If yours come from another cookie or a header, say who the request is in `api/middleware.go`, with [`borgo.WithSession`](auth-and-sessions.md#a-session-that-did-not-come-in-a-cookie); otherwise all visitors look like one, and the state of a component - never the server's data, which is always the asker's own - can outlive a sign-out that loads no document. The same goes for a sign-in or a sign-out sent with a bare `fetch()`, which borgo does not see: follow it with `await revalidate()` or `navigate()`, or send it with `apiFetch`.

**What an answer holds.** What the document holds, and no more: the values that are drawn, and what client components and [server children](#server-children-are-sent-whether-or-not-they-are-drawn) are passed. It is `?__borgo=nav` of the page's address, behind the same middleware, guards and loaders, private to the asker, or kept like the document of a page with `revalidate`, under a name of its own. Its form is borgo's own and changes without notice: it is no API, and [`/api`](typed-bridge.md) is where another program asks.

**Components that are kept.** What [`keep`](api-reference.md#borgo-frameworkkeep) stores is HTML, and an answer has none: in one the component is drawn for whoever asks, with what it would be given in a document. In a page with `revalidate` it is drawn once, for the copy of the answer, which is good for no longer than the component is and is dropped by its tags.

**A kept page with a [live part](kept-components.md#going-between-pages-by-data)** is answered from its copy too: the page at once, and each live part for whoever asks, behind the page's guard.

## Navigating from code

A link covers most navigation and an action's `redirect` covers the rest of what a form does. Two things are left, and both are functions:

```tsx
"use client";
import { navigate, revalidate, subscribe } from "borgo-framework";
import { useEffect } from "react";

export function Board({ columns }: { columns: string[] }) {
  useEffect(() => {
    // the page's data went stale somewhere other than its own form
    const channel = subscribe("board", () => revalidate());
    return () => channel.close();
  }, []);
  return (
    <main onKeyDown={(e) => e.key === "s" && navigate("/search")}>
      {columns.map((c) => (
        <section key={c}>{c}</section>
      ))}
    </main>
  );
}
```

`navigate(to)` is the road a clicked link takes: the destination's props are fetched while its chunk loads, a history entry is pushed — `navigate(to, { replace: true })` rewrites the current one instead — and nothing is reloaded. `revalidate()` runs the current page's loader again and renders what it returns where the page is: the scroll stays, and so does the state of every component that stays mounted, which is the difference from a reload. Both return a promise that settles when the page has rendered.

`revalidate()` always asks the server: what was prefetched is dropped first, of this page and of the others. When the server cannot be reached - the network is off, or a proxy answers `502`, `503` or `504` while it restarts - the page stays as it is, with what is typed in it, and the console says so; the promise settles all the same.

In the browser, neither can fail to arrive. Where there is no client navigation to take — a server page in an app without [`"navigation": true`](#going-between-server-pages-without-a-document), the site is a static export, the destination is on another origin — `navigate` hands the address to the browser and `revalidate` reloads. The one refusal is a destination that is not http(s): `navigate("javascript:…")` throws, here as everywhere a URL is handed to the browser. On the server both throw: `navigate` names what to do instead, a loader or an action returning `redirect(to)`, and `revalidate` says the loader is already running.

For the calls that change something, with the change on screen before the answer, see [mutations from the browser](mutations.md).

## Prefetching

Links scrolled into the viewport get their route chunk prefetched. Hovering, focusing or touching a link additionally prefetches its loader props — hovering waits a beat first, so sweeping the pointer across a list of fifty links does not fire fifty requests at your server; focus and touch are immediate, because both are deliberate.

Prefetched props are kept for ten seconds, consumed by the navigation that follows, and dropped whenever a form action mutates something, or a call of `apiFetch` or `api()` that is not a `GET` is answered — so a hover-then-click usually renders with zero waiting, and never renders data the mutation just invalidated. The cache is bounded, and anything evicted has its response body cancelled rather than left dangling.

The same rule covers a sign-in or a sign-out that does not leave the page: sent with `apiFetch`, `api()` or `useMutation`, from a component, an island or a client entry, it leaves no page behind that was fetched for the visitor of before. A call that borgo does not see - a bare `fetch` with the token put in by hand, an `XMLHttpRequest`, a library of its own - says nothing, and a page hovered in the ten seconds before it can still be shown: follow it with `await revalidate()` or `navigate()`, which drop them too. Do the same after a sign-out sent with `useMutation` to a handler that [invalidates tags](mutations.md): only the pages of those tags are dropped then.

The props asked for ahead carry `X-Borgo-Prefetch: 1`, and once a navigation has put a page on screen at a new address the runtime sends `GET /that/page?__borgo=view` - the path without its query, answered `204` by the go front with nothing rendered. The two are how the [access log](deploy.md#request-ids-and-logs) tells a page somebody went to from a link somebody's pointer crossed, including the click that rendered props a hover had already fetched.

Between hydrated pages, by design, props arrive as one JSON payload fetched in parallel with the chunk: loader data is not streamed on client navigations. Streaming applies to the initial server render, where it matters most.

## Scroll restoration

Every history entry gets a key; scroll positions are saved per entry in `sessionStorage`, so they survive a reload and a cross-document round trip. Back and forward restore the saved position, a new navigation goes to the top or to the `#fragment` target, and an action that redirects back to the page you were on leaves you exactly where you were.

## View transitions

A browser animates from one document to the next when the stylesheet asks for it with `@view-transition { navigation: auto; }`, and only then: between two documents. A client navigation loads no document - the runtime changes the page in place - so on its own that rule would animate the pages that ship no JavaScript and nothing else. From 1.4 an app can ask the runtime to put each client navigation inside [`document.startViewTransition`](https://developer.mozilla.org/docs/Web/API/Document/startViewTransition): the browser takes a picture of the page being left, the runtime renders the new page inside the transition's callback - with React's `flushSync`, so the page is in the document when the callback returns, already scrolled to where it will be read - and the browser animates from one picture to the other.

It is asked for, never assumed: an app that says nothing navigates exactly as it did before 1.4. One line in the root layout turns it on for every page:

```tsx
import type { ReactNode } from "react";

// pages/_layout.tsx
export const viewTransition = true;

export default function Root({ children }: { children: ReactNode }) {
  return <div>{children}</div>;
}
```

The same CSS drives both kinds, so one stylesheet animates a hydrated page and a zero-JS page alike:

```css
@view-transition {
  navigation: auto;
}

/* the header stays put while the page under it changes */
header {
  view-transition-name: site-header;
}

/* a step back slides the other way */
html:active-view-transition-type(back) {
  &::view-transition-old(root) { animation-name: slide-to-right; }
  &::view-transition-new(root) { animation-name: slide-from-left; }
}
```

With transitions on and no CSS of the app's own, the browser's default runs: a cross-fade of the whole page, a quarter of a second long. `view-transition-name` on an element - a post's image on the list and on the post, given the same name - moves it from where it was to where it is.

**What is a transition.** A link followed, `navigate()`, a step back or forward through history, and a form whose action answers with another page. Not a page shown again where it was - `revalidate()`, a link to the page on screen, a form that answers on its own page - since nothing moved, and a transition keeps the page from taking input while it runs. A navigation the runtime hands to the browser - another origin, a page with client entries or another content security policy, a page with `hydrate = false` without [`"navigation": true`](#going-between-server-pages-without-a-document) - is a document load, and `@view-transition` is what animates it.

**Which way it went.** In a browser that takes [types](https://developer.mozilla.org/docs/Web/API/ViewTransition/types), each transition carries one: `forward` for a link, `navigate()`, a form and a step forward through history, `back` for a step back, `replace` for `navigate(to, { replace: true })`. CSS reads it with `:active-view-transition-type()`, as above. A browser without types runs the same transition without one.

**Who decides.** A navigation runs inside a transition when both the page left and the page arriving asked for one: each page's own `viewTransition` export, or, where it has none, the nearest of its layouts that has one - so `true` in `pages/_layout.tsx` asks for every page, and `true` in `pages/blog/_layout.tsx` for the blog alone. Without any, there is none. And none runs:

- in a browser without `document.startViewTransition`, which renders the page as before;
- for a visitor who asked for less motion, `prefers-reduced-motion: reduce`;
- to or from a page that exports `viewTransition = false`, under a layout that said `true`:

```tsx no-check
// pages/editor.tsx: a page whose canvas animates itself
import { Board } from "@/components/Board"; // a client component

export const hydrate = false;
export const viewTransition = false;

export default function Editor() {
  return <Board />;
}
```

`viewTransition` is read in the browser, like `hydrate`; a value that is not `true` or `false` refuses the boot, naming the file. Two navigations close together are each rendered in order, and a slower one never renders over the one after it.

## What a navigation tells the keyboard and the screen reader

A full page load moves keyboard focus to the top of the new document, and a screen reader reads its title. A client navigation used to replace the page and do neither: focus stayed on the link that was clicked, in a page that was gone, and nothing was announced. Since 1.1 the runtime does both once it has rendered the new page:

- **The title is announced.** The document's title is written into a visually hidden `aria-live="polite"` element the runtime adds to the body once (`#borgo-announcer`). Give every page a `head.title`, and that title is what a screen reader says.
- **Focus moves to the heading.** The first `<h1>` in what was rendered — layouts included, so a layout that puts the site's name in an `<h1>` takes the focus on every page — or failing that the first `<main>` or `[role=main]`, is focused without scrolling. An element that could not take focus is given `tabindex="-1"`, which makes it focusable from code and leaves it out of the tab order. The next press of Tab starts from the top of the new page.

Three cases are left alone: the same page shown again (a refresh, `revalidate()`); a navigation to a `#fragment`, which is the browser's to scroll and focus; and a page in which somebody is already typing — focus is not taken from an input, a textarea, a select or an editable element that holds it.

A focused heading may show the browser's focus ring. That is the browser saying where the keyboard is; style `h1:focus` or `h1:focus-visible` if the default does not suit the design, and do not remove it without putting something in its place.

## Pages that hydrate whole

The way of 1.x, and the default of a page that says nothing: the whole page is sent as code and becomes live in the browser. It works as it did, beside server pages in the same app. Choose it for a screen of which nearly everything moves, and for an app already written so ([which way, when](pages-and-routing.md#the-page-that-hydrates-whole)).

### Client-side navigation and code splitting

Between pages that hydrate whole, plain `<a>` tags become client-side transitions — no `<Link>` component. The runtime intercepts same-origin left clicks (no modifier keys, no `target`, no `download`), fetches the destination's route chunk and its loader props as JSON (`?__borgo=props`) in parallel, swaps the composed tree in place and updates head, history and scroll. Anything it cannot handle — external links, unknown routes, a failed fetch — falls back to a normal full navigation.

**A link that is the browser's own.** `data-borgo-native` on an `<a>`, new in 1.6, leaves it to the browser: it is not intercepted and nothing of it is prefetched, as the same attribute does for a [form](pages-and-routing.md). A link to `/api` needs nothing: no page can answer there, so the runtime never takes it - a plain link to a handler that sets a cookie and redirects works as written.

```tsx
export default function Links() {
  return (
    <nav>
      <a href="/report" data-borgo-native>
        The report, loaded whole
      </a>
      <a href="/api/language?to=it">Italiano</a>
    </nav>
  );
}
```

The build emits one lazy chunk per route; React, the runtime and layouts live in the shared entry chunk, loaded once.

The same applies to `<form method="post">`: submits run the page action over `fetch` and re-render in place, keeping the scroll position — see [form actions](pages-and-routing.md#form-actions).

A link to the page you are already on refreshes it and replaces the current history entry rather than pushing a duplicate, the way the browser does — otherwise leaving the page would take two presses of the back button. A link to a `#fragment` on the current page is left entirely to the browser.

Nothing is ever taken over that the user asked for explicitly: a middle click, `Ctrl`/`Cmd`-click, `target`, `download`, and any anchor whose click handler called `preventDefault` all behave natively.

**A page shown over the one on screen.** New in 2.0: when a layout above the page has an [interceptor](pages-and-routing.md#a-page-shown-over-the-page-one-came-from) for the link's destination, the navigation does not replace the page. The props are asked for with the address being left (`?__borgo=props&__borgo_from=/photos`), the server answers the interceptor's, and it is rendered in its slot while the page stays; the address and the history entry are the destination's. A hover prefetches the same request, so the click shows what was fetched.

### Partial hydration

A page may export `hydrate` (as a literal, so the build can read it without executing the page):

- `export const hydrate = false` — a [server page](#server-pages): no props script, no client bundle, no route chunk built. What it sends as code is its client components and its islands; with neither, nothing. Form actions work, and links on it are document loads unless the app asks for [more](#going-between-server-pages-without-a-document). These pages also [export statically](deploy.md#static-export). **What such a page's loader returns stays on the server unless the page draws it** (or hands it to an island or a client component): not the page's, not its layouts' and not its slots', and the address asked with `?__borgo=props` answers with no props. What its [action returns](pages-and-routing.md#form-actions) is another matter: that goes to the browser that posted.
- `export const hydrate = "visible"` — the entry loads, but the page's chunk is fetched and hydrated only when the element marked `data-borgo-visible` (or the page root, if unmarked) scrolls into view. Right for pages whose interactive part sits below a long read.

The default is to hydrate the whole page as it loads. Client-side navigation *to* a `"visible"` page hydrates it immediately — the deferral applies to the initial load, where the HTML is already on screen.

## Islands

The way of 1.x to make one piece of a page live, and it works as it did. In an app with Intarsio, a [`"use client"` component](#use-client-in-a-server-page) does the same without a folder of its own, takes elements as children, and shares its state and context with the other pieces of the page. Choose an island for a piece in [Svelte, Vue or Solid](adapter-islands.md), and in an app without the engine.

Drop a component in `islands/` and mark it in any page:

```tsx
import { Island } from "borgo-framework";

export const hydrate = false; // the page ships no page bundle at all

export default function Guide() {
  return (
    <article>
      {/* ...static content... */}
      <Island name="Counter" props={{ start: 5 }} />
      <Island name="Counter" props={{ start: 0 }} client="visible" />
    </article>
  );
}
```

On a `hydrate = false` page each island hydrates independently — through a small dedicated entry that touches only the island markers — so a content page can carry a search box without hydrating anything else. `client="visible"` waits until the island scrolls into view, and `client="idle"`, for React's islands new in 2.0, until the browser has nothing else to do, two seconds at most. On normally hydrated pages `<Island>` renders inline as part of the page tree.

An `<Island>` can sit anywhere the page renders: in the page, in a layout, or in a component either of them draws, however deep — a theme toggle inside the site's header component, rendered by `pages/_layout.tsx`, hydrates on every `hydrate = false` page under that layout. Whether a document gets the islands entry is decided by its render: the entry is written after the body, once the render has finished, including boundaries that streamed in late, and only if an `<Island>` was drawn. A `hydrate = false` page whose render drew none ships no JavaScript at all.

An island can be written in Svelte, Vue or Solid too, drawn by the server in the same way: [islands of another framework](adapter-islands.md).

**React is downloaded when an island wants it.** New in 2.0. What a `hydrate = false` page with islands loads is an entry of about 1.5 kB with no React in it, which reads the islands of the page. React and the islands' code follow with the first island that is to live:

| `client` of the page's islands | React is downloaded |
| --- | --- |
| one is `"load"`, the default | at once: the document links the files, so they come beside the entry |
| all are `"visible"` | when the first is within half a screen of the window, so it is usually there as the island is seen |
| the others are `"idle"` | when the browser is idle |
| none is React's ([another framework's](adapter-islands.md)) | never |

Until then the island is the server's HTML: its links and native forms work, its handlers do not answer. A form in it that has only an `onSubmit` is sent by the browser, with its fields in the address: give it `method="post"`. A click before that is not kept, as before 2.0; what was typed in a field the component does not control stays. A download that fails is reported once, after a second, to `window`'s `error` event and so in the console, and tried again when another island wants it or the network is back. In Safari a file that another one imports, once it failed, is not asked for again before the page is loaded again: there such a page keeps the server's HTML until then.

**After a deploy, a page that was open asks for files of the build it came from.** The islands it has not reached yet need them, as any code that is loaded late does. `borgo build` on the server, with `borgo reload` or a restart, keeps those files. A new container has only its own, and there these islands stay the server's HTML until the visitor loads the page again: [files of the build before](deploy.md#files-of-the-build-before) says what to do.

The tradeoff, stated: the islands of an app are one download, so the first that lives brings the code of all of them. On a page React hydrates, island code rides with the client entry, and `client` changes nothing. Props must be JSON-serializable — they are inlined into the island's HTML marker, and one island with an unreadable marker is skipped without stopping the others on the page.

## Scripts that are not React

A widget written in Vue, Solid or Svelte, or plain DOM code, is a [client entry](client-entries.md): a file of `client/` that borgo bundles with the plugins of `client.config.ts`, loaded by the pages that name it in `export const scripts = ["widgets"]`. An entry runs once per document, so unless it [says it stays](client-entries.md#an-entry-that-stays-onpage) a link from a page that loaded one, or to a page that asks for one, is a full page load rather than a client navigation. An [island of another framework](adapter-islands.md) is not: it is mounted and taken away with its page.

## When the client cannot cope

Every failure mode falls back to something that works rather than to a broken page:

| Situation | What happens |
| --- | --- |
| Route chunk fails to load (a deploy changed the hashes) | full navigation to the destination |
| The props come from a build other than the one the tab is running (a deploy happened under it) | full navigation, so new data is never rendered by old components |
| Loader props fetch fails | full navigation |
| The destination is not a known route | full navigation |
| The page on screen loaded a [client entry](client-entries.md), or the destination asks for one | full navigation, so the entry runs against the page it was written for |
| A loader redirects to another origin | the browser navigates there |
| A redirect chain exceeds ten hops | full navigation, rather than looping forever |
| A redirect with a `javascript:` or `data:` scheme | refused; a navigation falls back to a full load of the link target, a form submit reloads |
| The server answers a submit with something unparseable | reload, so the page reflects whatever the mutation did |
| A submit is refused with `413` before the action ran (`BORGO_MAX_BODY`, or a proxy's body limit) | **no reload** — the form keeps what was typed and an overlay says nothing was saved and why; see [form actions](pages-and-routing.md#form-actions) |
| A submit gets `403` (stale CSRF token) or `405` (no action on that page) | native resubmit, so the browser shows the real error |
| The connection breaks before a submit is answered | **not sent again** — the action may have run, and a second post could save it twice: the page stays, and an overlay says so. Only a post that certainly never left the browser (offline, or refused by a `connect-src` without the page's own origin) is submitted natively |

The runtime never leaves a mutation in an unknown state silently: if it cannot interpret the answer, it goes and asks the server again. The two deliberate exceptions say so in an overlay and leave the draft on screen: the `413`, where the server has already said that nothing ran, and a connection that broke, where only the visitor can tell whether to send it again.

The build is named by its client entry, whose file name carries a hash of the client code: a deploy that changed only Go, or only loaders, is the same build to a tab, and its navigations stay client-side. `borgo dev` sends no build name. And when a page's own rendering throws, the page is replaced by its [`ErrorBoundary`](pages-and-routing.md#a-page-that-throws-in-the-browser) and the layouts stay.
