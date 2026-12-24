# The page renderer: what reaches it, and what holds

Written for a security review of `packages/borgo/src/ssr-string/`. It says
what input reaches borgo's own page renderer, what the renderer does with each
kind, which test or fuzzer holds each claim, and — at the end, and not shorter
than the rest — what nothing holds.

The renderer writes the HTML of a page in the render process, in place of
`react-dom/server`, and hands the pages it does not implement back to it. One
claim carries everything else: **for the same element tree it writes the bytes
`react-dom/server` 19.3.1 writes**, so that whatever was safe to render with
React is as safe here, and whatever was unsafe with React is unsafe here in the
same way. The renderer adds no trust decision of its own; where it has to make
one (the three places are listed under "Where it is not React's code path") it
is named.

## The pieces

| File | What it is | Runs |
| --- | --- | --- |
| `engine.js` | the renderer: elements in, HTML string (or shell + stream) out | render process, per request |
| `index.ts` | the boot check, the per-route fallback, the transform's loader and cache | render process |
| `transform.js` | the static-segment transform: app `.tsx`/`.jsx` source in, module source out | render process at boot, `borgo build` |
| `static-runtime.js` | what a transformed module calls | render process, per request |
| `instructions.generated.js` | React's two streaming scripts, extracted from the installed `react-dom` | written by `scripts/extract-ssr-instructions.ts` |
| `pinned.js`, `switches.ts` | the React versions it is on for; the environment switches | boot |
| `../cache.ts` | `borgo-framework/cache`: the app-facing `cache()`, which forwards to the engine's once it is loaded | render process, per call |

Nothing of it is in a browser bundle. The browser hydrates with unmodified
React.

## Who can put what in

| Source | Trust | Reaches |
| --- | --- | --- |
| The app's source (pages, layouts, components, its dependencies) | trusted: it is code the process runs | element types, prop names, the transform |
| Loader data, action results, request-derived values (params, query, cookies, headers, a database row a visitor wrote) | **untrusted** | text children, attribute values, `style` values, URLs, keys of an object spread as props, `dangerouslySetInnerHTML` if the app passes it there |
| The request's CSP nonce | made by borgo per request | the `nonce` attribute of streaming scripts |
| `.borgo/ssr-segments.json` | as trusted as the build output beside it | module source the render process evaluates |
| The installed `react`, `react-dom`, `oxc-parser` | trusted dependencies | the boot check, the extracted scripts, the parser |
| Environment (`BORGO_SSR`, `BORGO_SSR_STATIC`, `BORGO_ENGINE`, `BORGO_SSR_STATS`) | the operator | which renderer and which of its modes; a file path written to |

## Input by input

### Text children

Strings and numbers between tags. Escaped with the five-character table of
React (`"` `'` `&` `<` `>` to `&quot;` `&#x27;` `&amp;` `&lt;` `&gt;`), by
`Bun.escapeHTML` when Bun has it and by `escapeHtml` in `engine.js` otherwise.
Two adjacent text nodes get React's `<!-- -->` between them. Text inside
`<textarea>`, `<title>`, `<option>` is escaped the same way. Booleans, `null`,
`undefined` write nothing; an object as a child is handed back to
`react-dom/server` (which throws).

Held by: `escape-fuzz` (hostile strings as text in a dozen tags, compared with
`react-dom/server` byte for byte, and one tree in ten parsed with a real HTML
parser looking for an element or attribute the input smuggled in); both escape
functions compared with each other on every generated string.

### Attribute values

Always written double-quoted and escaped with the same table. Booleans,
numbers, `aria-*`/`data-*`, enumerated and overloaded-boolean attributes
(`download`, `capture`), `value`/`checked`/`selected` on form controls follow
React's rules per attribute; functions and symbols write nothing.

