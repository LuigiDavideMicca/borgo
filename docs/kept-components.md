# Kept components and live parts

What this covers: a component whose output is kept and used again (`keep`), and a page kept for everybody with parts drawn for each visitor (`live`). New in 2.0, for [server pages](client-navigation.md#server-pages-borgo_engine2): pages with `hydrate = false`, in an app started with `BORGO_ENGINE=2`.

Two questions decide which one you want:

- *Is this piece slow, and the same for many people?* Use `keep`.
- *Is the whole page the same for everybody, but for a menu or a cart?* Keep the page with `revalidate`, and make that piece `live`.

`borgo dev` keeps nothing: you always see what you just wrote. The reads that would stop a copy are reported there all the same.

## `keep`: a component that is used again

```tsx no-check
// components/top-tasks.tsx
import { keep } from "borgo-framework/keep";

export const TopTasks = keep(
  "top-tasks",
  { revalidate: 60, tags: ["tasks"] },
  async ({ limit }: { limit: number }, { api }) => {
    const tasks = await api("GET /api/tasks/top", { query: { limit } });
    return <ol>{tasks.map((task) => <li key={task.id}>{task.title}</li>)}</ol>;
  },
);
```

Use it as any component: `<TopTasks limit={10} />`. It is drawn once for each `limit`, and used again for a minute, or until a Go handler calls `borgo.RevalidateTag("tasks")`.

What it is worth is **the data behind it**, not the drawing. A component that fetches nothing is as quick to draw as to look up: leave it alone.

### What it may read

It is drawn as nobody, and may read its props and what it declares:

| It reads | Say |
| --- | --- |
| its props | nothing: they are always part of the key |
| the tenant, the site | nothing: they are always part of the key too |
| the session, a cookie, `locals` | `per: ["visitor"]`: one copy for each visitor |
| the language, or the theme | `per: ["language"]`, `per: ["theme"]` |
| a permission | `can: ["tasks.create"]`: asked at every request, before a copy is used |

A component that reads something it did not declare is **never kept**. The visitor still gets the page, drawn for them, and one line of the log names the component, what it read and the fix ([`BORGO_E4210`](errors.md#borgo_e4210)). This holds through a helper, a package and a call to your own api.

Props are text, numbers, booleans, `null`, lists and plain objects, 2 KiB at most. Pass what many visitors share: a visitor's own name as a prop is safe, and makes one copy for each of them.

### Islands and client components inside it

A kept component may hold an [`<Island>`](client-navigation.md#islands), an [island of another framework](adapter-islands.md) and a [`"use client"` component](client-navigation.md#use-client-in-a-server-page). Its HTML is kept in pieces, and each island is drawn anew between them, in every page the copy lands in: ids are the page's own, and the browser hydrates it as usual.

**The props of such an island are what the first draw saw.** They are part of the copy, so everybody who is given the copy is given them, and the rule above holds for them as for any text: an island that needs the visitor's name needs `per: ["visitor"]`, or to stand beside the kept component.

It is drawn in its place each time, with a line in the log, when it holds an `<OnlyIfDrawn>`, an island of another framework inside one of React's, a client component with server children or one inside a `<Suspense>`, or when it stands in a client component, a `<select>` or the head.

## `live`: a part of a kept page that is each visitor's

```tsx no-check
// components/user-menu.tsx
import { live } from "borgo-framework/keep";

export const UserMenu = live(
  "user-menu",
  { fallback: <a href="/login">Sign in</a> },
  (_: object, { session }) => (session ? <a href="/me">{session.name}</a> : <a href="/login">Sign in</a>),
);
```

```tsx no-check
// pages/index.tsx
import { TopTasks } from "../components/top-tasks";
import { UserMenu } from "../components/user-menu";

export const hydrate = false;
export const revalidate = 300;
export default () => <main><UserMenu /><TopTasks limit={10} /></main>;
```

The front keeps the page without the menu. For each visit it sends the page at once, up to the first live part, and asks the render service for the live parts alone, as that visitor. The loader and the rest of the page do not run.

- **A part that is ready within a tenth of a second** is written in its place. There is no script, and a browser without JavaScript sees it.
- **A slower one** leaves its `fallback`, and takes its place when it is ready, by a small script. That needs JavaScript, as a late `<Suspense>` does.
- **One that fails**, or takes longer than `BORGO_RENDER_TIMEOUT`, leaves its fallback. The page is whole, its status is 200, and the log says which part failed.

A `<Suspense>` works on both sides: in the kept part it is waited for when the copy is made, and in a live part it is waited for with the part.

A live component is given its props and `{ session, locals, country, lang, t, theme, site, api, once, can, canEach, denied }`, all of its visitor. Its props come from the kept page, so they are the same for everybody.

The answer is always `Cache-Control: private, no-store`: a CDN or a [mirror](mirror.md) never keeps it.

**On a page that is not kept, a live component is a component like any other.** You can write the page first and add `revalidate` later.

### What a live part cannot do

The page's status and headers have left when it is drawn. So it cannot **redirect** or **set a cookie**, whether it is quick or slow ([`BORGO_E4214`](errors.md#borgo_e4214)). Do that in the page's `guard`, which runs before the first byte. A form with `<CsrfField />` works.

It may hold islands, of React and of other frameworks. It may not hold a `"use client"` component or an `<OnlyIfDrawn>`, nor read a React context that a component of the page provides: it is drawn without the page around it. The first visitor who meets such a part sees its fallback, for that one visit. For the next minute the page is drawn whole for each request and is not kept, and the log says why ([`BORGO_E4215`](errors.md#borgo_e4215)). Then it is kept again, since it may have been one visitor's branch that needed it.

HTML you write yourself, with `dangerouslySetInnerHTML`, is put in the page as it is, by a part in its place as by any page. In a late part it cannot reach the rest of the page, but a `<script>` in HTML that is not closed properly does not run. Under a policy with `require-trusted-types-for 'script'` such a late part, sent as text because it could not be sent as markup, stays its fallback.

### The rest of the page is everybody's

On a page with a live part, everything outside it follows the rule of `keep`. If the loader or a component of the kept part reads the session, a cookie, the visitor's country, or calls a route of your api that does, the page is not kept, and the log says what it read. Read it in a live component. A loader that copies its whole context, as `({ params, ...rest })`, has read all of it.

**The props of an island there are everybody's too**: they are in the copy as they were when it was drawn. An island that needs something of the visitor stands in a live component.

A page kept **without** a live part is not held to that rule, and is what it was: drawn as nobody, and the same for all. If its loader reads the session, the log says so once ([`BORGO_E4216`](errors.md#borgo_e4216)), since who is signed in is shown the page of who is not.

## A kept page behind a guard

A page with a [`guard`](middleware-and-authorization.md), or one that `middleware.ts` covers, can be kept **if it has a live part**. The guard runs for each visitor, and **nothing of the page is sent before it has answered**: not a byte, not its status.

- Who it lets in gets the page, with the cookies the guard set and the headers `middleware.ts` added.
- Who it does not gets its answer: the redirect, the 403, the 404.
- If the render service is down or too busy to answer, the visitor gets an error, never the page.

The copy is drawn without running the guard, as nobody. So it holds what *everyone the guard lets in* may see: what differs among them goes in a live component. A loader that reads what the guard handed down (`guarded`) stops the page from being kept, and so does having no live part on it. Then `revalidate` does nothing: take it out, or give the page a live part.

**A guard that decides by the query reads names the page declares.** If the page has [`cacheQuery`](pages-and-routing.md#the-query-of-a-cached-page), the copy was made with those names alone; a guard that lets a visitor in for a parameter that is not among them has let them see a page that never saw it.

The copy is used only for a query that can be read in one way. With a name twice, a name or a space written in another form (`%69d`, `+`), a `;` or a broken escape, the page is drawn whole for that visitor and is not kept.

Copies of pages are also written to [`BORGO_CACHE_DIR`](deploy.md), and those of pages behind a guard with them. The folder is its owner's alone (`0700`). Who can read it can read what your members read, so keep it out of backups that others open.

### When a page gets a guard

A copy made before the page had a guard is not served once the front knows of the guard, nor is one from the disk. `borgo start` and `borgo reload` begin with the new pages at once. If you restart the render service alone, as [two containers](deploy.md#two-containers-the-split) allow, the front asks it every two seconds which start it is of, so for **about two seconds** the old copy may still be answered. Replace the front too if that is too long.

What a CDN or a [mirror](mirror.md) kept is another matter. The page was public, and they were told how long to keep it. When the front sees the guard arrive, it purges the page there, if [purges are set up](cdn.md). `borgo reload` does the same: a copy the old build is still drawing is not given out as public, and the page is purged once more when the old build has answered everybody. Two builds that answer in turn behind one address, as in a rolling deploy, cause at most one purge of a path in ten seconds, and one after the last change.

A page with a parameter is purged by what is before it: a guard added to `/doc/:id` drops all of `/doc/*` there, and one added to `/:slug` drops the whole site, once for that deploy.

A front that was itself started again cannot know what an earlier one gave out: call `borgo.Revalidate("/path")` after that deploy, or the old page may be answered from there until its `s-maxage` and `stale-while-revalidate` are over.

The copy is drawn with nobody signed in, so **the loader of such a page must work with no session**. If it fails then, the page is drawn for each request.

## Going between pages by data

With [`BORGO_NAVIGATION=1`](client-navigation.md#going-between-server-pages-without-a-document-borgo_navigation1), a link to a kept page is answered as its document is: from the copy, with the live parts drawn for who asks. The page is on screen without waiting for its loader, the parts that are ready within a tenth of a second come with it, and a slower one takes the place of its fallback when it is there. The copy of the answer is a second one, beside the document's: made by the first link to the page, and dropped by the same purge.

- **A guard is asked first here too**, and nothing of the page is sent before it has answered. A redirect is followed.
- **Where the same live part was on the page before**, in a layout for instance, what it showed stays until the new one is there.
- **A part that cannot be drawn without its page** (above) makes the browser load the document.
- **What `keep` stores is HTML, and an answer holds none.** On a page that is kept, the component is drawn once more, for the copy. On a page that is not, it is drawn for each navigation, and its calls to your api are made each time: `revalidate` on the page saves them.

## Limits

| | |
| --- | --- |
| Memory of kept components | 32 MiB in each render process, `BORGO_KEEP_BYTES` |
| Memory of kept pages, with their live parts | `BORGO_CACHE_BYTES`, as any [cached page](pages-and-routing.md#cached-pages) |
| One kept component | 1 MiB |
| Kept components drawn for their copy at once, in each render process | as many as `BORGO_MAX_RENDERS`, 64; one client's share of them is a quarter and eight more, 24. One more waits its turn for up to a second, in a line of four for each place (256, and 72 of one client); past the line or the second it is drawn in its place, as if it were not kept, for that visitor, and counted with the rest of their page. An old copy whose turn does not come goes on being given. Those of a page kept for everybody are not counted here: its render is, by the front |
| How long a kept component may take to be drawn | 30 s; whoever waits is told that it failed, and its place is free |
| How long a page waits for its parts in place | 100 ms in all; behind a guard, from its answer |
| Renders that live parts may hold at once | three in four of `BORGO_MAX_RENDERS`, and one at least; one client holds no more of them than its share of all renders. With none free the page is shown with its fallbacks. A guard is asked in a place like any page's, not in one of these |

`borgo reload` starts with nothing kept. A page the old build kept is finished by the old build.

**Nothing is drawn at the build.** The first visitor of a page after a deploy waits for its loader, once, and everybody who comes meanwhile waits for that same draw. A build does not know the address the site will be asked at, which is part of a page's copy, and what it would read is the data of the machine that builds. The copies of a build are written to [`BORGO_CACHE_DIR`](deploy.md) and are there again when the same build is started again.

`borgo export` draws a `keep` in its place, and writes no page with a `live` on it: a file has nobody to ask. A page with `revalidate` is left out, and the export says so. One without it that draws a live part makes the export fail, with the names of the page and of the component, inside a `<Suspense>` too: nothing is published.

With `BORGO_METRICS=1`, `/metrics` counts the visits answered with a kept page and live parts (`borgo_live_pages_total`), and the parts by how each came (`borgo_live_parts_total`, `result` is `in_place`, `late` or `failed`). Many `late` ones are a slow api, or a machine with too much to do; a `failed` one is in the log.
