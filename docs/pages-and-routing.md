# Pages and routing

The page model everything else hangs off: how files become routes, how an old address reaches a new one, what a page is made of and how it gets its data, how layouts nest, what `<head>` you control, how forms mutate, and what happens when something goes wrong.

## Files are routes

React components in `pages/`, routed by file name. There is no route configuration file to keep in sync:

| File | Route |
| --- | --- |
| `pages/index.tsx` | `/` |
| `pages/about.tsx` | `/about` |
| `pages/tasks/index.tsx` | `/tasks` |
| `pages/tasks/[id].tsx` | `/tasks/:id` |
| `pages/orgs/[org]/members/[id].tsx` | `/orgs/:org/members/:id` |
| `pages/docs/[...slug].tsx` | `/docs/a`, `/docs/a/b`, ... |
| `pages/docs/[[...slug]].tsx` | `/docs`, `/docs/a`, `/docs/a/b`, ... |

A `[param]` segment matches exactly one path segment; `[...param]` and `[[...param]]` match the rest of the path, as described in [catch-all routes](#catch-all-routes). Trailing slashes are ignored when matching, so `/tasks/` and `/tasks` are the same route. **A leading underscore means "not a route."** Every file in `pages/` whose basename starts with `_` is excluded from the route table; three of them are then given a job instead — `_layout.tsx` wraps its directory, `_404.tsx` and `_500.tsx` become the error pages. Any other `_`-prefixed file is simply never served: `pages/_helpers.tsx` builds and ships nothing, silently. The rule is on the *basename*, not the directory, so an underscore on a folder hides nothing: `pages/_components/Button.tsx` has a plain basename and becomes a live route at `/_components/Button`. Put shared components in `components/`, outside `pages/` entirely.

### Route groups

*New in 2.0.* A folder whose whole name is in parentheses holds pages without being a segment of their addresses. It is how two sets of pages at the same level get two different frames:

```
pages/
  _layout.tsx                  every page
  (marketing)/
    _layout.tsx                the site's header and footer
    index.tsx                  /
    pricing.tsx                /pricing
  (app)/
    _layout.tsx                the app's sidebar
    tasks/[id].tsx             /tasks/:id
```

| File | Route |
| --- | --- |
| `pages/(marketing)/index.tsx` | `/` |
| `pages/(marketing)/pricing.tsx` | `/pricing` |
| `pages/(app)/tasks/[id].tsx` | `/tasks/:id` |
| `pages/docs/(guide)/[...slug].tsx` | `/docs/a`, `/docs/a/b`, ... |

A group changes where a file is and which `_layout.tsx` files wrap it, and nothing else: the address, the [typed route](#links-to-pages) `href()` takes (`"/tasks/[id]"`), the key a [cached page](#cached-pages) is kept under, the sitemap's entry, the file `borgo export` writes and the order pages are tried in are all those of the address without the folder. `borgo routes` shows the folder in the FILE and LAYOUTS columns and not in the ADDRESS. Groups nest (`pages/(app)/(wide)/board.tsx` is `/board`, under three layouts), sit at any depth, and go on either side of `pages/[lang]/` in an app with `i18n.ts`: `pages/(site)/[lang]/about.tsx` and `pages/[lang]/(site)/about.tsx` are both the `about` page of every language. A client navigation from a page of one group to a page of another keeps the layouts the two share — `pages/_layout.tsx` above — mounted, and swaps the rest.

The name inside the parentheses is for you; nothing reads it. Only a folder is a group: `pages/(x).tsx` is a page at `/(x)`, and a name with parentheses in part of it (`a(b)/`) is a segment like any other. `_404.tsx` and `_500.tsx` stay the app's two error pages at the root of `pages/`, inside no group.

**Two files, one address.** Since a group adds nothing to the address, two groups can each hold the file of one page. That stops the build, naming both:

```
pages/(app)/about.tsx and pages/(marketing)/about.tsx are both the page of /about: a folder in parentheses is a route group and is no part of the address (2.0), so the two files claim one address - move or delete one of the two
```

### Catch-all routes

`[...slug]` as the last segment of a file's name takes one segment or more; `[[...slug]]` takes any number, none included. The page receives them as a list, each segment decoded on its own:

```tsx
import type { LoaderContext } from "borgo-framework";

export const hydrate = false;

// pages/docs/[...slug].tsx: /docs/guide/install gives ["guide", "install"]
export async function loader({ params }: LoaderContext<"/docs/[...slug]">) {
  return { path: params.slug.join("/") };
}

export default function Doc({ path }: { path: string }) {
  return <h1>{path}</h1>;
}
```

`LoaderContext<"/docs/[...slug]">` types `params` from the route as its file names it: a string for `[name]`, a `string[]` for `[...name]` and `[[...name]]`. A bare `LoaderContext` keeps every value a string, as before; `ActionContext` takes the route the same way, and `RouteParams<"/docs/[...slug]">` is the params alone.

**Which page answers.** Every route without a catch-all is tried first, in the order it always was: fewer `[param]` segments first, so `/tasks/new` before `/tasks/[id]`. The catch-alls come after, compared segment by segment from the left: a static segment before a `[param]`, a `[param]` before `[...rest]`, `[...rest]` before `[[...rest]]`, and at equal ranks the longer route first. With these files:

| File | Answers |
| --- | --- |
| `pages/docs/index.tsx` | `/docs` |
| `pages/docs/intro.tsx` | `/docs/intro` |
| `pages/docs/[slug].tsx` | `/docs/anything` |
| `pages/docs/[...slug].tsx` | `/docs/a/b`, `/docs/a/b/c` |
| `pages/[[...all]].tsx` | `/`, `/about`, `/x/y`: everything else |

A catch-all is tried after every route without one, a less specific one included: `pages/[lang]/about.tsx` answers `/docs/about` before `pages/docs/[...slug].tsx` is asked. Ranking the two kinds together segment by segment would have moved routes an app already has from one page to another, so they are two blocks, in this order.

**What a catch-all never receives.** An element is a segment and nothing else: an empty one (`/docs/a//b`), a dot segment (`.`, `..`, or their encodings), and one that decodes to a slash, a backslash or a NUL make the address match no route at all, on the go front and in the render service alike. `params.slug.join("/")` cannot climb out of where you put it.

**The rest of borgo reads them as routes like the others.** A [cached page](#cached-pages) keeps one copy per address, and `borgo.Revalidate("/docs/*")` drops them all. [`borgo export`](deploy.md#static-export) asks `prerenderPaths` for lists: `{ slug: ["guide", "install"] }`, and `{ slug: [] }` for the bare address of a `[[...slug]]`. A `middleware.ts` entry `/docs/:rest*` covers every address under `/docs`, the bare one included. The access log names the address by its file, `/docs/[...slug]`. Client navigation and prefetch match exactly as the server does.

**A site in several languages** keeps its pages under `pages/[lang]/` and names the languages in `i18n.ts`: each page is then routed once per language, at an address that can be translated - `/en/about`, `/it/chi-siamo` - and knows the language it is in. [A site in several languages](i18n.md) has all of it.

A catch-all at the top of the tree - `pages/[[...all]].tsx`, or `pages/[lang]/[...rest].tsx` - answers addresses that would otherwise be a 404 - but not a file of `public/`, which is served before any catch-all, so `public/.well-known/apple-app-site-association` is still the file. Return [`notFound()`](#a-loader-can-answer-instead-of-returning-props) for one it does not know: the visitor then gets `_404.tsx`, and `borgo export`, which renders `404.html` at an address no page should know, depends on it. A catch-all anywhere but the last segment fails the build; two files routing the same address are a warning, as they were.

### Links to pages

`href` puts the address of a page together from its route, as its file names it, and its params, and `tsc` checks both: a route no page has, a param missing or misspelt, a list where a catch-all takes one, are compile errors.

```tsx
import { href } from "borgo-framework";

export const hydrate = false;

export default function Post({ slug, tags }: { slug: string; tags: string[] }) {
  return (
    <nav>
      <a href={href("/blog/[slug]", { slug })}>Permalink</a>
      <a href={href("/docs/[...slug]", { slug: ["guide", "install"] })}>Install</a>
      <a href={href("/search", null, { query: { tag: tags }, hash: "results" })}>Related</a>
    </nav>
  );
}
```

A `[name]` takes a string or a number, written as one percent-encoded segment; `[...name]` a list of one or more, one segment each; `[[...name]]` a list that may be empty or left out. The third argument adds the query, written by `URLSearchParams` with a list repeated and `null` and `undefined` left out, and the fragment. A value that can be no segment - empty, `.`, `..`, or holding a slash, which the front would refuse with a `400` - throws, naming the param. What runs is that string and nothing else: the check is the compiler's.

The routes come from `.borgo/page-routes.d.ts`, which `borgo dev`, `borgo build` and `borgo export` write from `pages/`: one key per address the router answers, as the files name it - `"/"`, `"/blog/[slug]"`, `"/docs/[...slug]"`. A page of `pages/[lang]/` is listed once per language at the address [`i18n.ts`](i18n.md) gives it, `"/en/about"` and `"/it/chi-siamo"`, since that is the address a link has to name. Name the file in `tsconfig.json`, which skips the folders whose names start with a dot:

```json no-check
"include": ["**/*", ".borgo/api-types.d.ts", ".borgo/page-routes.d.ts"]
```

The templates do, and keep it out of `.gitignore` beside `api-types.d.ts`, so a clone that was never built checks its links too. Where the file is not in the program, `href` takes any string and any params, as it would in plain JavaScript: an app that has not named it compiles as before. In an app with [`sites.ts`](sites.md) every site routes the same `pages/`, so the keys are the same for all of them, and `href` writes a path, which the browser reads under the site the page is on; an absolute address of a site is its origin before it, `site.origin + href(...)`. In a site whose pages end in a slash - [`trailingSlash: "always"`](#the-trailing-slash) - `href` writes the address without it, and the runtime and the front spell it, as they do for any link.

## Redirects

An address the app used to have - a route renamed, a section moved, a page that went elsewhere - is a line of `redirects.ts` at the app root. The go front answers it from the route table it already holds, behind `api/middleware.go` and before the page cache and the render service: a moved address costs one answer and no render.

```ts
// redirects.ts
import { defineRedirects } from "borgo-framework";

export const redirects = defineRedirects([
  // a route renamed, its param carried over
  { from: "/posts/[slug]", to: "/blog/[slug]", status: 301 },
  // a section moved, every address under it
  { from: "/docs/[...path]", to: "/guide/[...path]", status: 308 },
  // the bare address too: [[...path]] takes none or more
  { from: "/help/[[...path]]", to: "/guide/[[...path]]", status: 308 },
  // somewhere else entirely
  { from: "/status", to: "https://status.example.com", status: 302 },
]);
```

- **`from`** is written as page files name an address: `[name]` takes one segment, `[...name]` one or more and `[[...name]]` any number, as the last segment only. It is matched like a page - a static segment before a `[param]`, a `[param]` before a catch-all, whatever order the list is in - against the decoded path, so `/café` matches `/caf%C3%A9` too.
- **`to`** reuses the params of `from` in the same form, in its path only. Each value is put back as the segment it was, escaped: a param cannot carry a slash, a backslash or another host into the address it builds. A `to` is a path starting with one `/`, or an `http(s)` url whose host is written out - never a param - and may have a query and a fragment of its own.
- **`status`** is `301`, `302`, `307` or `308`, with no default. `308` and `301` are permanent, and a browser remembers them without asking again: use `307` or `302` for a redirect that may change, such as one that depends on what exists today.
- **The query string travels.** `/posts/hello?ref=mail` goes to `/blog/hello?ref=mail`, after the query of `to` when it has one.
- **`keepQuery: false`**, new in 1.4, leaves the request's query behind: `to` is sent as written. For an old address whose query the new one has no use for - Next.js wrote its social cards as `/en/blog/hello/opengraph-image?4f2a9c1b`, and a [card](social-cards.md) is answered with no query at all:

  ```ts
  // redirects.ts
  import { defineRedirects } from "borgo-framework";

  export const redirects = defineRedirects([
    { from: "/[lang]/opengraph-image", to: "/og/[lang].png", status: 301, keepQuery: false, override: true },
    { from: "/[lang]/[section]/[slug]/opengraph-image", to: "/og/[lang]/[section]/[slug].png", status: 301, keepQuery: false, override: true },
  ]);
  ```

  A param fills part of a segment as well as a whole one, `[slug].png`. `override` is there because the site has a catch-all page under `pages/[lang]/`, which is a page at every address under it.

**The list can be computed.** `redirects.ts` runs when the app builds, in a process of its own, from the app root: a list read from content files is read again on every `borgo build`, and on every save of a `.ts` file under `borgo dev`.

```ts
// redirects.ts: a post that moved keeps its old address alive
import { readdirSync } from "node:fs";
import { defineRedirects } from "borgo-framework";

const slugs = readdirSync("content/posts").map((file) => file.replace(/\.md$/, ""));

export const redirects = defineRedirects(slugs.map((slug) => ({ from: `/articles/${slug}`, to: `/blog/${slug}`, status: 301 as const })));
```

**What the build refuses**, naming the entry: a `from` that is also the address of a page, unless the entry says `override: true` - the redirect wins, and it should be a decision; a `from` that is a file of `public/`, which would be served before the table is read; two entries for one address; a loop, `/a` to `/b` to `/a`, or a chain that grows the address forever, `/docs/[...p]` to `/docs/x/[...p]`, found by following a sample address of every entry; a `to` with a dot segment, which the browser resolves into another address; and a `from` under `/api`, `/__borgo`, `/assets`, `/healthz`, `/readyz`, `/metrics` or `/ws`. A page in one language only, sent to the language it exists in, is the case `override` is for - [the recipe](recipe-moving-addresses.md) has it.

**Where it runs.** After [`api/middleware.go`](middleware-and-authorization.md#where-each-decision-runs), which guards every door the front has, and before `middleware.ts`, the page cache and the render service. A client navigation to a redirected address is told where to go as data, as for a loader's `redirect()`, and follows it without reloading the page. The access log writes the `from` it matched as `path` and `route`, and the `to` it sent the visitor to as `redirect`. [`borgo export`](deploy.md#static-export) writes the table as `_redirects` for a static host that reads one.

A redirect that depends on the request - the visitor's language, a cookie, a session - is not a line of the table: it is `redirect()` from [`middleware.ts`](middleware-and-authorization.md) or from a loader.

### Hosts

The names a site is reached at are the other half of its addresses: `www.example.com` sent to `example.com`, an old domain to the new one. `redirects.ts` exports them beside the table, and the go front answers them before anything else reads the request - before `api/middleware.go`, the table, the files and the pages - with the path and the query kept:

```ts
// redirects.ts
import { defineHosts } from "borgo-framework";

export const hosts = defineHosts({
  redirects: [
    { from: "www.example.com", to: "https://example.com", status: 308 },
    { from: "example.dev", to: "https://example.com", status: 301 },
    // every name under a domain, at any depth - not example.dev itself
    { from: "*.example.dev", to: "https://example.com", status: 301 },
  ],
});
```

`https://www.example.com/blog/hello/?ref=mail` goes to `https://example.com/blog/hello?ref=mail` in one answer: the path is spelled [as the site spells it](#the-trailing-slash) in the same redirect, not in a second one. `/api` and the files of `public/` are moved with the rest, the path as it was written, from the first request: the build writes the hosts into `.borgo/site.json`, and the front reads them at boot; `/healthz`, `/readyz` and `/metrics` are answered under any name, since a load balancer asks for them by address.

- **`from`** is a host name, matched against the request's `Host` without case, without its port and without a trailing dot: `www.example.com` covers `WWW.Example.com:443` too. `*.example.com` covers every name under `example.com`, and is the one wildcard: as the first label, under a domain, never `*` or `*.com`. An ip address and `localhost` are refused - they are what a health check and a local run speak.
- **`to`** is an origin, `https://example.com`, with a port if it has one, and nothing after it: the request's path and query are put there. Where a request is sent is always this line's, never the request's - the `Host` only picks the line - so there is no address a client can write to be sent somewhere else.
- **`status`** is `301`, `302`, `307` or `308`, with no default, as in the table. `308` and `307` keep the method and the body of a form posted to the old name. `308` and `301` are kept by browsers, without asking again, for as long as they like: while a move is being rolled out, write `307` - or `302` - and make it permanent once the names answer as they should, since a permanent redirect sent by mistake stays in every browser that saw it.

**`canonical`**, optional, is the one name the site answers under, and sends every other there:

```ts
// redirects.ts
import { defineHosts } from "borgo-framework";

export const hosts = defineHosts({ canonical: { to: "https://example.com", status: 308 } });
```

Without a `to`, `canonical: { status: 308 }`, the name is [`BORGO_ORIGIN`](sitemaps-and-feeds.md#an-origin-known-only-where-the-app-runs), read where the app runs: one build, the live copy under `BORGO_ORIGIN=https://example.com` and a staging copy under its own. Where `BORGO_ORIGIN` is not set the boot is refused, naming both.

A request whose `Host` is not `example.com` - the server's ip address, a name someone pointed at it, a header a client made up - is sent to `https://example.com` with its path and query, unless it is loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`), which `borgo start` on a laptop and a container's healthcheck speak. A `canonical` with a `to` is a property of the build, so a staging copy of the same build under another name would be sent to the live one: leave the `to` out and set `BORGO_ORIGIN` on each copy, or set `BORGO_HOSTS=off` on the copy that moves no name, which answers none of the lines and no canonical name ([a staging copy](recipe-staging-copy.md)).

With [`sites.ts`](sites.md), every site's names are its own: `canonical` sends only a name no site answers under, to the default site's origin without a `to`, and the build refuses a line of `redirects` that would move a site's name.

The build refuses a name listed twice, and a loop: a `to`, or the `canonical`, that another line would send on; the front drops, at boot, a canonical `BORGO_ORIGIN` that a line would send on. Behind a reverse proxy, the `Host` the browser asked for has to reach borgo, which both [generated configs](deploy.md#reverse-proxy) do. `X-Forwarded-Host` is not read, here as anywhere. A proxy that rewrites the `Host` it passes on - nginx's `proxy_set_header Host $proxy_host`, a load balancer that sends its own name - hands borgo a name that is never the canonical one, and every request is sent to the canonical name again, in a loop: keep the browser's `Host` on the way in, or leave `canonical` out.

### The trailing slash

A page has one address, and borgo has always spelled it without a trailing slash: `/about/` is answered with a `308` to `/about`, so a cached copy, the access log and `api/middleware.go` see one spelling. `redirects.ts` can say so, or say the other:

```ts
// redirects.ts
export const trailingSlash = "always";
```

`"never"` is the default and changes nothing. With `"always"`, a page's address ends in a slash: `/about` is answered with a `308` to `/about/`, and `/about/` is the page. The root is `/` either way, and an address whose last segment has a dot - `/robots.txt`, `/feed.xml`, a file of `public/` - is a file's and keeps borgo's spelling, as does an address no page answers, which goes to the `404` without a slash. `/api` is never touched.

Everything past the front still sees `/about`: `api/middleware.go`, `middleware.ts`, the page cache, a loader's `request` and the router. What changes is what the site writes and answers: the [sitemap](sitemaps-and-feeds.md#the-sitemap) and its alternates, the `hreflang` alternates in the head and `useLanguage().alternates` are spelled `/about/`, a redirect of the table to a page gets the slash in the same answer, and a client navigation to a link written `/about` puts `/about/` in the address bar and asks for that. A link written without the slash still works, at the price of a `308` on a full load: write the links the way the site spells them. A redirect a loader or `middleware.ts` returns to a page of the site - `redirect("/about")` - is answered with the slash too, in the same response; one to another origin, to a file, or to an address no page answers is sent as it is written. `borgo export` writes `about/index.html` either way, which a static host serves under both spellings, so the choice there is the host's.

Whether the site spells its pages with a slash is in `.borgo/site.json`, read at boot; which addresses are pages is in the route table the render service hands the front. A request that differs from `/about` by its trailing slash alone, arriving before anything has read the table, has it read first: a browser remembers a `308`, and one answered against the table would loop with the next. With the render service down there is no table to read: `/about/` is then answered with a `307` to `/about`, borgo's own spelling, but one no browser keeps, since the table may say otherwise once it is read.

## Server pages

A page that says `hydrate = false` is a **server page**. Its components run on the server, the browser gets their HTML, and none of their code is sent, but for the pieces you choose. It is what `create-borgo` writes, and what this page shows first; [the page that hydrates whole](#the-page-that-hydrates-whole), the only kind there was in 1.x, is further down and still works.

```tsx
// pages/tasks/[id].tsx
import { useApi, type LoaderContext } from "borgo-framework";

export const hydrate = false;

// what the page needs from its address: [id] in the name of this file
export const loader = ({ params }: LoaderContext) => ({ id: params.id });

async function Task({ id }: { id: string }) {
  const api = useApi();
  const { task } = await api("GET /api/tasks/{id}", { params: { id } });
  return (
    <article>
      <h1>{task.title}</h1>
      <p>{task.body}</p>
    </article>
  );
}

async function Others({ than }: { than: string }) {
  const api = useApi();
  const { tasks } = await api("GET /api/tasks");
  return (
    <ul>
      {(tasks ?? [])
        .filter((task) => String(task.ID) !== than)
        .map((task) => (
          <li key={task.ID}>
            <a href={`/tasks/${task.ID}`}>{task.title}</a>
          </li>
        ))}
    </ul>
  );
}

export default function TaskPage({ id }: { id: string }) {
  return (
    <main>
      <Task id={id} />
      <Others than={id} />
    </main>
  );
}
```

### Data where it is drawn

A component may be `async`, and [`useApi()`](typed-bridge.md#in-a-server-component) gives it the typed client, as the visitor who asked for the page. The route and the shape of the answer come from your Go code, and a list may be `null` in its type, hence the `?? []`: [the nil slice trap](typed-bridge.md#the-nil-slice-trap).

- **Call it on the first line, before any `await`,** and never in a callback. It **only reads**: writing is for an [action](#form-actions).
- **Components that stand beside each other ask at the same time.** `Task` and `Others` above take as long as the slower of the two. A component *inside* another that waits asks after it.
- **What two components both need, they ask for once** through [`cache()`](#asking-once-per-request).
- **An error it does not catch is the page's.** An answer of 404 from the API ends in `_500.tsx`, not in `_404.tsx`: whether the page exists is [the loader's to say](#a-loader-can-answer-instead-of-returning-props).
- **Only on a server page.** On a page that hydrates, and in a `"use client"` component, `useApi()` throws: there [`api`](typed-bridge.md#from-the-browser) is imported.

A component reads whatever else the server can reach in the same way: a file, a module of `lib/`. What it imports stays on the server.

### The pieces that move

A file that begins with `"use client"` is where the browser's part starts:

```tsx
// components/copy-link.tsx
"use client";

import { useState } from "react";

export function CopyLink({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(location.origin + path);
    setCopied(true);
  };
  return <button onClick={copy}>{copied ? "Copied" : "Copy the link"}</button>;
}
```

The page imports it and draws it like any other component: `<CopyLink path={`/tasks/${id}`} />`. The server writes its HTML with the rest, and the browser gets the code of that file, of what it imports, and React.

- **It needs [Intarsio](intarsio.md)**, `"borgo": { "engine": "intarsio" }` in `package.json`, which `create-borgo` writes unless you say no. Without it a `"use client"` component of a server page is markup that answers nothing.
- **Props are what JSON can write**, and elements: no function, no `Date`.
- **It may be given server components as `children`.** It draws them, hides them, moves them. If it has to *read* them, as a search that filters its rows does, write the rows between its tags yourself, in the component that has the data: what a component that calls a hook drew, and `useApi()` is a hook, arrives [as one closed piece](client-navigation.md#server-children-in-detail).
- **React is most of what is sent**, about 66 kB for [the first piece](client-navigation.md#use-client-in-a-server-page), as it is sent. One that is far down the page can [make it wait](client-navigation.md#react-only-when-a-component-is-near).

[`"use client"` in a server page](client-navigation.md#use-client-in-a-server-page) has the rest.

## Loaders

A page may export a `loader`, which runs on the server before anything is drawn. Whatever it returns becomes the component's props. On a server page most data is better asked for [where it is drawn](#data-where-it-is-drawn); a loader is for what has to be known first:

- **what the address says**: a page is given no `params` of its own, so `loader = ({ params }) => ({ id: params.id })` hands them on;
- **whether there is a page at all**: [a redirect, a 404](#a-loader-can-answer-instead-of-returning-props);
- **what [`head`](#the-page-head) needs**: a title is written before the page is.

```tsx
import { ApiError, notFound, type Head, type LoaderContext } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";

export const hydrate = false;

export async function loader({ params, api }: LoaderContext) {
  try {
    const { task } = await api("GET /api/tasks/{id}", { params: { id: params.id } });
    return { task };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return notFound();
    throw error;
  }
}

export const head = ({ task }: { task: Task }): Head => ({ title: task.title });

export default function TaskPage({ task }: { task: Task }) {
  return (
    <main>
      <h1>{task.title}</h1>
      <p>{task.body}</p>
    </main>
  );
}
```

The loader receives `{ request, params, api, apiUrl, session, locals, once }`. `params` is `Record<string, string>` — every value is a string, decoded, exactly as it appeared in the URL. `api` is the [typed client](typed-bridge.md#the-generated-client); `apiUrl` is the raw base URL for anything it does not model: a `fetch` to it needs the key of the internal listener, `{ headers: { "X-Borgo-Internal": process.env.BORGO_INTERNAL_KEY } }`, which since 2.0 is no longer among the headers of `request`. `session` is the session Go verified, or `null`, and `locals` holds what `api/middleware.go` forwarded — both covered in [middleware and authorization](middleware-and-authorization.md). `once` is for what a page's loader and its layouts' loaders both need: see [asking once](#asking-once-per-request).

Loader code is stripped from client bundles at build time, so server-only imports, database handles and secrets used there never reach the browser. Used *there*: a call at the top of the page's file, `const db = connect("...")`, may do something of its own, so it stays in the bundle with what it imports even when only the loader reads it. The build names each one; move it into the loader, or into a module only the loader calls. (A [`defineForm`](#typed-form-input) at the top is known to do nothing else, and is dropped with the parser when only the action reads it.) `export const { loader } = make()` cannot be taken apart, and is refused. What the loader *returns* depends on the page. On a server page it stays on the server: only what is drawn, and what a `"use client"` component is passed, is sent. On [a page that hydrates](#the-page-that-hydrates-whole) all of it is serialized into the page as JSON and readable by the visitor whether the component renders it or not, so return what the page shows, not the whole row.

The loader runs whenever the page is drawn, for a document and for a [client navigation](client-navigation.md) alike. You do not write anything different for the two cases.

### A visitor who hangs up

A tab closed, a link followed before the page came, a script that hangs up on purpose. Nobody is drawn for any more, and `request.signal` is aborted, in loaders, guards, layouts, slots and the data of a client navigation.

**Nothing borgo does for the loader is cancelled by it.** An `api()` call goes on to its end, whoever left: borgo cannot know whom else it is for. An app may keep it for everybody - `let menu; const loader = async ({ api }) => ({ menu: await (menu ??= api("GET /api/menu")) })` - and a loader that reads and then writes is not cut between the two. So it is counted instead: a client that left as many running as [its share](security.md#request-limits-and-timeouts) waits for one of them to be over before it is drawn another page. A page that was answered left nothing in this sense, whatever its loader began and did not wait for.

What is yours to stop is stopped with the signal: `fetch(url, { signal: request.signal })` for a `fetch` of your own that is this visitor's alone. It fails with the `AbortError` of that signal, which is logged nowhere and not told to `onServerError`. Do not give the signal to a call whose promise you keep for others: it would be theirs to fail with, and that is an error like any other, in the log.

### A loader can answer instead of returning props

Return a `Response` and rendering is skipped. `redirect(to, status = 303)` makes that an auth guard:

```tsx
import { ApiError, redirect, type LoaderContext } from "borgo-framework";

export async function loader({ api }: LoaderContext) {
  try {
    return { me: await api("GET /api/me") };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return redirect("/login");
    throw error;
  }
}
```

`notFound()` is the answer for an address that matched a route but names nothing: `/tasks/[id]` asked for a task that is not there.

```tsx
import { ApiError, notFound, type LoaderContext } from "borgo-framework";

export async function loader({ api, params }: LoaderContext) {
  try {
    return await api("GET /api/tasks/{id}", { params: { id: params.id } });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return notFound();
    throw error;
  }
}
```

The visitor gets [`pages/_404.tsx`](#error-pages) with status 404, exactly as for an address no route matches, and the page's component is never rendered with half its props. A client navigation that lands there is handed to the browser, which loads the 404 page at that address. Cookies set before the loader gave up are kept. A layout's loader and `middleware.ts` may return it too. Without a `_404.tsx` the answer is a plain-text 404. A page cached with `revalidate` whose loader returns `notFound()` is not stored: only a 200 is.

This works identically on a full page load and on a client-side navigation: the runtime receives the redirect as data and follows it as a client navigation, so the guard cannot be bypassed by arriving through a link. It guards the loader only: a `POST` to the page runs its action with no loader in front of it. To guard every door of a page at once - document, props and action - use [`middleware.ts`](middleware-and-authorization.md). See [auth and sessions](auth-and-sessions.md) for the full pattern.

## Layouts

A `_layout.tsx` in any `pages/` directory wraps every page below it. Layouts nest, outermost first, and receive `children`:

```tsx
import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app">
      <header>
        <a href="/">Tasks</a>
        <a href="/about">About</a>
      </header>
      {children}
      <footer>built with borgo</footer>
    </div>
  );
}
```

`pages/_layout.tsx` wraps everything; `pages/admin/_layout.tsx` additionally wraps everything under `/admin`. Layouts live in the shared entry chunk rather than per-route chunks, which is why editing one triggers a full reload in dev instead of a hot update.

A layout may also export a [`guard`](middleware-and-authorization.md#guards-export-const-guard) (2.0): it runs before the loaders and actions of every page under it, and decides whether the request goes on. And it may have [slots](#slots-a-layout-with-more-than-one-hole) (2.0): more holes than `children`, each a folder beside it.

### A layout with data

A frame is often data: which workspace this is, who is signed in, what is in the sidebar. Around server pages, a component of the layout asks for it as one of the page does:

```tsx
// pages/tasks/_layout.tsx
import type { ReactNode } from "react";
import { useApi } from "borgo-framework";

async function Count() {
  const api = useApi();
  const { tasks } = await api("GET /api/tasks");
  return <aside>{(tasks ?? []).length} tasks</aside>;
}

export default function TasksFrame({ children }: { children: ReactNode }) {
  return (
    <div>
      <Count />
      {children}
    </div>
  );
}
```

It asks beside the components of the page, not before them. Every page under such a layout has to be a server page: on one that hydrates, `useApi()` throws.

#### A layout's loader

A layout may also export a `loader`, with the same context as a page's and the same return values. It is for what a layout has to know first - the address, a guard - and for a layout that pages of both kinds stand under:

```tsx
import type { LayoutProps, LoaderContext } from "borgo-framework";

export async function loader({ api, params }: LoaderContext) {
  const { tasks } = await api("GET /api/tasks");
  return { open: params.id, count: (tasks ?? []).length };
}

export default function TasksFrame({ children, open, count }: LayoutProps<typeof loader>) {
  return (
    <div>
      <aside>
        {count} tasks, #{open} open
      </aside>
      {children}
    </div>
  );
}
```

What the loader returns is the layout's props, beside `children`. The page under it does not receive them and does not have to ask for them.

- **No waterfall.** The loaders of a route — every layout's and the page's — start together. A level of layout does not add a round trip, and a layout cannot hand its result to the page's loader: each asks for what it needs, and [`once`](#asking-once-per-request) keeps two that ask for the same thing from fetching it twice.
- **A layout can guard.** A loader that returns a `Response` — `redirect("/login")` — answers for every page under it, and for their form actions: the layouts' loaders are heard before an action runs, so a request a layout refuses has changed nothing. The outermost layout speaks first and is not kept waiting by the ones under it. It decides what is answered, not what is requested meanwhile: the page's loader has started beside it, so data that must not even be requested has to be refused by `middleware.ts` or by the API, which is where authorization lives anyway.
- **It stays mounted.** Between two pages under the same layout the layout is re-rendered with fresh data and not unmounted: its state, its scroll position and its subscriptions survive the navigation. (Between server pages, where the app has [`"navigation": true`](client-navigation.md#going-between-server-pages-without-a-document); without it each is a document.) The loader runs again on every navigation, with the page's.
- **Errors are the route's.** A layout loader that throws fails the request as a page's does, and `_500.tsx` answers. The frame around `_500.tsx` may be the thing that failed, so there the rule is different: if a layout's loader throws or redirects while the error page is being rendered, the error page is rendered without its layouts rather than not at all.
- **Static export** freezes data into files, a layout's as much as a page's: a page under a layout with a loader is exported only when the page says `export const prerender = true`.
- **Shared copies.** A page with `revalidate` is rendered once for everyone, layouts included: what a layout's loader reads from `session` there is what a page's loader would, which is nothing.

The data travels with the page's props under the key `borgo:layouts`, which is why it is there in the document, in a client navigation and after a form action with nothing else to keep in step. Only the framework writes that key: a key of that name returned by a page's loader is dropped, and neither the page's component nor its `head` receives it. Each loader gets its own `params` object.

### Slots: a layout with more than one hole

*New in 2.0.* A layout has one hole, `children`. A dashboard whose frame shows the page and, beside it, a feed of activity and who is online has three, each with its own data and its own way to fail. A folder named `(@name)`, beside a `_layout.tsx`, is a **slot** of that layout: a prop of it, named `name`. In parentheses, as a [route group](#route-groups), because it is no part of an address; the `@` says it is a slot. A folder that only starts with `@` is a folder like any other - `pages/@luigi/index.tsx` is the page of `/@luigi`. A slot written that way, as Next.js writes it, is therefore pages: the build stops on an [interceptor](#a-page-shown-over-the-page-one-came-from) inside one and names the folder to rename, and says so of a `default.tsx` in one beside a layout.

```
pages/dashboard/
  _layout.tsx           Layout({ children, activity, team })
  index.tsx             /dashboard
  reports.tsx           /dashboard/reports
  (@activity)/
    index.tsx           what `activity` is at /dashboard
    default.tsx         what `activity` is at every other address under the layout
  (@team)/
    default.tsx         what `team` is everywhere under the layout
```

```tsx
// pages/dashboard/_layout.tsx
import type { LayoutProps } from "borgo-framework";

export default function Layout({ children, activity, team }: LayoutProps<() => {}, "activity" | "team">) {
  return (
    <div className="dashboard">
      <main>{children}</main>
      <aside>
        {activity}
        {team}
      </aside>
    </div>
  );
}
```

```tsx
// pages/dashboard/(@activity)/index.tsx - a slot page
import type { LoaderContext } from "borgo-framework";

export async function loader({ request }: LoaderContext) {
  const answer = await fetch("https://events.example/feed", { signal: request.signal });
  if (!answer.ok) throw new Error(`the feed answered ${answer.status}`);
  return { events: (await answer.json()) as Array<{ id: number; text: string }> };
}

export function ErrorBoundary() {
  return <p>The feed is resting.</p>;
}

export default function Activity({ events }: { events: Array<{ id: number; text: string }> }) {
  return <ul>{events.map((event) => <li key={event.id}>{event.text}</li>)}</ul>;
}
```

- **No address.** Like a [route group](#route-groups), a slot folder is no segment of anything: `/dashboard/(@activity)` is no page. `LayoutProps` takes the slots' names as its second parameter.
- **Which slot page a route shows: one rule, at build.** The file of the slot at the page's own place under the layout (`pages/dashboard/reports.tsx` ↔ `pages/dashboard/(@activity)/reports.tsx`, route groups left out of both sides, a `[param]` file matching the file of the same name); else the slot's `default.tsx`; else the build stops and names the slot and the page. The choice is written into the route tables, so a full load and a client navigation show the same thing. A slot that shows nothing somewhere says so: a `default.tsx` whose component returns `null`.
- **A slot page is part of the page it is shown with**, not a route. It exports its component, and `loader`, `ErrorBoundary` and `Loading` when it has them. `head`, `action`, `guard`, `hydrate`, `revalidate`, `prerender`, `csp` and the other exports of a page are refused by the build, by name.
- **Its loader** is told what a page's loader is told, `guarded` included, and runs with the route's other loaders, after the route's [guards](middleware-and-authorization.md#guards-export-const-guard). It returns props for the slot's component. It does not answer for the page: a `Response` from it is the slot's failure.
- **Its failure is its own.** A slot's loader that throws does not fail the route: the page and the other slots are rendered, the answer is the page's (a `200`), and the slot shows its `ErrorBoundary` export, or a plain notice. The error goes to the server's log and to [`onServerError`](#reporting-errors); nothing of it reaches the browser. What the slot's component throws while rendering in the browser is caught by the same boundary, which is reset by the next navigation.
- **Its loading is its own.** Each slot is rendered in a `<Suspense>` whose fallback is the slot page's `Loading` export: a slot page that suspends while it renders is [streamed in](#streaming-ssr) when it is ready, and the page and the other slots are sent without waiting for it. This is about rendering: a slot's `loader` is awaited with the route's other loaders, and holds the document as a page's does. On a server page a slot that asks with [`useApi()`](typed-bridge.md#in-a-server-component) in its component, and has no loader, holds nothing.
- **On a client navigation** the slots are the target route's. Two routes that show the same slot page keep it mounted, with new props; the layout stays mounted as it always did.
- **Where the data rides.** With the page's props, under the key `borgo:slots`, beside `borgo:layouts`: in the document, in what a navigation fetches, after a form action. A key of a layout loader's answer named as one of the layout's slots is refused when the loader answers.
- **Kept and exported with the page.** A slot is in the page's document: one kept copy, the page's `revalidate` and `tags`. A document whose slot failed to load is not kept - the next visitor is rendered for, as after a render whose suspense boundary threw - and `borgo export` fails on it, naming the slot: a failure is not published as the page. `borgo export` writes a page shown with a slot that has a loader only if the page says `prerender = true`, the rule of a layout with a loader.
- **On a server page** the slots are drawn on the server with the page, and send the code of their `"use client"` components and no other.
- **`_404.tsx`** is under `pages/_layout.tsx`: the root layout's slots show their `default.tsx` there. `_500.tsx` drawn without its layouts has none.
- **Slots nest as layouts nest**: a slot belongs to the layout of its folder, and a route has the slots of every layout above it. A slot folder may hold route groups; it holds no `_layout.tsx`, no slot of its own and no error page - the build refuses each, naming the file.
- **`borgo routes`** names them after the layout: `pages/dashboard/_layout.tsx [(@activity)/index.tsx, (@team)/default.tsx]`.

The slot pages of a layout are in the shared entry chunk with the layout. One that is heavy and rarely seen belongs behind an [`<Island>`](#hydration-control) or an import of its own.

### A page shown over the page one came from

*New in 2.0.* A grid of photos: a click on one opens it in a modal over the grid, and the address is the photo's. Reloaded, or sent to somebody else, that address is the photo's own page. Back closes the modal. A file of a slot whose name starts with `(.)` is an **interceptor**: it stands in for a page when a client navigation from under the layout asks for it, and is shown in the slot while the page on screen stays.

```
pages/photos/
  _layout.tsx           Layout({ children, modal })
  index.tsx             /photos         the grid
  [id].tsx              /photos/:id     the photo's own page
  (@modal)/
    default.tsx         export default () => null
    (.)[id].tsx         /photos/:id, reached by a navigation from under this layout
```

```tsx
// pages/photos/(@modal)/(.)[id].tsx
export default function PhotoModal({ id, title }: { id: number; title: string }) {
  return (
    <dialog open aria-label={title}>
      <img src={`/photos/${id}.jpg`} alt={title} />
      <a href="/photos">Close</a>
    </dialog>
  );
}
```

- **Which page it names.** `(.)x` is the page `x` at the layout's own level: `pages/photos/(@modal)/(.)[id].tsx` stands in for `pages/photos/[id].tsx`. `(..)x` is one segment of the address up, once for each: `pages/photos/(@modal)/(..)login.tsx` stands in for `pages/login.tsx`. Route groups are not levels, on either side. The rest of the name is the page's path as its file has it (`(.)album/[id].tsx`). The page must exist: the build stops on an interceptor of no page, and names the address it looked for. `(...)`, from the root, is not supported.
- **A client navigation opens it; a full load is the page.** A click on a link, or `navigate()`, from a page under the layout: the interceptor is rendered in its slot, the address in the bar becomes the target's, a history entry is added, and the page on screen - its state, its scroll, its other slots - is left as it is. A reload, a link opened in a new tab, a shared link, a crawler: the request is for a document, and the document is the page. Nothing of the interceptor is in it.
- **Back and forward.** Back from it shows the page it was opened over, with the slot back to what the route says. Forward to it opens it again, when the page on screen is the one it was opened over; reached from anywhere else, that entry is the page itself.
- **Its props.** An interceptor without a `loader` is given the props of the page it stands in for: the page's loader runs. With a `loader` of its own, that one gives the props - a modal often needs less than the page - and the page's loader still runs before it: what it returns is dropped, and a `Response` from it (`notFound()`, a redirect) is the answer.
- **Guards: the rules of both pages.** An intercepted navigation runs the rules of the page being left and then those of the target, each as its own document would run them. Its loader is code of the folder it is in and is shown in place of another page, so nothing that refuses either of the two is skipped. The page being left is asked by a request of its own: every guard and loader above it and its own, its address in `request`, its `params`, `once()` and `guarded` that hold nothing of the target's. That request is a `GET` with the visitor's headers and cookies, without a query and without a body: the browser says the path it leaves, and no more. Then the target's guards and loaders run for the target. A layout above both is asked twice, and the loader of the page being left runs again for each page opened over it: what is dear there belongs in the api's cache or in [`keep`](kept-components.md). When the page being left refuses, in whatever way - a redirect, a 404, a 403, an error, which is a line in the log - nothing is shown over it, and the page asked for is opened as any other, by its own rules. An answer of the target's is the target's: a redirect to `/login` is followed as a navigation. The interceptor's own loader is given the target's `params`, and what the guards of both handed down, the target's over the other's.
- **A layout's loader guards here too.** A layout's loader that returns a `Response` [answers for every page under it](#a-layout-with-data), and an intercepted navigation is a request for such a page: the loaders of the target's layouts are run, after every loader of the page being left - each after its layout's guard, outermost first, one after the other - and one of the target's that answers is the answer. What they return otherwise is dropped: neither page is drawn. Nothing of the route is loaded beside them, unlike on the page's own request.
- **Behind a middleware.** The interceptor is code of the folder of the page being left, and the request is for another address. `middleware.ts` is asked about the address being left as well - its `request`, like `url`, says that address, as a `GET` without query or body - and has to let it through as it is: if it answers, or rewrites, nothing is intercepted, and the navigation is an ordinary one. An address `api/middleware.go` covers is never intercepted *from*, for any visitor: that middleware runs in the front, on the address of the request, and the render service cannot ask it about another. A modal over a page behind `api/middleware.go` wants the rule in `middleware.ts` or in a `guard`.
- **The server decides.** The browser says which page it is leaving (`__borgo_from`, beside `?__borgo=props`); the render service looks both addresses up in its own table and answers the interceptor's props only if the page being left has that interceptor above it. Anything else is answered as an ordinary navigation, and the browser then does that. The go front never reads such a request from a kept copy and never keeps its answer. On a document the parameter means nothing, and the page is kept as any other.
- **Links and forms inside it.** A link to another page the layout intercepts replaces what the slot shows, with a new history entry. Any other link is an ordinary navigation, and the slot is its route's again. A `<form method="post">` posts to the address in the bar, which is the target's: the page's `action` runs, behind its guards, and its answer is shown in the interceptor - `actionData` among its props - while the page under it stays. Without JavaScript the post is answered with the page, as any post is.
- **What it does not do.** The title and the head stay those of the page under it. [View transitions](client-navigation.md#view-transitions) do not run for it. `revalidate()` while it is open reads the interceptor's props again, not the page's under it. A target that says `hydrate = false` is never reached by a client navigation, so an interceptor of it is refused at build ([below](#a-server-page-over-a-server-page) is when it is not); and under [`borgo export`](deploy.md) there is no props endpoint, so every navigation is a full load and shows the page.
- **`borgo routes`** names the interceptors after the slot: `pages/photos/_layout.tsx [(@modal)/default.tsx, over it: [id].tsx]`.

#### A server page over a server page

With [`"borgo": { "engine": "intarsio", "navigation": true }`](client-navigation.md#going-between-server-pages-without-a-document) in `package.json` an interceptor may name a page that says `hydrate = false`. It is then a server component, like the page, and is shown over the server pages under the layout; from a hydrated page such a link opens the page itself. What is above holds, but for this:

- **Escape closes it**, and so does a link to the page under it: both are the step back, or the steps, that opened it. `preventDefault()` on the key keeps it open.
- **The keyboard goes in**, to an `autofocus` or the first heading, and back to where it was when it is closed. A modal still needs what makes it one: a `<dialog>` opened with `showModal()` in a client component, or `role="dialog"`.
- **`revalidate()` and a mutation read both pages again.** The page the visitor began with, as long as no other was shown, is read when what is over it is closed.
- **A layout has to show its slot** where the page opens. Where it does not - a client component that keeps it back - the link loads the page.

### Asking once per request

The components of a page cannot hand each other what they asked for, and often need the same thing: the list the frame counts is the list the page shows. `cache()` makes one question of it. The first component to ask starts the work, and the others are given its answer:

```tsx
// lib/tasks.ts
import type { ApiReader } from "borgo-framework";
import { cache } from "borgo-framework/cache";

export const loadTasks = cache((api: ApiReader) => api("GET /api/tasks"));
```

```tsx no-check
// in the layout, and in the page, and wherever else
const { tasks } = await loadTasks(useApi());
```

It lasts for one page and is no cache between requests. It is a saving and not a promise: where `react-dom/server` draws the page, the question is asked each time ([what `cache()` is](client-navigation.md#server-pages)).

**Loaders have `once`.** The loaders of a route run side by side and cannot hand each other anything either, so `once(key, load)` is on every loader's context. The first loader to ask under a key starts the work; whoever asks under the same key, while it runs or after, is given the same promise:

```tsx
import type { LoaderContext } from "borgo-framework";

// in pages/tasks/_layout.tsx
export async function loader({ api, once }: LoaderContext) {
  const { tasks } = await once("tasks", () => api("GET /api/tasks"));
  return { count: (tasks ?? []).length };
}
```

The page under that layout writes the same line with the same key, and one request reaches the api, whichever of the two asked first.

- **A key is a name the loaders agree on**, and nothing checks that two loaders mean the same thing by it: the second is handed what the first one's `load` returned, whatever its own `load` would have returned. Keep the key and the call together in one function both import.
- **It lasts one run of a route's loaders** — one document, or one client navigation's props. Nothing is kept between requests, so it is not a cache, and one visitor's answer is never another's.
- **A failure reaches everyone who asked.** If `load` throws or rejects, every loader awaiting that key gets the same rejection.
- **Only a loader has it.** An action's context has none: an action is one function, with nobody to share with.

## The page head

Export `head` as an object, or as a function of the page's props and of what its layouts loaded:

```tsx
import type { Head } from "borgo-framework";

export const head = {
  title: "Tasks",
  meta: [{ name: "description", content: "Everything still to do" }],
};
```

```tsx no-check
export const head = (props: { task: Task }): Head => ({
  title: `${props.task.title} · Tasks`,
  meta: [{ property: "og:title", content: props.task.title }],
});
```

During server rendering the title replaces the shell's `<title>` and the metas are injected into `<head>`. After hydration the runtime owns both, updating them on every client-side navigation and restoring the shell's title on a page that exports no `head`. Meta entries are attribute maps written through verbatim — no React, so no camelCase translation: the key you write is the attribute that lands, and the spelling is the HTML one (`"http-equiv"`, not `httpEquiv`). Names that are not plain attribute names, and anything starting with `on`, are dropped silently on both the server and the client path.

A `head` function is handed a second argument, `{ layouts }`: what the layouts around the page loaded, outermost first, with `null` for a layout that has no loader. A title that names the frame reads it there, and the page's own loader does not fetch the name again for the title alone:

```tsx
import type { Head, HeadContext } from "borgo-framework";

export const head = (props: { title: string }, { layouts }: HeadContext): Head => ({
  // layouts[0] is what pages/_layout.tsx's loader returned
  title: `${props.title} · ${String(layouts[0]?.workspace ?? "Tasks")}`,
});
```

The entries are typed `Record<string, unknown> | null`, since `head` cannot know which layouts a page sits under: read them as you would read JSON. A `head` function with one parameter is called as before.

`links` are the `<link>` elements that say what a page is to other pages: its canonical address, the same page in another language, the next page of a list.

```tsx
import type { Head } from "borgo-framework";

export const head = (props: { slug: string }): Head => ({
  title: "Pricing",
  links: [
    { rel: "canonical", href: `https://example.com/${props.slug}` },
    { rel: "alternate", hreflang: "it", href: `/it/${props.slug}` },
  ],
});
```

Relations between documents are written: `canonical`, `alternate`, `prev`, `next`, `author`, `license`, `help`, `me`, their `href` a path of the site or an `http(s)` address. A link that makes the browser fetch and run or apply something — a stylesheet, a preload, a modulepreload — belongs to `index.html` and to the build, and one given here is dropped, on the server and in the browser alike: `head` is often built from data, and data should not be able to ask a page to load code.

Since 1.4.1 three more are written, for what a site is shown as: `icon`, `apple-touch-icon` and `manifest`. They are held tighter than a relation: the `href` is a path of this site and nothing else - an icon of another origin is dropped - and only `type`, `sizes` and `media` travel with it.

```tsx
import type { Head } from "borgo-framework";

export const head: Head = {
  title: "Pricing",
  links: [
    { rel: "icon", href: "/favicon-dark.svg", type: "image/svg+xml" },
    { rel: "manifest", href: "/app.webmanifest" },
  ],
};
```

A head that names one replaces `index.html`'s links of the same `rel` in that document, `rel="shortcut icon"` included: a browser is never left to choose between two icons, or to read the first of two manifests. After a client navigation the runtime does the same, and puts the links of `index.html` back for a page that names none - the ones the document arrived with, so in an app where the icon differs by page or by [site](sites.md), every page names its own, from one helper, as it names its canonical link.

`lang` is the language of this page, for a site in more than one language.

```tsx
export const head = { title: "Compiti", lang: "it" };
```

On the server it replaces the `lang` attribute of the shell's `<html>`, or adds one. After a client navigation the runtime sets it on the document, and a page without a `lang` goes back to the one `index.html` was written with. The value has to be a language tag — letters, then groups of letters and digits after hyphens, `it` or `en-GB` or `zh-Hant-TW` — and anything else is ignored silently on both sides, since it is written into an attribute.

### The origin of a page

New in 1.4. A canonical link, an `og:url` and an `og:image` are absolute addresses, and the scheme and host they start with are the app's configuration, not something a request can say. `HeadContext` carries it as `origin`:

```tsx
import type { Head, HeadContext } from "borgo-framework";

export const head = (_props: unknown, { origin }: HeadContext): Head => ({
  title: "Pricing",
  meta: origin ? [{ property: "og:url", content: `${origin}/pricing` }] : [],
  links: origin ? [{ rel: "canonical", href: `${origin}/pricing` }] : [],
});
```

`origin` is a scheme and a host with no `/` after it, `https://example.com`. It is the site's origin in an app with [`sites.ts`](sites.md); otherwise the `origin` of [`i18n.ts`](i18n.md), and where that names none [`BORGO_ORIGIN`](sitemaps-and-feeds.md#an-origin-known-only-where-the-app-runs), set where the app runs: `BORGO_ORIGIN=http://localhost:3000` in `.env` on a laptop, the real address in the server's environment, and the same build under both. It is read once at boot, and the head written after a client navigation is told the same one.

- **Never the request's.** Nothing of a request reaches `origin`: not `Host`, not `X-Forwarded-Host`, not `Forwarded`. A canonical link built from `new URL(request.url).origin` in a loader is whatever name the client asked under, and on a page the front or a CDN caches, the name one client made up is served to every visitor after. Use `origin`.
- **Left out when nothing names one.** With no `sites.ts`, no `origin` in `i18n.ts` and no `BORGO_ORIGIN`, `origin` is `undefined` and the head above writes no canonical link, which [`borgo check`](testing.md#the-whole-site-borgo-check) reports as a warning on every page. `borgo dev` and `borgo start` do not refuse to boot over it.
- **A weak one is said.** `borgo start` prints a line when the origin is plain `http` or names this machine, as it does for the sitemap's.

The templates of `create-borgo` write every page's head this way, in `lib/head.ts`.

### Structured data

`jsonLd` is what a search engine reads about the page beyond its text: an article and its author, a product and its price, the breadcrumbs to it. One object, or a list of them, each written as its own `<script type="application/ld+json">` in the head:

```tsx
import type { Head } from "borgo-framework";

type Post = { title: string; published: string; author: string; slug: string };

export const head = ({ post }: { post: Post }): Head => ({
  title: post.title,
  jsonLd: [
    {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: post.title,
      datePublished: post.published,
      author: { "@type": "Person", name: post.author },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Blog", item: "https://example.com/blog" },
        { "@type": "ListItem", position: 2, name: post.title },
      ],
    },
  ],
});
```

In an app with [`sites.ts`](sites.md), a `head` function is told the site in its second argument, and the absolute addresses of its structured data are written under that site's origin: `url: site!.origin + "/"`.

Each object is written as JSON, with every `<`, `>` and `&` in it as its `\u` escape - which JSON reads as the same character - so a title that holds `</script>` cannot end the element, and the reader gets the title back exactly. An entry that is not an object, or that JSON cannot write (a cycle, a `bigint`), is dropped, and the rest are written. After a client navigation the runtime replaces the blocks of the page it left with the new page's, as it does the metas.

A block of this type is data, which the browser never runs, so the [content security policy](security.md#content-security-policy) does not govern it: it carries no nonce and needs no hash, and the same bytes are right under a nonce, in a copy [a CDN keeps](cdn.md#the-csp-of-a-page-a-cdn-keeps) and in a page [`borgo export`](deploy.md#static-export) writes.

## Streaming SSR

A page is sent when all of it is drawn. Put a `<Suspense>` around a slow part, and the rest of the document is sent at once; the slow part follows when it is ready:

```tsx
import { Suspense } from "react";
import { useApi } from "borgo-framework";

export const hydrate = false;

async function SlowPanel() {
  const api = useApi();
  const { tasks } = await api("GET /api/tasks");
  return <p>{(tasks ?? []).length} tasks all time</p>;
}

export default function Dashboard() {
  return (
    <main>
      <h1>Dashboard</h1>
      <Suspense fallback={<p className="fallback">Counting…</p>}>
        <SlowPanel />
      </Suspense>
    </main>
  );
}
```

Two things to know. A cookie your API sets for a component under `<Suspense>` does not reach the browser: the headers have left ([BORGO_E4218](errors.md#borgo_e4218)). And a server page of which a part is still to come is drawn by `react-dom/server` and not by Intarsio, which the log says once ([BORGO_E4202](errors.md#borgo_e4202)); the page is the same, without the speed.

On a page that hydrates the promise is handed to the component, which reads it with `use()`: `<SlowPanel stats={stats} />`, and in it `use(stats).total`.

The stream is pull-based: the next chunk is asked for only when the client has room for it, so a slow connection throttles the render instead of letting a whole document pile up in server memory, and a client that goes away ends the render rather than paying for a page nobody will read.

## Form actions

A page may export an `action`; the render service runs it for `POST` requests to that page's URL:

```tsx
import { CsrfField, redirect, type ActionContext } from "borgo-framework";

export const hydrate = false;

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  const title = String(form.get("title") ?? "").trim();
  const body = String(form.get("body") ?? "");
  if (!title) return { error: "give the task a title", body };
  await api("POST /api/tasks", { body: { title, body } });
  return redirect("/");
}

export default function Home({ actionData }: { actionData?: { error?: string; body?: string } }) {
  return (
    <main>
      <form method="post">
        <CsrfField />
        <input name="title" aria-label="Title" placeholder="Title" />
        <input name="body" aria-label="Details" placeholder="Details" defaultValue={actionData?.body} />
        <button>Add</button>
      </form>
      {actionData?.error && <p role="alert">{actionData.error}</p>}
    </main>
  );
}
```

What the action returns decides what happens next:

- **A `Response`** is sent as-is. `redirect(to)` gives you post/redirect/get, which is what you want after a successful mutation.
- **Any other object** draws the page again with that object as the `actionData` prop, merged over the loader's props — the loader runs again first, so the page sees fresh data *and* the action's result. Validation errors belong here, and so does what was typed: on a server page the answer is a new document, whose fields are empty unless they are given a `defaultValue`.

**What an action returns goes to the browser, whether the page draws it or not.** It is the answer to whoever posted: a form sent by script, and [`useMutation`](mutations.md) on any page, are given it as JSON, on a `hydrate = false` page too. So return the words and the fields that visitor may read, never a row as the database has it. A loader is different by the kind of page: what it returns is in the document of a page React hydrates, and of a `hydrate = false` page it stays on the server, but for what is drawn.

Nobody who does not see the page learns of a message that only appears on it, and with an enhanced form the page is not loaded again. `role="alert"` has a screen reader read it out. Bring the keyboard to it as well: `lib/form-error.tsx` of the `full` template is the component that does both, for one message: on a server page it is `<p role="alert" tabIndex={-1} autoFocus>`, and no code. Where each field has its own, mark the field with `aria-invalid` and give `autoFocus` to the first of them; on a page that hydrates, move to it each time the action has answered: `useEffect(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), [actionData])`.

**On a server page this is the browser's own form**: a post, and a document as the answer, with JavaScript and without. For a change that shows before the answer is there, without a new document, a client component uses [`useMutation`](mutations.md).

**On [a page that hydrates](#the-page-that-hydrates-whole)** the runtime enhances the form: the action runs over `fetch` and the page re-renders in place, keeping your scroll position. A redirect back to the same page refreshes it where you are; a redirect elsewhere becomes a client-side navigation. Without JavaScript the identical form falls back to the classic post cycle. Both paths are real, and both are tested.

One refusal is handled differently, because it happens *before* the action runs: a body over the size limit (`BORGO_MAX_BODY`, or a reverse proxy's own `client_max_body_size`) is answered `413`, and on a hydrated page the runtime does **not** reload. Reloading would empty the form and throw away the one thing the server had said. Instead the page stays as it is, with everything typed still in it, and an overlay explains that nothing was saved and why — quoting the server's own text when it is prose rather than an HTML error page. This is not a dev-only overlay; it is the production behaviour of an enhanced form. Two other answers the action never produced, a `403` (stale CSRF token) and a `405` (a post to a page without an action), fall back to a native submit so the real error is the one you see.

Forms the runtime cannot re-render in place stay native: a `GET` form, a cross-origin target, a post to `/api/...`. To force the classic full-page submit on any form, add `data-borgo-native`:

```tsx
<form method="post" action="/report.csv" data-borgo-native>
  <button>Download</button>
</form>;
```

`<CsrfField />` is required inside every `<form method="post">` — see [CSRF protection](security.md#csrf-protection) for what it defends against. Under `borgo dev` too, since 2.0: a form that forgot the field is answered `403 invalid csrf token` on your machine, and there the answer goes on to say that the field is what is missing. (In 1.x the check was off under `borgo dev`, and such a form worked all the way through development and failed on the first real deploy.) The check is skipped for a request carrying neither a session nor a csrf cookie.

The same is true one level down of a browser call that mutates through `/api/*`: those echo the token in an `X-CSRF-Token` header rather than a field, and `apiFetch` from `borgo-framework` is the `fetch` that attaches it. Loaders and actions are unaffected — their `api` client calls the api's internal listener, and the header check guards the public port, not that listener.

One limit worth stating: an action that returns its **own HTML document** (rather than props or a redirect) is swapped into the page by the runtime, and because that reuses the current browsing context, inline scripts in that document are blocked by the page's existing Content-Security-Policy — in production, where that policy is strict; under `borgo dev` it carries `'unsafe-inline'` and they run — and the page's hydration does not re-run. It is the right behavior for the error documents this path actually serves; if you need to send a custom HTML page from an action, redirect to a route that renders it instead.

### After a form is accepted

On a server page there is nothing to do: the action redirects, the redirect is a new document, and its form is empty.

On a page that hydrates, an action that redirects to its own page has the page's data read again, and the form stays on screen with what was typed in it. Without JavaScript the same redirect is a new document, with an empty form. borgo does not empty it by itself: a form of settings should go on showing what was saved, a `<select>` would jump back to its first value, and some forms are sent again on purpose.

To empty one, have the action give back what it took, and empty the fields that still hold it. The `full` template made with `--no-intarsio` has this in `lib/emptied.tsx`:

```tsx
import { useEffect, useRef } from "react";
import { useHydrated } from "borgo-framework";

export function Emptied({ sent }: { sent?: Record<string, string> }) {
  const mark = useRef<HTMLInputElement>(null);
  const hydrated = useHydrated();
  useEffect(() => {
    for (const [name, text] of Object.entries(sent ?? {})) {
      const field = mark.current?.form?.elements.namedItem(name);
      if (!(field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && field.type !== "hidden"))) continue;
      if (field.value === text.replaceAll("\r\n", "\n")) field.value = field.defaultValue;
    }
  }, [sent]);
  return hydrated ? <input type="hidden" name="in-place" value="yes" ref={mark} /> : null;
}
```

```tsx no-check
// in the action, once the note is saved
const sent = { title: String(form.get("title") ?? "") };
return form.has("in-place") ? { added: sent } : redirect("/notes");

// in the page
<form method="post">
  <CsrfField />
  <Emptied sent={actionData?.added} />
  <input name="title" />
  <button>Add</button>
</form>
```

It happens on this form's own success and on nothing else: a refused post gives back an `error` and no text, a post with no answer gives back nothing, and a field in which somebody went on writing while the answer was on its way no longer holds what was sent. The fields are the same ones, so the keyboard stays where it was. The hidden field is there only once the page is alive, so without JavaScript the answer is the redirect, and a reload adds nothing twice.

It is for text that the browser holds: an `<input>` or a `<textarea>` with no `value`, which goes back to its `defaultValue`. A `<select>`, a checkbox, a radio and a hidden field are left as they are. So is a field with `value` and `onChange`: its text is in your state, and an effect on `actionData` of your own sets it.

Two shorter ways lose text. A `key` on the field made of the newest row's id gives an empty field whenever that row changes: when somebody else adds one, or when it is deleted. `form.reset()` after the answer also takes away what was typed in the meantime.

A second press before the answer sends the form a second time: [`useActionPending`](#a-form-that-is-on-its-way) says when to disable the button.

### Named actions

A page with more than one form - add and clear, save and delete - names its actions, and each form posts to its own by the address, `?/name`:

```tsx
import { CsrfField, redirect, type ActionContext } from "borgo-framework";

export const hydrate = false;

export const actions = {
  add: async ({ request }: ActionContext) => {
    const form = await request.formData();
    return { added: String(form.get("title") ?? "") };
  },
  clear: async () => redirect("/notes"),
};

export default function Notes() {
  return (
    <main>
      <form method="post" action="?/add">
        <CsrfField />
        <input name="title" />
        <button>Add</button>
      </form>
      <form method="post" action="?/clear">
        <CsrfField />
        <button>Clear</button>
      </form>
    </main>
  );
}
```

A post to the page's address with `?/add` runs `actions.add`, told its name in `action` of its context; a post without a name runs `action`, or `actions.default` - a page has one of the two, and exporting both is an error. A button picks its own with `formAction="?/clear"`. A name is letters, digits, `_` and `-`, up to 64, beginning with a letter or `_`; a name the page has no action for answers `404` and runs nothing, and an enhanced post of it goes native so that is what the browser shows. Everything else is the action's as above: the CSRF field and its check, the size limit, the layouts' guards heard first, `redirect`, `actionData`. On an enhanced post the page is shown again at its own address, without `?/add`; without JavaScript the browser shows the answer at the address it posted to, and a reload of it is a `GET` of the page. `actions`, like `action`, never reaches the browser's bundle.

### Typed form input

`defineForm` says what each field of a form is; `parse` reads the request against it and gives a typed object, or an error for each field that is wrong, ready to return as `actionData`:

```tsx
import { CsrfField, defineForm, field, redirect, type ActionContext, type FormFailure } from "borgo-framework";

export const hydrate = false;

const note = defineForm({
  title: field.text({ min: 3, max: 80 }),
  priority: field.choice(["low", "high"]),
  due: field.date({ optional: true }),
});

export const actions = {
  add: async ({ request, api }: ActionContext) => {
    const form = await note.parse(request);
    if (!form.ok) return form.failure;
    // form.data is { title: string; priority: "low" | "high"; due: string | undefined }
    await api("POST /api/tasks", { body: { title: form.data.title, body: form.data.priority } });
    return redirect("/notes");
  },
};

export default function Notes({ actionData }: { actionData?: FormFailure<typeof note.schema> }) {
  const errors = actionData?.errors ?? {};
  const values = actionData?.values ?? {};
  return (
    <form method="post" action="?/add">
      <CsrfField />
      <input name="title" defaultValue={String(values.title ?? "")} aria-invalid={!!errors.title} />
      {errors.title && <p className="error">{errors.title}</p>}
      <button>Add</button>
    </form>
  );
}
```

A failure is `{ errors, values }`: the error of each field that was wrong, and what was sent, as text - never a file - to fill the form again with. It is the same with JavaScript and without, since both posts reach the action as the same form data. Fields the schema does not name are dropped, the CSRF field among them.

| Field | Reads | Gives |
| --- | --- | --- |
| `field.text({ min, max, pattern, trim, optional })` | the text, trimmed unless `trim: false`; `""` is no value | `string` |
| `field.email(...)`, `field.url(...)` | text that is an address; a URL only with `http:` or `https:` | `string` |
| `field.number({ min, max, integer, optional })` | what a number input sends: digits, a sign, a point - no exponent, no hex, no `Infinity` | `number` |
| `field.checkbox()` | whether the field was sent at all | `boolean` |
| `field.date({ optional })` | `YYYY-MM-DD` that is a day of the calendar, kept as that text | `string` |
| `field.choice(values, { optional })` | one of `values`, as a `<select>` or radio buttons send it | the union of `values` |
| `field.choices(values, { min, max })` | every value sent under the name, each one of `values`, once | an array of them |
| `field.file({ maxSize, types, optional })` | a file of a `multipart/form-data` form; an input left empty is no value | `File` |

A required field with no value is an error; with `optional: true` it gives `undefined`, and its type says so. A text field reads at most 100 000 characters whatever `max` says. `types` of a file is checked against the type the browser said, which is a claim: the Go side sniffs the bytes again when [`borgo.Uploads`](typed-bridge.md#storing-and-serving-borgouploads) stores it. The errors are English sentences; `parse(request, messages)` takes the site's own, one at a time (`DEFAULT_FORM_MESSAGES` has their shape). A schema that is not one - a field that is not made by `field`, a negative length - is refused where it is written.

For a form that goes to a Go route, the rules are [on the Go struct](typed-bridge.md#rules-written-once-check-tags) and need no schema.

### A form that is on its way

This is for a page that hydrates. On a server page the browser shows its own progress, and a client component that writes has [`pending` of `useMutation`](mutations.md).

`useActionPending()` says whether an enhanced form's action is on its way: from the moment the form is sent until its answer has been shown, with the action's name and what was sent. Given a name, it is pending only for that action.

```tsx
import { useActionPending } from "borgo-framework";

export function SaveButton() {
  const { pending } = useActionPending("add");
  return <button disabled={pending}>{pending ? "Saving…" : "Save"}</button>;
}
```

It returns `{ pending, action, formData, form }`, and is idle on the server and on a page without JavaScript, where the browser shows its own progress. The form being sent also carries `aria-busy="true"` and `data-borgo-pending` meanwhile, for a stylesheet: `form[data-borgo-pending] button { opacity: .5 }` needs no hook at all.

## Hydration control

A page says with one export how much of it runs in the browser:

| `export const hydrate =` | what the browser is sent |
| --- | --- |
| `false` | HTML, and the code of the [`"use client"`](#the-pieces-that-move) components the page draws; if it draws none, no code |
| nothing | the code of the whole page, and its data: [the page that hydrates whole](#the-page-that-hydrates-whole) |
| `"visible"` | the same, started when the marked section scrolls into view |

A `"use client"` file may say `hydrate = "visible"` too, and then [React waits for it](client-navigation.md#react-only-when-a-component-is-near). In an app without Intarsio the interactive pieces of a `hydrate = false` page are [`<Island>`](client-navigation.md#islands) components. See [client navigation and hydration](client-navigation.md#partial-hydration).

### The page that hydrates whole

A page that does not say `hydrate = false` is drawn on the server and then taken over whole by React in the browser: its code is sent, and the data of its loader, and every component of it may hold state. In 1.x this was the way to write a page that does something. It still works, with Intarsio and without, and in one app the two kinds of page stand side by side.

Choose it when

- **nearly all of the page moves**: an editor, a board whose cards are dragged. Drawn as a server page it would be one large `"use client"` component;
- **a form has to be answered in place**, without a new document, and you would rather not write the call: on such a page borgo [does it for you](#form-actions);
- **the app has not turned Intarsio on**. A page of 1.x need not be rewritten to be upgraded.

Otherwise prefer a server page: what does not move costs no code, and what the loader returns is not in the page for everybody to read. For a small page the difference in weight is small, because most of it is React: 76.3 kB gzipped against 80.0 on [our test app](client-navigation.md#use-client-in-a-server-page). It grows with the page.

```tsx
// pages/board.tsx
import { useEffect, useState } from "react";
import { CsrfField, redirect, subscribe, type ActionContext, type LoaderContext } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";

export async function loader({ api }: LoaderContext) {
  const { tasks } = await api("GET /api/tasks");
  return { tasks: tasks ?? [] };
}

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  await api("POST /api/tasks", { body: { title: String(form.get("title") ?? "") } });
  return redirect("/board");
}

export default function Board({ tasks }: { tasks: Task[] }) {
  const [news, setNews] = useState("");
  useEffect(() => {
    const channel = subscribe("live", (event, title) => {
      if (event === "task-created") setNews(`${title} was added`);
    });
    return () => channel.close();
  }, []);
  return (
    <main>
      <form method="post">
        <CsrfField />
        <input name="title" aria-label="Title" />
        <button>Add</button>
      </form>
      <p role="status">{news}</p>
      <ul>
        {tasks.map((task) => (
          <li key={task.ID}>{task.title}</li>
        ))}
      </ul>
    </main>
  );
}
```

The `loader` is where all of its data comes from: a component of such a page runs in the browser too, so it cannot be `async`, and `useApi()` throws in it.

### A time in the visitor's zone

The server renders a time in its own zone and the browser in the visitor's, and the two disagree on the first paint: React reports a hydration mismatch, and the visitor sees the time jump. There is no zone to read from the request. So the time is a client component, in a server page and in one that hydrates alike. `useHydrated()` is `false` on the server and while the browser hydrates, and `true` from then on, so the first paint is what both sides can agree on and the visitor's own zone comes right after:

```tsx
"use client";

import { useHydrated } from "borgo-framework";

export function Time({ at }: { at: string }) {
  const hydrated = useHydrated();
  const shown = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    // UTC on the server and in the first render of the browser, the visitor's own zone after
    timeZone: hydrated ? undefined : "UTC",
  }).format(new Date(at));
  return <time dateTime={at}>{hydrated ? shown : `${shown} UTC`}</time>;
}
```

Name the locale too, as above: the server's default and the browser's are not the same either. A component first mounted after hydration — on a page reached by a client navigation — gets `true` at once and renders the visitor's zone straight away. The same holds for anything else the two sides cannot agree on: "3 minutes ago", a random id, the window's width.

## Cached pages

A page that is the same for every visitor can say so, and stop rendering per request. Two things decide whether it really is cached: the copy is rendered as nobody - no session, no cookies - so a component or a loader that reads the session gives everyone the logged-out page; and a page `middleware.ts` can reach is never cached, so a matcher-less `middleware.ts` turns caching off for every page. In 2.0 a server page can be kept for everybody and still have a menu or a cart that is each visitor's, behind a guard too: [live parts](kept-components.md).

In its simplest form:

```tsx
import { useApi } from "borgo-framework";

export const hydrate = false;
export const revalidate = 60;      // seconds a copy stays fresh
export const tags = ["tasks"];     // the data this page depends on

async function Count() {
  const api = useApi();
  const { tasks } = await api("GET /api/tasks");
  return <p>{(tasks ?? []).length} tasks right now</p>;
}

export default function Summary() {
  return <Count />;
}
```

In production the first request renders the page **as nobody**: a plain GET with an `Accept` and a `User-Agent` that are the same whoever asked (since 2.0; before, they were those of the visitor who caused the render) - no cookies, no `Authorization`, no verified session, no address of the visitor who triggered it, none of the negotiation a render could personalise on, and no other header a loader or a component could read and bake into everybody's copy. The copy is cached and shared under the scheme and host that were asked, the path as written in its one spelling, and the query - see [below](#the-query-of-a-cached-page) for which of it. Within the window every request is served from memory; past it the stale copy is served immediately while one background render replaces it, however many requests arrive at once. `revalidate = "manual"` never goes stale by clock: the copy lives until the data drops it.

Dropping it is the api's side of the contract. The moment a Go handler writes the data a page depends on, it names the tag — `borgo.RevalidateTag("tasks")` — and every page that declared it re-renders on its next request. `borgo.Revalidate("/path")` drops one page instead (its query variants with it, and every host that holds a copy of it; a trailing `*` drops a prefix). A handler the browser calls with [`useMutation`](mutations.md) says `borgo.InvalidateTags(w, r, "tasks")` instead, which also has the browser that called read its own page again. Both are local calls: the cache lives in the process your handler runs in, so an invalidation is a function call and not a round trip. It is also per instance — two borgo processes behind a load balancer each hold their own copies.

The shared property holds by construction, not by trust in your loader: a copy is refused — and the page served fresh per request, with one log line saying why — if the response was not a 200, set a cookie under any spelling, declared a `Vary` on anything but `Accept-Encoding` (a render saying its copy is not universal), or carries per-request bytes such as a `<CsrfField />` token. That last check is the same one `borgo export` runs; the one residue a live server handles rather than refuses is the CSP nonce, which every replay [re-mints](security.md#csp-on-cached-pages). Responses carry `X-Borgo-Cache: miss | hit | stale | bypass` so you can watch all of this from `curl`.

A cached page written in more than one language declares them, and gets one shared copy for each:

```tsx
import type { Head, LoaderContext } from "borgo-framework";

export const hydrate = false;
export const revalidate = 300;
export const languages = ["en", "it", "pt-BR"];

export async function loader({ request }: LoaderContext) {
  // in production this is exactly one of the tags above; `borgo dev`
  // passes on what the browser sent, so only the start is read here
  const asked = (request.headers.get("accept-language") ?? "").toLowerCase();
  const language = ["it", "pt-br"].find((tag) => asked.startsWith(tag.slice(0, 2))) ?? "en";
  return { language };
}

export const head = ({ language }: { language: string }): Head => ({ title: "About", lang: language });
```

The front chooses the copy from the visitor's `Accept-Language`: the tag itself, or else the page's tag of the same language (`pt` and `pt-PT` are served `pt-BR` when that is the Portuguese the page has), by the browser's order of preference, and the first tag in `languages` when the browser asks for none of them. The render of each copy is still a render as nobody, told one thing more: `Accept-Language` set to that copy's tag, one of the page's own strings and never the visitor's header. The loader reads the same single tag when the page is rendered for one visitor instead: a signed-in visitor whose token has to be issued, or a render the cache refused to share. Either way the answer carries `Content-Language` and `Vary: Accept-Language`. `borgo.Revalidate` and `borgo.RevalidateTag` drop every language of a page together.

In an app with [`theme.ts`](theme.md#cached-pages) every cached page is kept the same way in up to three copies, one per theme - up to 32 with [themes and axes of its own](theme.md#density-contrast-and-other-axes) - chosen by the visitor's `borgo_theme` cookie and rendered with that one cookie, which the front writes itself; the answers say `Vary: Cookie`.

A CDN in front can keep the same copies: [behind a CDN](cdn.md) says which, and how `borgo.Revalidate` reaches it. A page in several languages chosen by `Accept-Language` is the exception, kept by the app alone, because the common CDNs do not key on that header. So is a page of an app with `theme.ts`: its copies are chosen by a cookie, which the common CDNs do not key on either.

What the cache does not know is a choice kept somewhere else: a language a signed-in visitor picked in their settings is in their session, and a shared copy is rendered without one. A page that must follow that choice is not a page to share.

In development every request renders fresh — the cache would fight the reload the dev channel just asked for. `borgo export` skips a `revalidate` page by name: a frozen file would honour neither the clock nor an invalidation, so the page asked for a server. Cached copies also survive a restart: they persist under `.borgo/cache/html`, keyed to the build that rendered them - each `borgo build` is a new key, so a source change served without one keeps the old copies. [Performance](performance.md#cached-pages-incremental-regeneration) has the mechanism end to end; the `tasks` example's `/news` page and its `api/tasks.go` handlers are the working pair.

### The query of a cached page

A cached copy is the answer to an address, and the query is part of the address: `/news?page=2` is another copy than `/news`. That is right for the parameters a page reads, and a gift for whoever appends one it does not: `/news?x=1`, `/news?x=2` and so on are each a render and each a copy.

A page says which names it reads with `cacheQuery`, new in 1.4.1:

```tsx
// pages/news.tsx
import type { LoaderContext } from "borgo-framework";

export const hydrate = false;
export const revalidate = 60;
export const cacheQuery = ["page", "sort"];

export async function loader({ request }: LoaderContext) {
  const query = new URL(request.url).searchParams;
  return { page: Number(query.get("page") ?? 1), sort: query.get("sort") ?? "new" };
}

export default function News({ page, sort }: { page: number; sort: string }) {
  return <h1>{`News, page ${page}, ${sort} first`}</h1>;
}
```

- **The copy is keyed on those names alone**, in the order the page lists them, each pair as the client wrote it: `/news?page=2&utm_source=mail` and `/news?fbclid=x&page=2` are the copy of `/news?page=2`.
- **And rendered with those alone.** The shared render is asked for `/news?page=2`: a parameter that is not in the key never reaches the loader of a copy, so it cannot change what everybody is given. A visitor's own render - a page that is not cached, or a cached one the cache could not keep - sees the query as sent.
- **The data of a client navigation is a copy of its own**, beside the document's and keyed on the same names: `<Link>` to `/news?page=2` is answered from the cache too.
- **`cacheQuery = []`** is a page that reads none: one copy, whatever is appended.
- **A name is matched as it is written.** `Page=2` and `%70age=2` are not `page`, and are dropped like any name the page did not list. Names are letters, digits, `_ . ~ -` and `[]`, at most 32 of them; anything else is refused where the page is read, and the page is served fresh with the reason in the log.
- **Without `cacheQuery`** nothing changes for the page: the query as sent is the key, as in 1.4. What changed in 1.4.1 is the room it may take: a page keeps the 16 copies of its queries most recently read, and they are the first to go when the cache is full - 512 copies and [`BORGO_CACHE_BYTES`](security.md#request-limits-and-timeouts), 64 MiB - so the queries of one page never evict another page, nor the page's own copy. A list with more than 16 pages that are all read often wants `cacheQuery`: the copies of a declared query are the page's own pages, not among the 16, and bounded by the cache alone.

## Error pages

- `pages/_404.tsx` renders unmatched routes, and routes whose loader returned [`notFound()`](#a-loader-can-answer-instead-of-returning-props), with status 404.
- `pages/_500.tsx` renders server errors in production with status 500, without leaking the error. A [permission that could not be decided](permissions.md#when-nobody-could-decide) is one with status 503.

Both go through the normal layout chain, and both may have loaders. In development an SSR error renders as a readable overlay instead of `_500`, and the client runtime surfaces uncaught errors and unhandled rejections in the browser. If `_500` itself throws, the response degrades to a plain text 500 rather than a loop.

### A 404 page kept for everybody

Every address no page answers is a render of `_404.tsx`, and on a public site most of them are asked by nobody who reads the answer: scanners, old links, a typo in a crawler. Since 1.4.1 the page may say its answer is the same for everybody, the way a page does:

```tsx
// pages/_404.tsx
export const hydrate = false;
export const revalidate = 3600;

export default function NotFound() {
  return (
    <main>
      <h1>Nothing here</h1>
      <a href="/">Home</a>
    </main>
  );
}
```

The front then keeps one copy of it - per [site](sites.md), per language when the page declares `languages`, per theme in an app with [`theme.ts`](theme.md) - and answers every address no route claims with that copy, status `404`, a fresh nonce for each visitor, without asking the render service. `tags` drop it as they drop any copy; `revalidate = "manual"` keeps it until one does.

- **Off unless the page exports `revalidate`.** Without it the 404 page is rendered for each request, as it always was.
- **The copy knows no address and no visitor.** It is rendered as nobody, like every shared copy, and at no address of a visitor's: its loader's `request.url` is a name of borgo's own, not the address somebody typed, and no cookie reaches it. A 404 page that shows the address it was asked for, or the signed-in visitor's name in its layout, must not export `revalidate` - or reads both in the browser.
- **It answers the visit of a document.** A post, and the data a client navigation asks for, are answered as before. A route whose loader returns `notFound()` is rendered as before too: it is a page that ran.
- **Only where no route claims the address**, and after the files of `public/`, which the front serves first.
- **Not in an app with a `middleware.ts`.** The front would answer with the copy before the middleware ran - past a rewrite, a redirect or a guard it would have made - so there the export is said at boot and the page is rendered for each request, as a page the middleware guards is never shared.
- **Never public.** The answer is `private, no-store` to anything in front of the app: a 404 is the answer to one address, and a cache further out would keep it for that address after the page exists.

On the Go side, `borgo.Handle` panics with an actionable message on a malformed or duplicate pattern rather than failing silently at request time, and a handler that panics answers a JSON 500 instead of dropping the connection.

### A page that throws in the browser

`_500.tsx` answers for the server. In the browser there is no request to answer: a component that throws while rendering — after a click, on data a client navigation brought — used to take the whole tree with it, because React unmounts a root when nothing caught the error, and the visitor was left with an empty page. Since 1.1 every page is rendered inside a boundary. What it catches stays inside the page: the layouts around it stay in place, with their state and their links.

What is shown in place of the page is the page's to say, with an `ErrorBoundary` export:

```tsx
export function ErrorBoundary({ error, reset }: { error: unknown; reset: () => void }) {
  return (
    <main role="alert">
      <h1>The board could not be shown</h1>
      <p>{error instanceof Error ? error.message : "Something failed."}</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}

export default function Board() {
  return <main>{/* ... */}</main>;
}
```

`reset` renders the page again, and so does going anywhere: a page that failed is tried afresh on the next navigation, not kept failed for the life of the tab. A page without the export gets borgo's own notice — a heading, *This page stopped working*, a line saying that what was typed elsewhere is untouched, and a button that reloads.

- **It acts only in the browser.** On the server the same boundary is in the tree, so that both sides render one shape, and it catches nothing: a page that throws there is `_500.tsx`'s, as before.
- **It catches rendering.** An error thrown in an event handler or in a promise nobody awaited never reaches a React boundary, here or anywhere.
- **It wraps the page, not the layouts.** A layout that throws is outside it.
- **On a server page** it catches what its `"use client"` components throw. The page's `ErrorBoundary` is shown there only if it is a client component itself, imported from a `"use client"` file; otherwise borgo's own notice is ([an error nothing catches](client-navigation.md#use-client-in-a-server-page)). A page that draws no client component has nothing to catch.

### Reporting errors

Two functions hand what failed to whatever collects errors. Neither changes what the visitor sees or what is logged.

```tsx
import { onClientError, onServerError } from "borgo-framework";
import type { ReactNode } from "react";

// report stands for your collector's client
const report = (error: unknown, where: string) => console.error(where, error);

onClientError((error) => report(error, location.pathname));
onServerError((error, { request }) => report(error, request ? new URL(request.url).pathname : "render"));

export default function RootLayout({ children }: { children: ReactNode }) {
  return <div className="app">{children}</div>;
}
```

Around server pages, put the `onClientError` line in a `"use client"` file that those pages draw, or it is in nothing the browser gets.

`onClientError` is told of what React meets in the browser: a page that threw and was caught by its boundary, an error no boundary caught, and one React recovered from by itself, such as a hydration mismatch. The second argument is what React reported alongside the error, the component stack included. `onServerError` is told of what fails while a page is rendered on the server: a page or a loader that threw, a stream that failed after its first byte; the request is there when the failure belongs to one. The log line and the `500` stay as they were.

Call each once, at the top of a module both sides load — the root layout is the usual place. Each keeps one handler, and a second call replaces the first. On the server `onClientError`'s handler is never called, and in the browser `onServerError`'s is a function nobody calls. A handler that throws does not become the error it was told about. `onServerError`'s may be async, and when it throws or its promise is rejected one line of the log says so, at most every ten seconds, and it is not told of that. For a production stack to be readable, build with [source maps](deploy.md#source-maps).