Held by: `escape-fuzz` (26 attribute names, hostile values), `engine-diff`
(every attribute kind), `transform-fuzz` (attribute values through the
transform's templates).

### Attribute names

A prop name comes from the app's JSX, **or from the keys of an object the app
spreads** — and that object may be data (`<div {...row}>`). A name is written
only when it matches React's attribute-name grammar
(`VALID_ATTRIBUTE_NAME_REGEX`, copied from React): a key such as
`x onmouseover=alert(1)` or `"><script>` writes nothing. A name that begins
with `on` (any case) is never written on an HTML or SVG element, whatever its
value: React's rule, copied, so a spread key `onclick` or `ONLOAD` with a
string value writes nothing on a `<div>`.

Two things React writes, and so does the renderer — both checked against
`react-dom/server` 19.3.1 while writing this page:

- **On a custom element (a tag with a hyphen) every valid name is written,
  `on*` included**: `<my-element {...row}>` with `row.onclick = "alert(1)"`
  writes `<my-element onclick="alert(1)">`, a handler the browser runs.
- **Lower-case `formaction`, `srcdoc` and the like are names like any other**:
  `formAction="javascript:…"` is replaced (see URLs below), but
  `formaction="javascript:alert(1)"` from a spread key is written as it is.

So **spreading visitor-controlled keys onto an element is an injection hole in
the app with either renderer**. The renderer does not narrow this; it matches
React, byte for byte.

The table that remembers how each prop name is written is bounded, so that
spreading unbounded visitor-chosen keys cannot grow the process.

Held by: `escape-fuzz` (15 % of prop names are hostile strings; `onclick`,
`onMouseOver`, `ONLOAD`, `srcdoc`, `formaction` are in the pool of names, and
the parsed-tree pass fails on any attribute whose name begins with `on`
outside a custom element).

### Tag names

From the app's source. Checked against React's `VALID_TAG_REGEX`; anything else
throws `Invalid tag`, as in React. A tag name computed from data
(`createElement(row.tag)`) is the app's hole with either renderer: `script`
is a valid tag.

### `dangerouslySetInnerHTML`

Written raw, as its name says and as React does. The renderer checks the shape
(`{ __html }`, not together with `children`) with React's own errors. The
transform never compiles an element that has it (`transform.js`: the element
stays JSX).

### `style` objects

`name:value;` pairs, the whole attribute escaped with the HTML table. Property
names are hyphenated as React does (custom properties `--x` as written);
numbers get `px` unless the property is in React's unitless list. A value is
trimmed and escaped for HTML, **not** validated as CSS, in React and here: a
visitor-controlled style value can write any declaration into that one
attribute (`url(...)`, `position:fixed`), and cannot leave the attribute.

Held by: `escape-fuzz` (hostile strings as `color`, as a custom property name
and value, as `backgroundImage`).

### URLs: `href`, `src`, `action`, `formAction`, `xlink:href`

React 19 replaces a `javascript:` URL in these attributes with
`javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')`,
recognised by a pattern that allows leading control characters and whitespace
and tabs/newlines between the letters. The renderer uses the same pattern
(`JS_PROTO`, `sanitizeURL`) on the same attributes: `href` and `src` on any
element, `action` on `<form>`, `formAction` on `<input>`/`<button>`,
`xlink:href`, `data` on `<object>`. A **function** as `action`/`formAction`
(a server action) is not implemented: the page goes to `react-dom/server`.

Not blocked, by React or here: `data:` and `vbscript:` URLs, `javascript:` in
attributes outside that list (`srcdoc`, `ping`, `background`, a custom
element's own attributes), and a URL inside `style` or `srcSet`.

Held by: `escape-fuzz` (`javascript:`, `JaVa\tScRiPt:alert(1)`,
`\u0001javascript:x` as values of `href`, `src`, `action`, `formAction`,
`xlinkHref`, `data`, compared byte for byte); the parsed-tree pass fails on a
`<script src>` the input created.

### `<script>` and `<style>` children

A string child of `<script>` is written with `<script` and `</script`
defused (`\u0073cript`), of `<style>` with `<style`/`</style` defused
(`\73 tyle`), as React does. Hoistable forms (`<script async src>`,
`<style href precedence>`, `<title>`, `<meta>`, `<link>` outside `<head>`) are
not implemented: the page goes to `react-dom/server`.

Held by: `escape-fuzz` (hostile strings as the child of both, and JSON in a
`type="application/json"` script through `dangerouslySetInnerHTML`).

### Comments and markers that data could forge

The renderer writes comments that React's hydration reads: `<!-- -->`,
`<!--$-->`, `<!--$?-->`, `<!--$!-->`, `<!--/$-->`, `<!--&-->`, `<!--/&-->`.
Data cannot write one: every `<` and `>` of text and attribute values is
escaped, so `<!--$-->` in a string arrives as `&lt;!--$--&gt;`. The two raw
channels are `dangerouslySetInnerHTML` (the app's own decision; a forged
marker there confuses hydration of that subtree with either renderer) and the
static strings of the transform, which come from the app's source and not from
data.

A failed Suspense boundary writes `<template data-dgst="...">` with the digest
`onError` returned, escaped; in production no message or stack of the error
is written (the boot check asserts exactly this: it is what tells React's
development build from the production one).

Held by: `escape-fuzz` atoms `-->`, `<!--`; `engine-diff` (boundaries in all
four states, digests); `boot.test.ts` (the failing boundary of the canary).

### Streaming: the instruction scripts and the nonce

A page with a Suspense boundary that completes later is streamed as React
streams it: the completed content in a hidden `<div id="S:n">`, then
`<script>$RC("B:n","S:n")</script>`; a failed one as `$RX("B:n", digest…)`.

- The two functions are **React's own text**, read from the installed
  `react-dom` by `scripts/extract-ssr-instructions.ts` into
  `instructions.generated.js`, with the version and a hash. `boot.test.ts`
  re-extracts and compares, so a `react-dom` whose scripts changed fails the
  tests before it ships.
- Their arguments are ids the renderer numbers itself (`B:` + hex) prefixed
  with `identifierPrefix`. borgo passes none; an app-chosen prefix is written
  unescaped into an attribute and a script, as in React.
- The digest argument of `$RX` goes through `JSON.stringify` with `<`,
  U+2028 and U+2029 as `\u` escapes.
- The nonce is borgo's per-request CSP nonce. It is written
  `<script nonce="…">` escaped with the HTML table, on every instruction
  script. An inline script without it would be blocked by the page's CSP;
  `e2e/csp.e2e.ts` runs under the app's real policy with the renderer on.

Held by: `engine-diff` (10 streamed cases compared with
`renderToReadableStream`), `renderer-pages.e2e.ts` (`/slow` of the example,
every mode against `react-dom/server`), `ssr-string-hydrate.e2e.ts` (hydration
in Chromium with React's development build: zero warnings).

### `useId`

Derived from the tree position with React's algorithm, so the ids match what
`hydrateRoot` computes. Not secret, not random, not from data.

### Server pages (`BORGO_ENGINE=2`): what of the layered mode is reachable

`engine.js` has a second mode, *layers*: a server tree with client roots in
it. `borgo start` reaches **one form of it, and only with `BORGO_ENGINE=2`**
on a build made with the same variable: for a page that exports
`hydrate = false`, `server.ts` passes `layers: { ref, plain: true }`, where
`ref` recognises exactly one component, `IslandScope`, which `server.ts`
itself puts inside each `<Island>` marker. In that form:

- **Nothing new is written from data.** The marker is still `<Island>`'s own
  `<div data-borgo-island data-borgo-props data-borgo-client>` (1.x), an
  ordinary element whose attributes go through the ordinary attribute
  escaping. The one new attribute, `data-borgo-iid`, is `React.useId()` with
  everything outside `[A-Za-z0-9]` removed: a position in the tree, not data.
  The same value is the `prefix` under which the island's ids are written.
- **No boundary comment and no serialised props are emitted** (`req.plain`
  returns from `renderBoundary` before any of that code).
- **The server layer omits React's text separators** (`<!-- -->`), since no
  React reads that markup. Text is escaped by the same function as anywhere
  else. This is the one place where the bytes differ from
  `react-dom/server`'s by design; `e2e/server-pages.e2e.ts` compares the two
  documents with separators, ids and the scope attribute set aside.
- **The browser side** is one generated line: `hydrateRoot(el, tree,
  { identifierPrefix: el.getAttribute("data-borgo-iid") ?? "" })`. An
  attacker who can already write attributes into the document can choose an
  id prefix, which gives nothing that writing attributes did not.
- **`cache(fn)`** memoises per request, in a map on the request object, found
  after an `await` through `AsyncLocalStorage`. The key is the argument for
  one primitive (`typeof` + value) and `JSON.stringify(args)` otherwise, so
  two different arguments that serialise alike (`{}` and `new Map()`, `{a:
  undefined}` and `{}`) share an entry **within one request**. Nothing is
  shared between requests. An app that passes non-JSON arguments to a cached
  function can get the wrong one of its own values back; it cannot get
  another visitor's.

Held by: `e2e/server-pages.e2e.ts` (9 tests: documents against
`react-dom/server`'s, ids served equal to ids hooked in the browser and
unique, no console message, async components, `cache()` once per request, an
island inside an island, a hydrated page untouched), `cache.test.ts`,
`layers-fuzz` for the engine's side.

### Boundary props (the rest of the layered mode: not reachable)

The other form of *layers* — **not reachable from `borgo start` in this
release** (nothing passes `layers` without `plain`) — announces each client
boundary by a comment `<!--~b<module>[#n][:<props>]-->` and carries its props
in that comment as JSON.
When it is turned on this is the one place where **data is written inside a
comment**, so the encoding is the whole defence:

- props are `JSON.stringify`'d, then `` ` `` `&` `'` `<` `>` U+2028 U+2029 and
  every `--` are replaced by `\uXXXX` escapes (`--` as `-\u002d`), then `"`
  becomes `` ` ``. Nothing left can close a comment (`-->`, `--!>`), open a
  tag, or end an attribute.
- a prop key is written without `JSON.stringify` only when it matches
  `^[\w-]+$` and has no `--`; a string value only when it matches
  `^[\w .,:;\/@#()+=-]*$`, has no `--` and does not start with `$`.
- strings starting with `$` are reserved for references (`$s<k>` a server
  child, `$u` undefined); a data string that starts with `$` takes the slow
  path, which escapes it so that it decodes to itself and not to a reference.
- functions, symbols, class instances as props are not serialised: the page
  is refused.

Held by: `layers-fuzz` (2 × 3,000 trees with hostile strings — `-->`,
`<!--~/-->`, `<!--~b0-->`, `$s0`, `` ` ``, U+2028 — in text and props:
the document with its markers removed by their exact grammar equals React's
document; every boundary's props decode to the values passed; the bytes
inside a boundary equal `react-dom/server`'s for that component).

## Where it is not React's code path

Four places where the renderer decides something React does not, each with
its guard.

1. **The boot check** (`index.ts`). The renderer is on only for a React in
   `PINNED_REACT`, with the internals shape it reads, and after a canary tree
   came out byte-identical from both renderers. Any "no" leaves it off for
   the process, logged once. It fails closed to React.
2. **The per-route fallback.** An element type, hook or prop the renderer
   does not implement throws `Unsupported` before any byte is sent; the page
   is rendered by `react-dom/server` and the route is not tried again. An
   error that is not `Unsupported` propagates as the same error
   `react-dom/server` would have thrown for the app's bug.
3. **The static-segment transform.** It turns host JSX into strings at load
   time, so its mistake would be a wrong byte on every request. Its rule is
   positional and conservative (see the head of the visitor in
   `transform.js`): only what a function the file shows to be a component
   returns, through host elements and React's own wrappers; anything a
   component could read — an element under a component's tag, in a variable,
   an argument, a prop, an object, a closure, returned by a helper — stays
   JSX. Static strings are produced by the renderer's own escaping functions
   at transform time; dynamic holes are escaped at render time by the same
   code as an untransformed element. A file it cannot parse, or throws on, is
   loaded as written. Off unless `BORGO_SSR_STATIC=1`.
4. **The warm-up.** The renderer is loaded by the first request, behind it:
   that page and those arriving until the boot check has finished are
   rendered by `react-dom/server`. No request is ever rendered by a renderer
   that has not passed the check.

## What each test covers

| Test | Compares | Count (`BORGO_SSR_FULL=1`) |
| --- | --- | --- |
| `engine-diff.test.ts` | a hand-written corpus (every hook, element kind, form control, boundary state) against `react-dom/server`, as written and through the transform in both of its modes | 57 cases |
| `escape-fuzz.test.ts` | hostile strings in text, attribute names and values, URLs, style, script, style, textarea, select — bytes against `react-dom/server`, and a parsed-tree check for injected nodes; both escape implementations | 40,000 trees |
| `transform-fuzz.test.ts` | generated modules: components returning JSX among components that clone, filter, count, map and inspect their children and props, helpers, held elements, contexts — the module as written by `react-dom/server` against the transformed module by the renderer and by `react-dom/server` | 3 × 6,000 components |
| `layers-fuzz.test.ts` | the layered mode's markers and prop codec | 2 × 3,000 trees |
| `cache.test.ts` | `cache()` calls through without the renderer and through the renderer's once it is there | 3 tests |
| `e2e/server-pages.e2e.ts` | `BORGO_ENGINE=2`: documents against `react-dom/server`'s, island ids in Chromium, `cache()`, async components | 9 tests |
| `boot.test.ts` | pinned/unpinned React, a canary that differs, a missing parser, a file the transform throws on, the lazy boot, the transform's cache (hit, stale, missing, filled after the boot), the switches, the extracted scripts | 15 tests |
| `libraries.test.ts` | sonner, Radix, react-aria-components, swr, react-hook-form, zustand, jotai rendered by both (when installed) | 6 |
| `e2e/ssr-string-hydrate.e2e.ts` | the corpus hydrated in Chromium by React's development build: no warning, no recoverable error | 56 cases |
| `e2e/renderer-pages.e2e.ts` | every document of the example app from three servers (`react-dom/server`, the renderer, the renderer with the transform) | 38 paths |
| CI `react-release` (scheduled) | all of the above on React `latest`, `next`, `canary` | — |
| CI `renderer-musl` | the parser's musl build loads; the transform's tests on alpine | — |

## What is not covered

- **The claim is relative to React, not absolute.** Every test compares with
  `react-dom/server`. A hole React has, the renderer has, on purpose. Nothing
  here audits React's own escaping.
- **One React version.** Equality is established for 19.3.1. Another version
  turns the renderer off (the pin), so the risk is not a silent difference
  but a stale pin: adding a version to `PINNED_REACT` is a security-relevant
  change, to be made only on a green `react-release` run.
- **Generated inputs are finite and shaped by their generators.** The escape
  fuzzer draws from a fixed list of atoms; it does not mutate at the byte
  level, has no coverage guidance, and generates one tree shape. Encodings it
  never produces: lone surrogates in attribute *names*, strings above a few
  dozen characters, NUL inside tag-like text beyond the listed atoms.
- **The parsed-tree check is HTMLRewriter's parser**, not a browser's. A
  difference between the two parsers (foreign content, `<noscript>` with
  scripting on, `<plaintext>`, `<select>` content model changes) is not
  explored. Byte equality with React is the stronger check and covers these
  only as far as React's output is itself safe.
- **Raw-text and RCDATA elements beyond script/style/textarea/title**:
  `<xmp>`, `<iframe>`, `<noembed>`, `<noframes>`, `<plaintext>` children are
  escaped like any text (as React does) and are compared on the corpus only
  for `<iframe>` and `<noscript>`; a browser treats their content as raw text.
  Same as React; not separately tested.
- **The transform's component rule rests on one assumption it cannot see**:
  that no other module calls an exported, capitalised function as a plain
  function and then reads, clones or filters the elements it returns. Inside
  the file such a use disqualifies the function; across files it is not
  detected. The consequence would be a wrong page (a prop a wrapper merges
  missing on the server, a hydration mismatch), not an escape of data: the
  strings involved are the app's static source.
- **The transform trusts name identity where it says so**: `Suspense`,
  `Fragment`, `StrictMode`, `Profiler` imported from `"react"` and a context
  made in the file with `createContext` are taken to render their children
  unread. A name bound twice in the file is trusted for nothing, but a
  `"react"` aliased by the bundler config to another package is not detected.
- **`.borgo/ssr-segments.json` is executable.** It is module source the
  render process evaluates, keyed by content hashes but not signed. Whoever
  can write `.borgo/` can already replace the build output and the client
  bundles; the cache adds a file to that set, not a new capability. A
  read-only `.borgo/` is supported (the cache is then not written).
- **`BORGO_SSR_STATS`** writes JSON to an operator-chosen path prefix, with
  route file names and fallback reasons (which can quote an element type
  name). Not meant for production; nothing stops it there.
- **Denial of service.** Rendering is synchronous per page, as React's is per
  task. A deep or huge tree from data (a comment thread nested 10,000 deep)
  recurses on the JavaScript stack: React's renderer throws a stack overflow
  at some depth too, at a different depth. The corpus tests depth 200 only.
  No test measures worst-case time or memory against hostile data sizes.
- **Timing of streamed boundaries** under back-pressure, client aborts in the
  middle of a stream, and errors thrown after the shell was sent are compared
  with React on the corpus cases only (10 streamed cases), not fuzzed.
- **Server pages are tested on one fixture.** `e2e/fixtures/server-pages`
  has three pages and three islands; the escape fuzzer does not run in the
  server layer (no separators), where the claim "same bytes as React" is
  weakened to "same bytes with separators removed". The text escaping is the
  same function, which is an argument and not a test.
- **`cache()` across concurrent requests** rests on `AsyncLocalStorage`
  carrying the request across every `await` of an async component. A library
  that breaks async context (a callback API wrapped by hand in a promise
  resolved from another request's tick) would make the lookup miss — a call
  through, not a wrong hit, since a missing store means no cache. Not tested
  under concurrency beyond the corpus.
- **The comment-carried form of the layered mode** has its fuzzer and no
  browser-side review here: the
  code that *reads* the markers and decodes the props in the browser is not
  part of this release, and its decoder would need its own review (a decoder
  that `eval`s or that trusts `$`-references from attacker-controlled HTML
  would undo the encoder's care).
- **Third-party libraries** are compared on a small set when installed
  locally; CI does not install them.
- **The `oxc-parser` native binding** runs in the render process at boot
  (and in `borgo build`) over the app's own source only, never over request
  data. It was vetted as a dependency (licence, provenance, no install
  scripts); its memory safety is its own.
