# Design note: parallel and intercepting routes

Status: **built in 2.0**, both halves. What borgo does is documented in [pages and routing](../pages-and-routing.md#slots-a-layout-with-more-than-one-hole) - slots, then [interception](../pages-and-routing.md#a-page-shown-over-the-page-one-came-from) - and that page is the one to read. This note is the design it was built from, kept for its reasoning; where the build departed from it, the list under [What was built differently](#what-was-built-differently) says so. The note is the smallest design that fits borgo as it stands after 2.0's [route groups](../pages-and-routing.md#route-groups) and [guards](../middleware-and-authorization.md#guards-export-const-guard), written so that the build can follow it without a second round of questions. The questions it could not settle are at the end.

## The problem

Two things an app with a frame around its pages cannot say today.

**A layout with more than one hole.** A dashboard whose frame shows the page and, beside it, a feed of activity and a list of who is online. Each of the three is its own data and its own failure: a feed that is slow, or down, should not hold or take down the page beside it. Today the frame has one hole, `children`; the rest is either loaded by the layout's `loader` — one loader for everything, one failure for everything — or fetched in the browser after the page arrived.

**A page shown over the page one came from.** A grid of photos: a click on one opens it in a modal over the grid, and the address is the photo's. Sent to somebody else, or reloaded, that address is the photo's own page. Back closes the modal. Today the modal is client state with no address, or the address is the photo's and the grid is gone.

Next.js answers the two with parallel routes (`@slot`) and intercepting routes (`(.)segment`). SvelteKit, React Router and TanStack answer the first with named outlets or nothing, and the second with "shallow routing" (`pushState` with page state). The Next conventions are the ones people arrive knowing, so the names are kept where the meaning is the same, and the parts of Next's model that exist to serve its own router — `default.js` being consulted on some navigations and not others, the "soft navigation keeps the last matched slot" rule — are replaced by one rule that is the same on a full load and on a navigation.

## Parallel slots: `(@name)/`

### The convention

A folder named `(@name)`, beside a `_layout.tsx`, is a **slot** of that layout. Like a route group it is no segment of any address. Inside, it mirrors the pages of the layout's folder:

```
pages/dashboard/
  _layout.tsx                 function Layout({ children, activity, team })
  index.tsx                   /dashboard
  reports.tsx                 /dashboard/reports
  (@activity)/
    index.tsx                 what `activity` is at /dashboard
    default.tsx               what `activity` is at every other address under the layout
  (@team)/
    default.tsx               what `team` is everywhere under the layout
```

A file in a slot is a **slot page**: a module with a default component, and optionally `loader`, `ErrorBoundary` and `Loading`. It is not a route: it has no address, no `head`, no `action`, no `hydrate`, `revalidate`, `prerender`, `guard`, `csp` or `scripts` export, and the build refuses each of those in a slot page by name (`pages/dashboard/(@activity)/index.tsx exports revalidate: a slot is part of the page it is shown with, and is kept, exported and guarded with it`).

### Which slot page is shown: one rule

For a route whose page file is `F`, under a layout in folder `D` with a slot `(@name)`:

1. the file of `D/(@name)/` at the same path `F` has under `D`, route groups left out of both sides (`pages/dashboard/reports.tsx` ↔ `pages/dashboard/(@activity)/reports.tsx`; a `[param]` or catch-all file matches the file of the same name);
2. else `D/(@name)/default.tsx`;
3. else the build stops: `pages/dashboard/(@activity)/ has no page for /dashboard/reports and no default.tsx - add one of the two (a default.tsx that renders nothing is export default () => null)`.

The choice is made **at build**, per route, and written into the two route tables. There is no rule at run time, so there is no difference between a full load and a client navigation, which is the part of Next's model people trip on. A slot that should show nothing somewhere says so with a `default.tsx` that returns `null`.

Slots nest the way layouts nest: a slot belongs to the layout of its folder, and a route has the slots of every layout in its chain. A slot folder may hold route groups. It may not hold a `_layout.tsx`, a `(@slot)` of its own, `_404.tsx` or `_500.tsx` (build errors, each naming the file): a slot page that needs a frame composes it as a component. This is the deliberate limit on "nested slots" — nesting is by layouts, each with its own slots, not slots inside slots.

### What the layout receives

Each slot is a prop of the layout, named as the folder without the `@`, holding a rendered element, beside `children`:

```tsx
import type { LayoutProps } from "borgo-framework";

export default function Layout({ children, activity, team }: LayoutProps<typeof loader, "activity" | "team">) {
  return (
    <div className="dashboard">
      <main>{children}</main>
      <aside>{activity}{team}</aside>
    </div>
  );
}
```

`LayoutProps` takes the slot names as a second type parameter (`ReactNode` each). A slot named `children`, a name that is not an identifier (`(@my-slot)`), and a slot whose name is a key the layout's own loader returns at run time are refused — the first two at build, the third when the loader answers, by the same rule that keeps `borgo:layouts` out of a loader's reach.

### Data, loading and error states

- **Loader.** A slot page's `loader` is told what a page's is told, `guarded` included, and returns props for the slot's component, or throws. It is started with the route's other loaders, after the route's guards have all passed (the rule of [guards](../middleware-and-authorization.md#guards-export-const-guard): nothing of the route is asked before them). It does **not** return a `Response`: a slot does not redirect or answer for the page (refused when it happens: `a slot's loader returns props; what decides for the page is its guard or its loader`).
- **Independent failure.** A slot loader that throws does not fail the route. Its place in the data carries a marker instead of props, the server renders the slot page's `ErrorBoundary` export (or borgo's plain notice) in the slot, and the error is handed to `onServerError` as a page's is. The message that reaches the browser is the one `_500.tsx` would be given: the error's in dev, a fixed sentence in production.
- **Independent loading.** Each slot is rendered inside its own `<Suspense>`, with the slot page's `Loading` export as fallback (`null` without one), and its own route boundary. A slot page whose loader returns a promise in its props and reads it with `use()` streams in when it resolves, exactly as [streaming](../pages-and-routing.md#streaming-ssr) works for a page today; the page and the other slots are not held. A slot loader that is *awaited* holds the document like any loader — independence is opted into by returning the promise, the same contract a page has, not a second mechanism.
- **Where the data rides.** In the page's props under a second reserved key, `borgo:slots`: one entry per layout of the route, each `{ [name]: props | { "borgo:slot-error": message } }`. Everything that carries props already carries it — the document, `?__borgo=props`, an action's answer, an export, a kept copy — as for `borgo:layouts`. `splitLayoutData` hands it to the two `compose` functions (`composeElement` in `server.ts`, `compose` in `mount.ts`), which are the only places a slot becomes an element.

### How it maps onto what exists

- **The Go front: unaware.** A slot adds no address. The patterns handed over at boot are unchanged; nothing in Go reads a slot.
- **The route tables.** `routes.gen.tsx` and `client-routes.gen.ts` gain, per route, `slots: [{ activity: slot0, team: slot1 }, {}]`, one object per layout of the chain; slot modules are imported eagerly in both, as layouts are. `layoutFiles` gains a sibling `slotFiles` for `borgo routes`, which prints a SLOTS column (`(@activity): pages/dashboard/(@activity)/default.tsx`).
- **The data endpoint.** `?__borgo=props` answers the slots' data with the page's, since it is in the props. A client navigation therefore replaces every slot with the target route's; a slot whose file is the same for both routes keeps its component mounted (same element type at the same place), with new props.
- **Kept copies (ISR).** A slot is part of the page's document and of its props: one copy, the page's key, the page's `revalidate` and `tags`. A page under a layout with slots is kept only if it says `revalidate`, as now; a slot cannot ask to be kept on its own, and a slot's loader makes the page "framed" for `borgo export`'s rule (`prerender = true` on the page, or it is left out), as a layout's loader does.
- **Guards.** The guards of the route cover its slots: a slot has no guard, because there is no request for a slot. A slot that only some visitors may see reads `guarded` in its loader and returns what they may see.
- **Route groups.** Left out when a slot page is matched to a page (rule 1), on both sides. A group may hold a layout with slots; a slot may hold groups.
- **`hydrate = false` pages.** A slot is rendered on the server with the page and ships no JavaScript of its own, like the page. `Loading` and `ErrorBoundary` still apply on the server; an `<Island>` inside a slot hydrates as anywhere.
- **`hydrate = "visible"`.** The slots hydrate with the page.
- **`_404.tsx` and `_500.tsx`.** Under the root layout: its slots show their `default.tsx` for the 404 page (rule 2; rule 3 makes a root slot without one a build error as soon as there is a `_404.tsx`). `_500.tsx` rendered bare has no layout, so no slots.
- **i18n.** A slot page is in the language of the route; `t` and `lang` in its loader are the page's.
- **The server bundle boundary.** `loader` of a slot page is eliminated from the browser's bundle with the other server exports: the same transpiler pass, which already covers every file of `pages/`.

## Interception: `(.)segment`, `(..)segment`

### The meaning

> On a client navigation from a page under this layout, render the target route **in a slot of the current layout**, leaving the page as it is; the address becomes the target's. On a full load of that address, render the target page.

That is the modal with an address. An interception is always *into a slot*: there is no other place to put a second page while the first stays. So an intercepting folder lives inside a slot:

```
pages/photos/
  _layout.tsx                 function Layout({ children, modal })
  index.tsx                   /photos           the grid
  [id].tsx                    /photos/:id       the photo's own page
  (@modal)/
    default.tsx               export default () => null
    (.)[id].tsx               /photos/:id, when reached by a navigation from under this layout
```

- `(.)x` intercepts the route `x` at the layout's own level (`pages/photos/` + `[id]` → `/photos/:id`).
- `(..)x` intercepts one level up, counted in **address segments of the layout's folder** (route groups and slots are not levels), as many `(..)` as needed: `(..)(..)x`.
- `(...)x` (from the root) is **not** supported in the first version: `(..)` repeated says the same thing, and "from the root" reads ambiguously with `pages/[lang]/`.
- The target must be a route of the app: an interceptor that names no page is a build error naming the address it resolved to.
- The interceptor is a slot page with one difference: it is given the **target route's props** — it stands in for that page — so its own `loader` is optional. Without one, the target page's loader runs and its props are the interceptor's props; with one, the interceptor's loader runs *instead of* the page's (a modal usually needs less than the page). The target route's guards run either way: an intercepted navigation is a request for the target's address.

### The mechanics

- **Build.** Each interceptor becomes an entry of the route tables beside the routes: `{ from: <layout folder's pattern prefix>, slot: [layoutIndex, "modal"], target: "/photos/:id", module }`. Nothing is added to the patterns the Go front is handed: an intercepted address *is* the target's address. (The front learns one query parameter, below, and nothing else.)
- **Client navigation.** Before a navigation to address `A`, the runtime asks: does the route being shown have, in its layout chain, a slot with an interceptor whose target matches `A`? If not, it navigates as today. If so, it requests `A?__borgo=props&__borgo_from=<current path>`; the render service resolves the interception again from `from` and `A` (it trusts neither side's claim: `from` is matched against the route table, and must be a route whose chain has that interceptor), runs the target's guards, and answers `{ intercept: { layout, slot }, props }`. The runtime keeps the current page and its other slots as they are, renders the interceptor in the slot, and pushes `A` with a history state that says "intercepted from `<from>`".
- **Back and forward.** Back from the intercepted entry pops to the page it was opened over: the slot returns to what the current route says it is (its `default.tsx`). Forward to it again restores the interception, from the history state, over the page it names — if that page is the one being shown; otherwise it is a navigation to `A`, the full page.
- **Reload, a shared link, a new tab.** A document request for `A` has no `__borgo_from`: the target page is rendered. This is the definition, not a fallback.
- **Navigating on from an intercepted state.** A link clicked inside the modal is a navigation from the *underlying* route (the one the layout is showing as `children`): another interceptable address replaces the modal's content (history gains an entry), anything else is a full client navigation and the slot goes back to its default.
- **Actions.** A form posted from the interceptor posts to `A`, the target's address, and runs the target page's `action`: the interceptor is a second view of that page, not a second owner of its mutations. An enhanced post's answer re-renders the interceptor in place; a native post answers with the document, which is the full page.
- **The data endpoint and prefetch.** A prefetch on hover carries `__borgo_from` when the link would be intercepted, so what is prefetched is what will be shown. The answer is `private, no-store` as every props answer is.
- **Kept copies, and the one thing the Go front learns.** An intercepted answer is never kept: it depends on where the visitor was. The front does keep the props of a page that exports `revalidate`, under the page's key with `__borgo=props` (`propsQuery` in `isr.go`), and for a page with `cacheQuery` it drops every parameter the page did not name — so a props request carrying `__borgo_from` would today be answered with the kept props of the *page*, with no interception in them, or worse, an intercepted answer would be kept as the page's. The front therefore has to know the name: a request whose query has `__borgo_from` is never served from, and never stored in, the page cache, and is passed to the render service whole. That is one constant and one branch in `isr.go`, with its test, and it is the only place Go changes. The target page's own copies are untouched.
- **Guards.** The target route's guards run on the intercepted props request, with the target's params. The current page's guards do not run again: nothing of the current page is requested.
- **Route groups.** Not levels for `(..)`; otherwise invisible.
- **`hydrate = false`.** A page that ships no JavaScript has no client navigation: its links are full loads, and a full load is the target page. Interceptors under a layout whose every page is `hydrate = false` are dead, and the build says so (a warning, as for a dead route). A target that is `hydrate = false` cannot be intercepted, since its component is not in the browser's bundle: build error on the interceptor, naming both files — the modal's content is then the interceptor's own component with its own loader, and the fix in the message is to give the interceptor a loader and a component of its own, which lifts the restriction (it then never needs the target's module).
- **i18n.** With `pages/[lang]/`, an interceptor under the language's layout targets the page of the same language; `(..)` counts address segments, so the language is one.
- **`borgo export`.** A static host can answer `A?__borgo=props` only with the file the export wrote for the page, which has no interception. Under `borgo export`, interceptors are left out of the client table: every navigation to `A` is the full page. Said once in the export's summary.

## What was built differently

- **The interceptor is a file, not a folder entry of a table of its own.** `(.)x.tsx` or `(.)x/index.tsx` inside the slot; each route carries `intercepts: [{ layout, slot, target, module }]`, where `target` is the page's *file*, not a pattern - which is what makes `pages/[lang]/` need nothing more than "same language".
- **`from` is the address, and it is matched by file.** The render service matches `__borgo_from` in its table and asks whether that route has an interceptor for the route the address matched.
- **The guards of the interceptor's own layouts run too.** The note said only the target's. The interceptor's loader is code under the layouts of the page being left; a request that names a page it was never on must not reach that loader without their guards. They run each once, outermost first, the shared ones where they are.
- **A layout's loader is a gate on an intercepted request.** The first build dropped every layout's loader, the target's and the origin's: no layout is drawn, so none was asked. But a layout's loader that returns a `Response` answers for every page under it, and that was skipped: a page behind such a layout gave its props to whoever named an origin. They are run, each after its layout's guard, in sequence, and their data is dropped; the target page's own loader is a gate the same way when the interceptor has a loader. The origin's guards and gates are told the params of the address being left.
- **The origin has to be open to the request.** `middleware.ts` is asked about the address being left and must let it through unchanged; an address `api/middleware.go` covers is not intercepted from. Otherwise the answer is the ordinary one.
- **A failed slot marks the render.** The document is still a `200`, but it is said in `X-Borgo-Render-Errored` on a shared render, so the front does not keep it, and `borgo export` asks for the same word and fails the page. A suspense boundary that threw fails no export: that is how a component is drawn in the browser only.
- **A `hydrate = false` target is refused at build, whatever the interceptor exports.** The note tied this to the target's component not being in the bundle, which was wrong - the interceptor never needs it. The real reason is simpler: a page that ships no JavaScript is not in the browser's table, so no client navigation reaches it and nothing would ever open.
- **A slot's loader is awaited, always.** The note has a slot streaming in by returning a promise among its props. Props are JSON on their way to the browser, for a page and for a slot alike, so a promise does not cross; what streams is a slot page that suspends while rendering, behind its `Loading`.
- **A form in the interceptor**: as the note says, and by reading the interceptor's props again after the action - its loader may not be the page's.
- **Not built:** the warning for interceptors under a layout whose every page is `hydrate = false` (they are dead, silently); the line in `borgo export`'s summary (interception is simply off there, as every client navigation is); the title and head of the intercepted page (they stay the page's under it); view transitions for it.

## What is deliberately not supported

- **A slot with its own address space** — Next's "conditional routes" and tabs inside a slot that navigate on their own. A slot's content is a function of the route; a region that navigates by itself is an island with state, or its own pages.
- **`default.tsx` as a run-time fallback** that applies on reload and not on navigation. One rule, at build.
- **A slot answering for the page**: redirects, statuses, `head`, `revalidate`, guards.
- **Slots inside slots**, and layouts inside slots.
- **`(...)` from the root.**
- **Interception without a slot** (replacing `children` while keeping the previous page somewhere). There is nowhere to keep it.
- **Interception across a full load**: the modal does not survive a reload, by definition.
- **Intercepting `/api` or another origin.** An interceptor targets a page of this app.

## What it costs, said before it is built

- Every page under a layout with slots imports the slots' modules eagerly, as it imports the layout. A slot that is heavy and rare belongs behind an `<Island client="visible">` or a lazy import of its own.
- Two more reserved names in `pages/`: a folder named `(@name)`, and a folder or file starting with `(.)` or `(..)`. Both are **route-derivation changes**: in 1.x `pages/(@x)/index.tsx` is the page of `/(@x)` and `pages/(.)x.tsx` the page of `/(.)x`, and neither is a plausible address. A folder that only starts with `@` is not reserved: `pages/@luigi/index.tsx` is the page of `/@luigi` (profiles), as it always was.
- The props endpoint gains a parameter, and the runtime's navigation gains a branch before the fetch. Both are on the path of every client navigation; the branch is a lookup in the current route's chain, nothing when the chain has no interceptor.

## Order of work

1. Slots, without interception: the build (tables, the three refusals, `borgo routes`), `borgo:slots` in `loadRoute`, the two `compose` functions, `LayoutProps`, the export and ISR rules, docs. Tests: the build's tables and refusals; `loadRoute` (started after guards, a slot that throws, a slot that returns a Response); server render with a slot that streams and one that fails; a Playwright fixture of its own (not `examples/tasks`, whose sitemap and exports are asserted file by file) with navigation between two routes that share a slot file and two that do not, back/forward, a nested layout with its own slots, a `hydrate = false` page.
2. Interception on top: the interceptor entries, `__borgo_from`, the runtime's branch and history state. Tests: resolution of `(.)` and `(..)` with groups, slots and `[lang]`; the props endpoint refusing a `from` that has no such interceptor; guards of the target on the intercepted request; Playwright: open over the grid, back, forward, reload on the intercepted address, a link inside the modal, an enhanced form inside the modal, a shared link in a new tab.

## Open questions for the owner

1. ~~Reserve the names in 2.0 even if the feature lands after it.~~ Settled by building both in 2.0: `(@name)/` is a break, written in [upgrading](../upgrading.md); `(.)x` has a meaning only inside a slot, which did not exist before, and breaks nothing.
2. ~~**`@` for profile addresses.** Next has the same collision and lives with it. The alternative spelling that collides with nothing plausible is `_@name/` or `(@name)/`; the cost is that nobody arrives knowing it.~~ Settled before release: the folder is `(@name)/`. A bare `(@name)` is how an address of a handle is written (`/@luigi`), and parentheses already say "no part of the address" for route groups, so `(@name)` reads as that, and a slot. A group's name may not start with `@`; `(@)` and a name that is no prop are refused by the build as slots (BORGO_E4005), not routed as something else.
3. **A slot's loader that throws: the slot's error state, or the route's `_500`?** The note says the slot's, because independent failure is the point of the feature; it means an app can show a page with a broken corner and a 200. The error is reported either way.
4. **Eager slot modules.** The note imports them with the layout. Loading them lazily with the page's chunk is possible and makes the first navigation into a layout wait on more than one chunk.
5. **The interceptor without a loader borrowing the target page's props** ties the modal to the page's loader shape. The stricter alternative — an interceptor always has its own loader — is simpler to explain and lifts the `hydrate = false` restriction; it costs a second loader for the common photo-modal case.
