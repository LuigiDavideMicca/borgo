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

It is drawn in its place each time, with a line in the log, when it holds an `<OnlyIfDrawn>`, a client component with server children or one inside a `<Suspense>`, or when it stands in a client component, a `<select>` or the head.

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

It may hold islands, of React and of other frameworks. It may not hold a `"use client"` component or an `<OnlyIfDrawn>`, nor read a React context that a component of the page provides: it is drawn without the page around it. The first visitor who meets such a part sees its fallback. From then on the page is drawn whole for each request and is not kept, and the log says why ([`BORGO_E4215`](errors.md#borgo_e4215)).

### The rest of the page is everybody's

On a page with a live part, everything outside it follows the rule of `keep`. If the loader or a component of the kept part reads the session, a cookie, the visitor's country, or calls a route of your api that does, the page is not kept, and the log says what it read. Read it in a live component.

## A kept page behind a guard

A page with a [`guard`](middleware-and-authorization.md), or one that `middleware.ts` covers, can be kept **if it has a live part**. The guard runs for each visitor, and **nothing of the page is sent before it has answered**: not a byte, not its status.

- Who it lets in gets the page, with the cookies the guard set and the headers `middleware.ts` added.
- Who it does not gets its answer: the redirect, the 403, the 404.
- If the render service is down or too busy to answer, the visitor gets an error, never the page.

The copy is drawn without running the guard, as nobody. So it holds what *everyone the guard lets in* may see: what differs among them goes in a live component. A loader that reads what the guard handed down (`guarded`) stops the page from being kept, and so does having no live part on it.

Because of that, **the loader of such a page must work with no session**. If it fails when nobody is signed in, the page is drawn for each request.

## Going between pages by data

With [`BORGO_NAVIGATION=1`](client-navigation.md#going-between-server-pages-without-a-document-borgo_navigation1), the answer to a navigation towards a page with a live part is drawn whole, for who asks, and is not kept. Only the document is. A guard runs in front of it as always.

## Limits

| | |
| --- | --- |
| Memory of kept components | 32 MiB in each render process, `BORGO_KEEP_BYTES` |
| Memory of kept pages, with their live parts | `BORGO_CACHE_BYTES`, as any [cached page](pages-and-routing.md#cached-pages) |
| One kept component | 1 MiB |
| How long a page waits for its parts in place | 100 ms in all; behind a guard, from its answer |

`borgo reload` starts with nothing kept. A page the old build kept is finished by the old build.

`borgo export` draws a `keep` in its place, and refuses a page with a `live`: a file has nobody to ask.

With `BORGO_METRICS=1`, `/metrics` counts the visits answered with a kept page and live parts (`borgo_live_pages_total`), and the parts by how each came (`borgo_live_parts_total`, `result` is `in_place`, `late` or `failed`). Many `late` ones are a slow api, or a machine with too much to do; a `failed` one is in the log.
