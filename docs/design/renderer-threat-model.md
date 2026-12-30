# The page renderer: what reaches it, and what holds

Written for a security review of `packages/borgo/src/ssr-string/`. It says
what input reaches borgo's own page renderer, what the renderer does with each
kind, which test or fuzzer holds each claim, and — at the end, and not shorter
than the rest — what nothing holds.

The renderer writes the HTML of a page in the render process, in place of
`react-dom/server`, and hands the pages it does not implement back to it. One
aim carries everything else: **for the same element tree it writes the bytes
`react-dom/server` 19.3.1 writes**, so that whatever was safe to render with
React is as safe here, and whatever was unsafe with React is unsafe here in the
same way.

That sentence is an aim and a test oracle, not a property the code has by
construction. The renderer is a second implementation: it walks props with its
own loops, recognises its own element types, schedules its own retries and
keeps its own state between slices of work. Each of those is a place where it
can differ from React on an input no test draws — and an independent review
found such inputs: props that are inherited rather than own, a marker read
from a property, the state of a suspended `use()`. They are listed, with the
test that now holds each, under
["Differences from React found by review"](#differences-from-react-found-by-review-and-how-each-is-now-tested).
What can be said is narrower than "the same bytes": **on every input the
differential tests generate, the bytes are the same, and the places where the
renderer runs code of its own are listed under
["Where it is not React's code path"](#where-it-is-not-reacts-code-path)**.

## The rule every binding follows

Three reviews found the same class of fault by three roads (texts counted
beside a slot; bytes read back; slots numbered on from the one before). The
class: **a binding between a place in the document and a record that is made
by counting or by order**, which a browser's parser, or markup a visitor
wrote, can shift. So the rule, which stands before everything below:

> **Every binding between a DOM node and a record is explicit and checked.
> It is carried by the node itself — the kind, the number and the render's
> token in a comment — and never inferred from position, count or order. A
> place that cannot prove its binding is not bound: it is kept, or left as
> the server wrote it. Failing to bind one place never changes what another
> is bound to.**

What it means in the document: every comment of the renderer says its kind,
its number and the token, the one that closes too (`<!--~s12.<token>-->` …
`<!--~/s12.<token>-->`). A pair is the two comments that say the same and
stand under one parent, the opening one first. There is no comment without a
number, no slot that ends "where its element ends", no number that is "one
more than the slot before". A parser that ends an element early, or raw HTML
with a tag too many, moves a comment and so parts its pair, and can do
nothing else: the client component that pair is, or is a child of, is left
as it stands, every node of it where the parser put it, with every client
component that stands in it, and each is said. A client component whose own
pair is whole, and which stands in nothing that was left, is drawn where it
stands, whatever was parted before it.

**A guard may fail closed, never open** (note 54, R4-2). A client component
is never drawn without the ones that stood around it. What they gave it may
be a context that says "read only", or an error boundary, and nothing in the
runtime can know that it did not matter. So there is one React tree, and a
client component that has lost its place in it has no code: its markup
stays, it is said, and no button of it does anything. (Until the fourth
review such a one was drawn by a root of its own, with the default of every
context: in rows that are links, one visitor's comment holding `<a href>`
made the read-only view of every row after it an admin's.)

Where each binding of the browser's half stands under the rule:

| binding | made by | checked by |
| --- | --- | --- |
| a client component to its record | the number in its opening comment, `self.__b[n]`, an own entry of a list | token on both comments; the closing comment says the same kind and number and stands under the same parent |
| a server child (slot) to its place in a record | the number in its opening comment; the record names the same number | the same pair check; a slot that is parted leaves the client component it is a child of |
| a slot the server did not see drawn, a Suspense's fallback | the template's own tag: `<template data-b=~l<k>.<token>>`, `~f<n>` for a fallback | the kind, the number and the token of its tag are, whole, those of the comment before it. To stand after the comment proves nothing: a template that says anything else, or nothing, is not taken, and it is said |
| whether what a template holds is an element of SVG's or MathML's | the same tag: `data-b=~l<k>.<token>+` | the server wrote it, by the names of the page's own elements; the browser never works it out from the content |
| a Suspense or StrictMode of the server, the page's holder | the number in its opening comment | the pair check (a holder that lost its closer still draws what stands in it, and removes nothing) |
| where a client component is drawn in React's tree (`useId`) | borgo's renderer: its own number, a place no other number has; react-dom/server: the path in its record, and before it the holder it is counted from (`s5:3.1`) | it is placed only in the holder its record says, and only where its lists agree with those of what is placed already. Otherwise it is left, and said: no other's place, length of list or id changes |
| which holder draws a client component (the slot, StrictMode or page it stands in: React context) | the innermost pair of comments it stands between | that pair is whole; where it is not, every client component that stood in it is left with it, and said |
| a text or number written beside a slot | the node that follows | its content is the text that was written (as a parser reads it), or the slot is kept |
| an element written beside a slot | the node that follows | its tag is the one written, none is left over at the end, or the slot is kept |
| an attribute an element's node says (`class`, `id`, `title`, `lang`, `dir`, `role`, `data-*`, `aria-*`) | read off the node that was bound above, by name | the closed list of names; never a handler, a URL, a component |
| a key mark, `[13, key]`, `[2]` with no number (the row before, the slot after the previous element's) | counted **inside one record** | the record is one JSON value in the server's script: no parser and no markup reaches between its entries |
| a client component drawn among built elements | its own comment among the nodes (`$l` of that comment) | the pair check |
| a late part of a stream to its place | React's own instructions and ids | React's. The document is read once, when all of it has arrived and React's queue of parts still to be put in place (`$RB`) is empty: see "A part that comes late" |
| a copy of server children drawn in a second place to its records | the comment each comment of the copy was copied from | a map from node to node, made while copying. Nothing of a copy is read: a comment that says the right words and was not in the document when it was read is nobody's |

A table needs one more check, because there a parser moves nodes without
moving a comment: the comments of a pair stay in the `<table>` and the
elements between them are put before it. Hydrated, such a pair would find
nothing and the component would be drawn anew, its server copy left before
the table without its code. So a pair directly in `table`, `tbody`,
`thead`, `tfoot` or `tr` with no element and no text between is drawn only
where the server says it wrote none (the closing comment's kind is `e`);
otherwise it is left, and said.

**What waits.** Two things are rendered only for the browser to show later:
children a client component did not draw (`~l`) and the fallback of a server
Suspense that is not shown (`~f`). Each stands in a `<template>` at the end
of the document, and the template says in its own tag whose it is: kind,
number, token. That tag is what binds it, not that it stands after the
comment; one that says another number, another token or nothing is left,
said once, and the rest of the page is alive. Its content is not in the page
until a client component shows it: no script in it runs, no image in it
loads.

It is rendered in one place in each renderer - `renderWaits` in `engine.js`,
`apart` in `boundaries-react.ts` - when the rest of the document is
finished, and four rules hold there and nowhere else (note 54):

1. *What is drawn is what the finished document holds.* Every segment of the
   document has the numbers of the markers it wrote; the segments that are
   sent say them. What was drawn in a Suspense that then failed, in an
   attempt that was abandoned, in a fallback that was replaced, is not
   drawn: it waits, and is sent (R4-4). A record whose number is not in the
   document is blanked.
2. *What is guarded is not there.* `<OnlyIfDrawn>` asks, when it is
   rendered, whether what is being rendered waits: one flag, set by that one
   place and kept by every task that is taken up again under it, on
   react-dom/server's side a context (R4-3, R4-9). The callers that write
   waiting content are two, the undrawn child and the fallback; a retried
   attempt, a lazy component, a lazy or a context given as a node are
   rendered under one of the two and carry it.
3. *Its error is its own.* A child that throws there is told to the page's
   `onError` and sent as an empty template that says `!`. The page is
   served. The component that shows the child gets an error, as from React,
   which its error boundary catches; it says where to look and nothing of
   the server's message (R4-5).
4. *No markup the app wrote is in a template.* An element with
   `dangerouslySetInnerHTML`, a `<style>` with a text and every `<script>`,
   a text or a `src` or nothing in it, is a record - its tag and its props -
   with two comments where it stands, and React makes it when and where it
   is shown (`drawing.js`, `bare`; R4-7). One string is several documents:
   what a sanitiser that reads HTML takes for the text of a `<style>` is an
   `<img onerror>` where a parser reads SVG, and out of a template it would
   be moved into the page as it is. Now the string goes through the parser
   once, in the element it is for, as in plain React. And no string can end
   a template and spill what follows. A script React makes does not run;
   one moved out of a template would have (R5-4).

A client component among what waits is not rendered on the server: its
record is sent, and the browser draws it anew, as it always did.

A template is read as HTML, so elements of SVG's or MathML's are written in
one `<svg>` or `<math>` inside it; a `+` after the token says so, and the
runtime takes that one wrapper off. Which it is, the server decides
(`drawing.js`), from the names of elements: those the page's components
wrote; where only components stand there, the first element they drew, at
the top; or else the elements described around the children, or the place of
the client component. Never a text or an attribute, so no visitor's data
decides it. The guess is held against the truth when the children are shown:
the runtime's own marker there is made by React, in the namespace React
knows the place to be of. Where the server took them for a drawing's and
they are shown somewhere else, no client component and no raw HTML among
them is made, and that is said; where it took them for HTML's and they are
shown in a drawing, the client components among them are made of its
namespace. **What is not known:** server children whose only names are ones both
languages have (`a`, `title`, `style`, `script`), given to a client
component that draws the `<svg>` itself, are made of HTML's elements: they
are in the document and are not seen. The runtime says it, once for each
slot, with what to do: write the `<svg>` in the server component. It is a
fault of drawing, not of binding. The client components among them are made
again, once, as elements of the drawing, so their effects run, are cleaned
up and run again there. They are not held back until the place is known:
the component that shows them may measure them in the layout of the same
commit, and would measure nothing (`shared-*`, `measured-*`).

Tests: `undrawn-*`, `reshown-*`, `fallback-in-*`, `stray-*`, `parted-*`,
`guarded-*`, `held-*`, `lost-*`, `throws-*` and `forged-copy` of the
comparison pages, both renderers; the pages `ns-*` (96 of them made of their
number: what stands around the component, what it draws, what it is given,
the string), whose oracle is plain React: nothing is an element that is a
text there; `test/boundaries-dom.test.ts` ("a template that says another
number, another token or nothing is not taken…").

**A part that comes late** (note 54, R4-1). React's stream puts a late part
at the end of the document and a script moves it into its place: not at
once, but with the next frame, or up to 300 ms after the first paint, or in
a view transition. The page's entry runs when the document has arrived,
which can be before that. Read then, the part stood where nothing of it is
bound, and everything in it was left. So the runtime first has what is
queued put in place, by React's own instruction on React's own queue
(`$RV($RB)`, which is what the timer would have called), and where that
instruction itself defers - a view transition - waits for the queue to be
empty, watching the document and no clock. Its own transition is not cut
short: the parts are in place before the animation begins. One that began
before the entry ran is waited for until it has moved its parts, which are
in no list any more; one that ours stands behind is told to skip, since an
app's animation may never end and React starts ours when it has (R5-2).
Firefox moves the parts of one that began before the document had arrived
about half a second after it began (measured, 28/12: the page has its code
0.4 s after `DOMContentLoaded` there, 15 ms after in Chromium). The
names `$RC`, `$RB` and `$RV` are React's own and no promise of React's:
`test/react-reveal.test.ts` runs the scripts of the react-dom that is
installed and fails when a name or its shape changes, and a page that finds
others at run time says so loudly and goes on. A component of the shell is not
later for it than it was: the entry is a module, and waited for the end of
the document before. Tests: `stream-*` (parts at 20, 160, 400 and 1,500 ms,
two in both orders and together, one in another, one that fails, one that
fails after a piece of it was sent), both renderers.

**How deep** (notes 54 and 58, R4-6, R5-3, R5-6). Client components stand in
one another as deep as the data does: a thread of replies. The runtime reads
the document with loops, but React goes down its tree by recursion in every
commit, in every browser, and past the end of the stack no component of the
page runs. The least stack is Chromium's: it held 360 to 430 of the least
component there is, 300 in development, and fewer than 200 of one made of
six functions or of a few contexts. The limit counts components and the
stack counts all they are made of, so it is 100 client components in one
another, in production and in development (`DEEPEST`, `boundaries.ts`), and
the rest is their room: a margin, and no proof. The hundred and first and
all below are left with the server's markup and without their code; each is
said, with what to do - a flat list with the depth as a number, or the whole
thread as one client component - and the page is alive. **Plain React has
code for more than these**, and that is the price.

The server counts, because it alone sees every one: a client component that
a server component without a hook drew among another's children is written
in that one's record and has no marker of its own. One that is too deep is
a boundary of its own whose record says so (2 in its sixth value), and the
runtime leaves what says it. A record is the server's; a number of a
visitor's decides only how many there are.

On the server both renderers go down by recursion too, and both answered 500
to a thread of 300 made of a few functions each. After every twenty client
components the next is a task of its own, from the bottom of the stack: a
thread of 900 is served by both. What stands in one another and is no
client component is bounded as in plain React.

Tests: `thread-*` and `fat-*`, 99 and 100 held to plain React, 300 and 500
to what is said here; `test/boundaries-react.test.ts` ("client components in
one another, as deep as the data"), 600 on both renderers, described and
each a slot.

Tests: the comparison pages `bindx-*` (a visitor's HTML holding a link, a
button, a form, a list item, a paragraph, table parts, a select, an option,
a heading, the row's own tag again, tags left open, end tags too many —
inside a client component inside a row of each such tag, followed by more
rows and by a separate client component that reads its children's props;
and raw HTML left open or closed too often, among server children and in
the page's own markup), on both renderers; `test/boundaries-dom.test.ts`
("a slot comment with no number is no marker…", "both comments of two rows
exchanged, as only a script can…", "the account and boot never throw…").

**What the rule costs.** A slot is two comments with its number where it
was one, or two without. On 500 rows of one slot each the document grows by
about 4 B gzip a row, and such a page is now larger than the same page
hydrated whole from props (`rows-seq` 4,445 B against 3,812; 500 rows that
are links with their own URL 6,828 B against 4,753, where it was 4,513;
figures in the study note). The numbers are written in decimal: in base 36
the same document measured 262 B larger, since the digits of a row's number
are often in the row already. The rule is not traded for those bytes.

## The pieces

| File | What it is | Runs |
| --- | --- | --- |
| `engine.js` | the renderer: elements in, HTML string (or shell + stream) out | render process, per request |
| `index.ts` | the boot check, the per-route fallback, the transform's loader and cache | render process |
| `transform.js` | the static-segment transform: app `.tsx`/`.jsx` source in, module source out | render process at boot, `borgo build` |
| `drawing.js` | what children written apart are elements of (HTML, SVG, MathML), and what their `<template>` says | render process, per request |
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
| Environment (`BORGO_SSR`, `BORGO_SSR_STATIC`, `BORGO_ENGINE`, `BORGO_SSR_STATS`), `--intarsio`, `"borgo"` in `package.json`, `.borgo/engine.json` | the operator and whoever writes the build | which renderer and which of its modes; a file path written to. Never a request: the choice is made before the server listens. `.borgo/engine.json` is read as data, with a closed list of keys and values, and anything else in it stops the start (`BORGO_E2007`); it is outside `public/`, so no browser is served it |

## Input by input

### Text children

Strings and numbers between tags. Escaped with the five-character table of
React (`"` `'` `&` `<` `>` to `&quot;` `&#x27;` `&amp;` `&lt;` `&gt;`), by
`Bun.escapeHTML` when Bun has it and by `escapeHtml` in `engine.js` otherwise.
Two adjacent text nodes get React's `<!-- -->` between them. Text inside
`<textarea>`, `<title>`, `<option>` is escaped the same way. Booleans, `null`,
`undefined` write nothing; an object as a child throws React's own error,
in `react-dom/server`'s words (`Objects are not valid as a React child
(found: object with keys {x}). …`) — a page error with either renderer, not a
refusal: see "The second review" below.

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

**Which props are read at all.** React writes a host element's *own* props
(`hasOwnProperty` on every loop of `ReactFizzConfigDOM`), and so does the
renderer since the review: every `for … in` over props, a `style` object, the
attributes of a preload and the props of the layered mode asks
`hasOwnProperty`. It matters because props can inherit without any pollution
of a prototype: `jsx(type, config)` uses `config` itself as props when there
is no key and copies it by assignment when there is one, so
`<div {...JSON.parse(row)} />` with a `"__proto__"` key in `row` reaches a
renderer as props whose prototype is attacker-chosen. The table of every read,
own or inherited, in React and in the renderer, is under
["Own and inherited props"](#own-and-inherited-props).

**A hardening that is proposed, not made.** Both things above could be
refused by the renderer at no cost to a page that does not do them: an `on*`
attribute with a string value on a custom element, and an attribute whose
lower-cased name is `formaction`, `action`, `href`, `src` or `xlink:href`
with a `javascript:` value (React replaces the URL only under the camel-cased
names it knows). It is not done in 2.0, for three reasons that a decision
should weigh:

- it would protect only what the renderer writes. `BORGO_SSR=react`, a page handed back, and — above all — every render in
  the browser go through React, which sets the same attribute with
  `setAttribute`. A filter on one of five paths is a difference between
  paths, not a defence;
- the bytes would differ from `react-dom/server`'s for those inputs, and the
  differential tests would need an exception exactly where the input is
  hostile;
- apps it would change: one that writes inline handlers as strings on its own
  custom elements (`<my-menu onclick="…">`, usual with web components that
  are not React's), and one that spreads attribute maps from a CMS that carry
  lower-case `formaction`.

The proposal, for a decision: (a) under `borgo dev`, a warning in the overlay
when a spread adds an `on*` string to a custom element or a `javascript:` URL
under a lower-case name — it costs production nothing and names the file; (b)
an opt-in switch that makes the renderer **refuse the page** (hand it to
nobody, answer 500 with a code) rather than drop the attribute, so that the
behaviour cannot differ silently between paths. Neither changes a byte of a
page that is rendered today.

The table that remembers how each prop name is written is bounded, so that
spreading unbounded visitor-chosen keys cannot grow the process: it stops at
4,096 names and keeps only names of 64 characters or fewer — as do the table
of `style` property names and the one of prop names of the layered mode. A
longer name is worked out each time it is met, and written the same.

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

- **No data is written in the marker.** It is `<div data-borgo-island
  data-borgo-iid data-borgo-key>`, an ordinary element whose attributes go
  through the ordinary attribute escaping: the island's name, a position in
  the tree (`React.useId()` with everything outside `[A-Za-z0-9]` removed; a
  number, `i0`, under `react-dom/server`), and the key of the document,
  random and made for each render. The id is the `prefix` under which the
  island's ids are written. A place is not an island: a skeleton and the
  content it stands for have one place, and so have the children two client
  components show later. So the second island drawn in a place has the number
  of its drawing too (`R1N1`), and an id is one island's, sent or thrown away.
  If two rows of one id came all the same, neither would be written, and the
  server's log would say it.
- **Name, `client` and props are said once, in the table** at the end of the
  body, `<script type="application/json" data-borgo-islands=KEY>`: JSON with
  every `<`, U+2028 and U+2029 escaped, so no value ends the element. Its
  rows are those of the markers that are in the bytes sent: an island drawn
  and thrown away is told to nobody. The entry's own tag, after it, says the
  key again; two keys, or two tables of the key, are none.
- **So markup cannot mount an island.** In 1.x a `<div data-borgo-island
  data-borgo-props>` in sanitised markup that keeps `data-*` mounted any
  island of the app with props of its author's choice. A marker now needs the
  key and an id with a row, and gets the page's props whatever it says. Who
  can read the key can at most keep an island from starting, by a second
  marker of its id. In a copy that is kept and served to many (`revalidate`)
  and in a file of `borgo export` the key is the same for all of them, and
  stays: what a stranger writes after reading it comes in the next render,
  with another key, but **a script of the page's that inserts stored markup
  before the islands' entry runs**, with that key and an id in it, leaves
  those islands as they were drawn, without their events. It mounts nothing
  and sees nothing; after the entry has run it has no effect. A sanitiser
  that drops `data-*` closes it, as does inserting after `load`.
  `Object.hasOwn` reads the rows and the islands, so a prototype's names are
  none.
- **A kept page with live parts has one key and one table for each visitor**:
  the key and the rows of the copy, which are what was drawn for all, and the
  rows of the parts that were drawn for this one. The copy's key is known to
  whoever read the page, so a part is not drawn with it: a text in the part
  that said it, with the id of an island that was thrown away, would pass for
  that island's marker, and its props would be written. The part has a random
  key of its own, its bytes are searched for that one, and only then is it
  replaced by the copy's. The copy's key is taken out of what the part says
  itself (`unsaid`): of its markup, and of the props of its islands, which one
  of them may write as markup (`{@html}`); as the key is written, and with
  character references for its digits, which a parser of HTML reads as them.
  So markup that is stored, and drawn as it was stored, cannot name an island
  of the page. **What is left**: a component that decodes the text itself -
  from base64, from an address, out of two props - can still put the key back
  into markup it writes raw, on the server or in the browser. A second marker
  with an island's id and the page's key leaves that island as it was drawn,
  without its events, for whoever is shown that text. It is the island's
  liveness and nothing else: the rows of what was thrown away are in no page
  with that key, so no data is told, and nothing of a stranger's is mounted.
  (A new key at each answer of the front would close it, at the price of
  writing the kept, compressed copies anew for everybody.) In a kept component
  a random word stands for the key in the same way, and each page puts its own
  there.
- **A part of an answer to a navigation is drawn under a token of its own.** In
  an answer an island is known by its id alone, for only borgo's own lines say
  one, as an attribute of an element: a text, and markup of a stranger's
  (`dangerouslySetInnerHTML`), are strings in it. What is left is an element
  that is given attributes a stranger wrote, `data-*` among them, as a parser
  that makes elements of stored markup does. The ids begin with the answer's
  token, which is random; in a kept answer everybody can read it, and the ids of
  a part would follow from it. So a part is drawn under a token nobody knows,
  its lines are searched for the islands they hold, the answer's token is taken
  out of them as the key is above, and then its own is replaced by the answer's.
- **A page that is written to a file has the key its bytes make**: 32 hex
  digits of the SHA-256 of the document with the key left blank, so two
  exports of one site are the same files; and the token of its boundaries'
  comments is made in the same way (32 digits there, 8 characters in a page
  that is served). While it is drawn the key is random
  as for any page, and that word is what is replaced: with one known before,
  a text of a stranger's could hold it and be given the key. To write the key
  a stranger would need a text that holds the hash of the page it is in, 128
  bits.
- **A page that hydrates whole has no table and loads no islands' entry.**
  React mounts its islands from the page's own tree. If markup brings the
  entry in (it needs a script tag for that), `__BORGO_ROUTE__` is there and
  the entry reads no table.
- **No boundary comment and no serialised props are emitted** (`req.plain`
  returns from `renderBoundary` before any of that code).
- **The server layer omits React's text separators** (`<!-- -->`), since no
  React reads that markup. Text is escaped by the same function as anywhere
  else. This is the one place where the bytes differ from
  `react-dom/server`'s by design; `e2e/server-pages.e2e.ts` compares the two
  documents with separators, ids and the scope attribute set aside.
- **The browser side** is one generated line: `hydrateRoot(el, tree,
  { identifierPrefix: el.getAttribute("data-borgo-iid") })`, with no prefix for
  the ids that are numbers. An
  id with no row, or without the page's key, is not read.
- **`cache(fn)`** memoises per request, in a map on the request object, found
  after an `await` through `AsyncLocalStorage`. Keys are React's: an argument
  that is an object or a function is its identity (a `WeakMap` per argument
  position), any other its value as a `Map` compares it (`1` is not `"1"`,
  `NaN` is `NaN`, `0` is `-0`, `undefined` is not `null`); `f()` and
  `f(undefined)` are two keys; a throw is remembered and thrown again.
  Nothing is serialised. (Until the review the key was
  `JSON.stringify(args)`, and two objects that print alike were one key:
  `perms(new User(1))` and `perms(new User(2))`, with private fields, gave the
  second caller the first one's answer **within one request**.) Two
  differences from React's `cache`: `this` is passed on and is part of the
  key, where React calls with `null`; and the store is one page render of
  this renderer, where React's is one RSC request — with `react-dom/server`
  (dev, `BORGO_SSR=react`, a page handed back) `cache()` calls through.
  Nothing is shared between requests, and nothing outlives one: when a
  request ends, is abandoned or is cancelled, its store is let go, and a
  timer or a promise it left behind that calls a cached function later calls
  through.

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

### Server children the browser builds from the document's nodes

**The rule.** A server child is built as elements ONLY where the server wrote
a complete description of it; wherever it did not, the child is a *kept slot* —
markup React places and never reads, lossless when drawn. Never is anything
built from nodes alone beyond what the closed list below allows AND the page
could have lost nothing by it.

"Complete" has two forms, both decided on the server (`boundaries.ts`,
`describe`, *BUILT OR KEPT*): what the nodes do not say stands beside the slot
in the page's script (the *sidecar*), or nothing is written because the nodes
say all of it (tags, the listed attributes, texts). Kept are: what a server
component drew that only the renderer can call (it calls a hook, it is a
class), what a provider of the server's holds, what a `<Suspense>` holds below
the first level or after the first flush, a child with a handler or an element
in its own props, what stands in `<OnlyIfDrawn>`, and any slot whose nodes are
not what was written beside them when the page's entry reads them.

What the entry does, before any app code and after any other script or
extension: for every built slot it reads the slot's nodes
(`boundary-runtime.js`, `ofNode`, `level`, `every`) and makes React elements.

- **C1. The list of what a node may yield is closed.** A tag name — never
  `script`, `style`, `iframe`, `object`, `embed`, `base`, `meta`, `link`,
  `form` (`NEVER`): each of those exists as an element only if the server's
  script wrote it. The string value of `class`, `id`, `title`, `lang`, `dir`,
  `role`, `data-*`, `aria-*` (`FROM`). A text. Nothing else: no component, no
  function, no ref, no key, no `dangerouslySetInnerHTML`, no `href`, `src`,
  `srcdoc`, `action`, `formaction`, `style`, `on*`. Every other prop is the
  server's, from the script. *Held by:* `boundaries-dom.test.ts`, "made of
  nodes that something else changed before the entry ran" (eleven forged
  attributes on a node, a changed text, a changed `href`, changed inner HTML:
  the props are the listed ones and the server's, the types are tag names and
  the one recorded component).
- **C2. An unchanged document yields only what the server escaped**: a text or
  a listed attribute value. The builder never serialises to HTML; React
  creates what it later redraws with `createElement`, `setAttribute` and text
  nodes.
- **C3. What a changed document can do**: make a component receive, at boot
  and without ever looking, a text or a listed attribute value the server did
  not write, which React then owns. Whoever can change the document before the
  entry runs can run script already, or is an extension; the claim is that
  building gives them nothing they could not do directly. It gives them no
  element type, module reference, handler or URL-bearing attribute (C1).
- **C4. A shape that is not what was written fails closed, per slot**: one
  element more, one less, another tag, a `NEVER` tag among the nodes — nothing
  is paired with anything and the slot is kept (same test, seven changes).
  A record that cannot be read costs its own boundary.
- **C5. Unchanged**: the render's token on every marker, records looked up as
  own entries of a list, prototype keys refused in records.

**The marks that save bytes**, each a thing the record says so that it is not
written twice: a text mark and a number mark in the sidecar (`1`, `2`: "the
next node as it stands", "the next text is a number" — and the node's
content is held against what was written); key marks (the key follows the
one before it, or is the node's `id`, `data-key`, `data-id`); `[2]` in a
list (the slot after the previous element's); `[13, key]` (the row before,
under this key). All four count inside ONE record, which is one JSON value
of the server's script. Nothing of the document is found by counting: until
the third review a slot comment could go without its number ("one more than
the slot that ended last") and a slot that was all its element held went
without a closing comment — a link inside a link ended the element, the
slots after it were numbered on from the wrong place, and a separate client
component was handed another row's props (note 53, F-1). Both forms are
gone; see "The rule every binding follows". What remains of C3's bound: **a
script that rewrites both comments of two slots can hand a boundary another
slot's server-drawn nodes of the same page; it yields no element type,
module reference, handler or URL-bearing attribute the page did not send.**
A parser cannot: it moves comments, it does not rewrite them.
*No element type* — C1: tag names of the nodes that
are there, minus `NEVER`. *No module reference* — a component is made only of
a marker with the token whose number names a record of the page's script, and
of the entry's own table (tests "a forged pair of markers…", "a record that
names what the table does not hold…"). *No handler* — no path from a node or a
record to a function (records are JSON). *No URL-bearing attribute the page
did not send* — by a test (`boundaries-dom.test.ts`, "no URL the page did not
send is in what a client component is handed, whatever was done to the
document first"): the document is changed before the entry runs — an `href`
rewritten, an `href`, a handler, a `style` and a `srcset` added, a link added,
a link swapped for a form with an `action`, images swapped for an `iframe`, an
`object` and a `script`, the comments of rows exchanged or all given one
number — and every `href`, `src`, `action`, `formAction`, `style`, `srcSet`,
`data`, `poster`, `ping`, `srcDoc`, `dangerouslySetInnerHTML` and `on*` of
every element the component is then handed is one the record held, name and
value. They come only from the record; a node gives a tag, the listed
attributes and its texts.

**What renumbering gives, plainly.** The same test pins it: with the comments
of two rows exchanged, the link the server wrote for one row is handed with
the *text* of another row's link (`/r/751764` under "open 465938"). So is it
with no renumbering at all: a text is the node's by design (that is what keeps
the page's text out of the script), and whoever can move a comment can move
the text. What it takes: writing to the DOM before the entry runs, which is a
script running in the page or an extension. Raw HTML in data cannot do it: a
marker needs the render's token, the comment that closes one too, and a
comment without it is the app's own. Data alone could, once, and no longer
can — see "A text a parser does not leave as written" below. What it gains over what that position has already: nothing new. It
is not open-redirect class — the URL is one this page's server wrote, never
one of the attacker's choosing — and as phishing ("Cancel" over the URL of
"Delete") it is something that position does directly, on any page, by
setting `textContent`. What is particular to borgo is only that React then
draws the mispaired link again with its own hands when the children are drawn
anew; under React the same position rewrites the DOM after every render.
**Can the record bind a URL to its slot cheaply? No, and it would not help.**
The slot's number is the binding and it is in the document; a second binding
(a digest of the row's text beside the URL) would cost bytes on every link and
stop only an attacker who cannot also change the record — and one who scripts
the page changes `self.__b` before the entry reads it. The complete fix is to
write every text in the record, which is the page twice. Left as it is.

**A text a parser does not leave as written (security review A-1).** A text
that is only NUL characters has no node once the document is parsed. Written
beside a slot as itself, its entry took the next text's node, and every entry
after it its neighbour's: the `href` the record wrote for one link stood on
the element after it. Data alone did that. What holds now: a written text is
matched to its node by content — what a parser makes of it (NUL dropped, CR
and CRLF an LF, half a surrogate pair U+FFFD) must be what the node holds, a
text a parser makes nothing of takes no node, and on any other node the slot
is kept. The server writes every such text (and such attribute values), so
none is left to "the next node as it stands". One text that is all its
element holds is matched to nothing and left to React, which holds it against
the element as on any page. 52 pages `text-*` in Chromium, each such text
alone, first, last, between elements with record props, in a `<pre>` and a
`<textarea>`. Not matched by content: a text the server did not write (mark
`1`), which is exactly one node by the rule above.

**The closing comment carries the token (S4-6, review B-1).** `<!--~/.<token>-->`,
on both renderers; the browser takes no other. A `<p>` holding raw HTML of a
`<div>` and `<!--~/-->` used to end a client component early: the parser ends
the `<p>` at the `<div>` and moves the comment beside the markers. Such a
comment closes nothing now (unit test, red without the check; pages
`closer-hoisted-*`, `raw-stray-markers`).

**What we do not do: re-read our own HTML.** For a short while (round 13 of
the eager work) the server read every page's markup back as it left - its
own HTML reader, checking the nesting a parser would move - and a part that
held such a nesting left followed by a script that rebuilt it with
`createElement` and `setAttribute` from what the reader had seen. Wherever
that reader saw a tag where a browser's parser sees a text, bytes of the
page's data became live elements under the page's nonce: JSON-LD in a
`<script>`, escaped with the usual `</script>` replace, holding
`x</script\u00a0><p><div></div></p><img src=x onerror=…>` ran its handler
(second security review, N-1: four disagreements with the parser found, 11
of 38 hostile strings made live, on both renderers). A reader of HTML that
must agree with every browser's parser byte for byte is not made safe by
fixing the disagreements found; the next one is always there. So the rule,
which the tests hold (`test/nesting.test.ts`: the names of the removed
pieces are in no file of the renderers, and the browser's half never sets
markup): **no code of borgo's makes a node out of bytes it read back, and
nothing in a render reads the page's HTML.** Raw HTML
(`dangerouslySetInnerHTML`) is written into the document as the app gave it,
whole or not, as before that work (`test/boundaries-raw.test.ts`): a reader
without scripts, and a crawler, has it.

**The floor in production, for markup a parser moves.** It is decided by the
browser's half alone, from what it already walks - its own comments, each
with the render's token, in pairs under one parent. (1) Nodes moved between
the two comments of a server child (a `<div>` in a `<p>` among the
children): the child is KEPT, markup React places and never reads; the
client component works. (2) A pair the parser parted (the comment that
closes is no longer under the parent of the one that opens: raw HTML with an
end tag too many, a `<div>` in a `<p>` the component itself draws around its
children): the client component it belongs to is LEFT AS THE BROWSER PARSED
IT - not drawn, not hydrated, no node moved, none taken away, which is the
page a visitor without scripts has - with one `console.error` that names it,
and the scan goes on. What holds for the client components after it is this
and no more: **one whose own pair of comments is whole, and which stands in nothing that
was left, is drawn where it stands** — inside the element the parser left
open, if that is where it now is — **and every other is left and said.** After
`<div>unclosed`, an unclosed `<select>` or `<math>`, or end tags too many,
the later pairs are whole and those components work. After an unclosed
`<table>` (or `<table><tr>`) every later pair stands in the table with its
elements moved before it: each is left, each is said, and nothing is drawn
twice. (Until the third review this paragraph said "the client components
after it are drawn as on any page": false for every component after an
unclosed tag in the same parent, note 53, F-2.) A client component without
its code is the accepted price of markup the developer was told about; lost
content is not. What is asserted, and where: the comparison pages `nest-*`,
`raw-unbalanced`, `closer-hoisted-*` assert the document after the page ran
is, element for element and text for text, the document before any code
ran; the pages `bindx-*` assert that no text the server sent is missing or
stands twice after the page ran, and that every node is the same node
wherever React drew no component anew. What is NOT covered: a client
component that is alive and whose own nodes a parser changed is drawn anew
by React, as plain React does, and its server nodes go with that (the text
is the same, the nodes are new); and a component that draws table rows and,
beside them, an element a table does not take, has that element twice (the
table check above sees the rows and hydrates; said from reading the code,
no page runs it). Known gap: on a document react-dom/server
wrote, a client component INSIDE children that are kept for this reason is
left without its code and nothing says so (named in the spec).

**The errors in development.** (a) While the page is written: every element
the renderer itself writes is held, as it opens, against React's closed
table of parent and child (`validateDOMNesting`, react-dom 19.3.1) - tags
the renderer is writing, never bytes read back - and a nesting is said once
per page in React's words, with the elements it stands in, in the terminal
and (through the page's last script, `self.__bn`, development only) in the
browser, where borgo dev shows its overlay. On borgo's renderer the open
elements are known through server components, and kept with a part that
waits, so what is written later is held against what stands around it (a
part that waits a second time, further in, keeps those of its first wait).
On the react-dom/server path they are known within one component's own
elements only. (b) Raw HTML, whose inside no renderer knows: the browser's
half says it of each client component it leaves - "the browser moved nodes
in or around <Name>: the HTML is not valid where it stands (often raw HTML
with an unclosed or extra tag ...)". What is said while the page is read is
one report, so the overlay shows all of it. A production entry holds one
short line and none of these words (`test/boundaries-budget.test.ts`).

**Every record is accounted for.** When the document has been read, each
client component the server wrote a record for is held against what was
found: one whose pair a parser parted, one inside it, one that could not be
made (a child of its own cut short by the parser - a child that is all its
element holds ends with that element, and a `<div>` ends a `<p>`; a record
that names nothing of the page), one written among children that are kept
after all, one whose comment is nowhere. Each is said by one line - `borgo:
the browser moved nodes of <Name>, left without its code` - and none is
thrown. The line says that the code does not run and no more: where React draws
anew a client component AROUND it, as on any page whose markup a parser changed,
the nodes of the one that was left can go with the old ones. A fault that drops a client
component cannot be silent.

**The records in the script (review D-2).** Past 400 levels of nesting the
records are written as a string for `JSON.parse`, which nests nothing in the
script: 300 nested client components with a prop 120 deep were 1,024 levels,
and Chromium did not read the script.

**A cached page's token is public (B4-6).** Whoever can write markup into a
slot that is re-drawn (raw HTML of the app's own, `dangerouslySetInnerHTML`)
and knows the token of a cached page can forge a marker there. What it can
mount: nothing. A marker is a comment that was in the document when it was
read, once, before any script of the app's put anything in it; slots that are
drawn a second time are copied by node, not read again (R4-8, page
`forged-copy`). Until the fourth review a copy was read, and the forger
could have a component of the page drawn in his own markup, with the props
the server wrote for it.

**What is in scope of the prototype lookups, and what is not.** The runtime
reads `parentNode`, `nextSibling`, `firstChild`, `localName`, attributes and
calls `insertBefore` and the like through the prototypes' own getters and
methods, because a form control's NAME is data: `<input name="parentNode">`
makes `form.parentNode` the input, and a visitor's field name must not steer
the runtime. A page script that replaces `Node.prototype.insertBefore` before
the entry runs is out of scope: it is the page's own script, and can do
anything the runtime can.
One exception is written down because it is new: an element in which a slot
is drawn when React is not hydrating gets two own methods, `insertBefore` and
`appendChild` (`boundary-runtime.js`, `out`), so that React's calls that name
the slot's `<template>` — which has left the document — reach the slot's
nodes. They are set on an element React made, close over the slot and call
the prototypes' methods; a form whose control is named `insertBefore` answers
React with its control there, as it does on any page React renders.

**For the reviewer to attack**: C3 (is there a listed attribute — `id`,
`class`, `data-*` — that a library turns into behaviour once it is a prop?);
the pairing of a sidecar with the nodes of a slot drawn twice; the two own
methods above (can markup make React call them with a node of the forger's
choosing, and does `into` then move a slot's nodes somewhere they were not?);
the server component that is waited for (`describe`, *WAITED FOR*: what it
drew is kept per element for the render — can one visitor's promise be read
by another's render? It is per `boundaryLayers`, one per render, by reading);
a slot's nodes read between its two comments (`now`): a node of the component
around that React put between them is told from the slot's by not having been
in its list.

## Where it is not React's code path

The places where the renderer runs code of its own or decides something
React does not, each with its guard. The first four are decisions about
*whether* it renders; the rest are the parts of rendering where a mistake is
a wrong byte or a wrong value, and where the review found its three.

1. **The boot check** (`index.ts`). The renderer is on only for a React in
   `PINNED_REACT`, with the internals shape it reads, and after a canary tree
   came out byte-identical from both renderers. Any "no" leaves it off for
   the process, logged once. It fails closed to React.
2. **The per-route fallback.** An element type, hook or prop the renderer
   does not implement throws `Unsupported` before any byte is sent; the page
   is rendered by `react-dom/server`, and the walk that was abandoned is
   retired: nothing of it runs when the promises it was waiting on settle.
   The route then goes straight to `react-dom/server` for a while and is
   tried again — 30 seconds after a first refusal, twice as long after each
   that follows it, an hour at most — because what was refused may have come
   from one request's data and must not pin a route until the next restart.
   The wait grows only with refusals **in a row** (`streak`): once the route
   is tried again and the renderer renders a page of it to the end, the next
   refusal waits 30 seconds as a first one. And the requests of one moment
   are one refusal: a refusal that arrives while the route is already handed
   back (a request that was on its way) changes nothing, so a burst is one
   step of the wait and not the hour.
   Every refusal that is counted is in `refusals` in `BORGO_SSR_STATS`, and
   logged once per route and cause (`BORGO_E4202`). An error that is not
   `Unsupported` propagates as the same error `react-dom/server` would have
   thrown for the app's bug; an object as a child, a portal and an element
   whose type is not a component are three of these (React's own errors),
   since `react-dom/server` throws on them too and a refusal would only add
   a route-wide state to an error page. An overflow of the stack is
   a refusal, not an error (see "Depth" below).
3. **The static-segment transform.** It turns host JSX into strings at load
   time, so its mistake would be a wrong byte on every request. Its rule is
   positional and conservative (see the head of the visitor in
   `transform.js`): only what a function the file shows to be a component
   returns, through host elements and React's own wrappers; anything a
   component could read — an element under a component's tag, in a variable,
   an argument, a prop, an object, a closure, returned by a helper — stays
   JSX. Static strings are produced by the renderer's own escaping functions
   at transform time; dynamic holes are escaped at render time by the same
   code as an untransformed element. An element that names an attribute
   twice stays JSX: JSX keeps the last of the two, a browser the first of two
   attributes in the HTML. A file it cannot parse, or throws on, is
   loaded as written. Off unless `BORGO_SSR_STATIC=1`.
4. **The warm-up.** The renderer is loaded by the first request, behind it:
   that page and those arriving until the boot check has finished are
   rendered by `react-dom/server`. No request is ever rendered by a renderer
   that has not passed the check.
5. **A refusal after the shell.** Inside a `Suspense` boundary that finishes
   late the page can no longer be handed back. On a page that hydrates, the
   boundary is left to the browser exactly as a boundary that threw
   (`$RX`), the page's `onError` hears it with `BORGO_E4203` (so a shared
   copy is not stored), and the route is `react-dom/server`'s for ten
   minutes or more — from the moment of the refusal (the renderer's
   `onRefused`), not from the end of that response, which other parts may
   keep open for seconds. On a page that exports `hydrate = false` nothing in the
   browser could render the part, and the visitor would keep the fallback
   for good: such a page is **not streamed by the renderer at all**. If a
   part of it is still waiting when its shell is ready, the page is refused
   there and is `react-dom/server`'s whole; when everything is there by
   then, it is the renderer's.
6. **Prop enumeration.** The loops over props, `style`, preload attributes
   and layered props are the renderer's own code, not `ReactFizzConfigDOM`'s
   compiled: own properties only, see the table below.
7. **Which element types are the renderer's own.** Finished HTML
   (`RawHtml`, `StaticHtml`), a template, a slot, a server region and a
   client root are functions of the renderer and of `static-runtime.js`,
   recognised **by identity** (`markOf`, a chain of `===`). No property of a
   function is read to decide that its props are written raw. (Until the
   review it was `type.$$ssr`, which a polluted `Object.prototype` gave to
   every component.)
8. **Suspension, retries and thenable state.** The renderer has its own
   tasks. A task carries the node that threw and the context, id and format
   around it — taken again each time it is suspended, as React's task carries
   the last node it entered — and the state of the `use()` calls of the
   component it was suspended in. That state is given to the node the task
   is taken up from and to no other: it is dropped when the task is taken up
   from a promise child, and when what suspended was a `use()` outside a
   function component (a Consumer's function, a class's `render`), where the
   next function component rendered is another one.
9. **Context values beside `react-dom/server`.** Both renderers keep a
   context's value on the context object, in one process, and
   `react-dom/server` leaves its last task's providers written there between
   two slices of its work. The renderer reads a context it has no provider
   open for from `_currentValue2` — React's field for a second renderer,
   which no server renderer writes and which therefore holds the default; the
   boot check asks that it does — and takes back what it wrote, before it
   yields, to the value it found at that moment.
10. **`cache()`** is the renderer's own (above).
11. **What a finished request holds.** With `cache()` in use a request is
    the `AsyncLocalStorage` store of its walk, and whatever a component
    leaves behind — an interval it never clears, a promise that never
    settles — holds that request for as long as it lives. A request that is
    over (rendered, streamed to its end, cancelled, handed back, failed) is
    retired: its `cache()` store, the segments of the page it rendered, its
    image preloads, its queues and the caller's stream are let go there, so
    such a leak in an app holds a small object per request and not a page.

### Own and inherited props

What each side reads through the prototype chain. "Own" means behind a
`hasOwnProperty` test; "inherited" means a plain property read, which sees a
prototype. Where React itself reads an inherited property the renderer does
the same, for parity, and the row says so: these are properties of React's
element model, not attributes, and none is written into the document
unescaped.

| Read | `react-dom/server` 19.3.1 | The renderer | Tested by |
| --- | --- | --- | --- |
| Every attribute of a host element, `children`, `dangerouslySetInnerHTML`, `style`, `value`, `checked`, `selected`, `suppress…` among them (the per-tag loops) | own | own (20 loops) | `review` proto: 31 tags × 30 inherited props |
| The names of a `style` object | own | own | `review` proto, `escape-fuzz` |
| Attributes of a preload made from an `<img>` or a hint | own | own (2 loops) | corpus, `review` polluted |
| Props of the layered mode (client roots, boundary props) | — (not React's) | own (4 loops) | `layers-fuzz`, `review` polluted |
| `<select>`: `props.value`, `props.defaultValue` for which option is selected | inherited | inherited (parity) | `review` proto (select/option rows) |
| `Fragment`, `Activity`, `Suspense`, a Provider, a Consumer: `props.children`, `props.value`, `props.fallback`, `props.mode` | inherited | inherited (parity) | `review` polluted (`children`, `value`, `fallback`, `mode`) |
| `<img>`: `src`, `srcSet`, `sizes`, `loading`, `fetchPriority`, `crossOrigin`, `integrity`, `type`, `referrerPolicy` to decide a preload (the attributes themselves: own) | inherited | inherited (parity) | `review` proto (img row) |
| `<title>`, `<meta>`, `<link>`, `<script>`, `<style>`: `itemProp`, `rel`, `href`, `precedence`, `async`, `src`, `onLoad`, `onError` to decide hoisting (the attributes themselves: own) | inherited | inherited (parity); a hoist is then handed back | `review` proto and polluted |
| `"ref" in props`, then a copy of every enumerable prop but `ref` (class components, `forwardRef`) | inherited (`in`, `for … in` without a test) | inherited (parity) | `review` proto (class, forwardRef, inherited ref) |
| `type.defaultProps` of a class, copied over undefined props | inherited | inherited (parity) | `review` polluted (`defaultProps`) |
| `"__html" in dangerouslySetInnerHTML` (the object itself: own) | inherited | inherited (parity) | `review` polluted (`__html`) |
| `type.prototype.isReactComponent`, `type.render`, `type.contextType`, `type.getDerivedStateFromProps`, `_payload`/`_init` of a lazy, `.then` of a thenable | inherited | inherited (parity) | `review` polluted (each name) |
| `$$typeof` of a node or a type | inherited, compared with `===` to a symbol | the same | `review` polluted (`$$typeof`) |
| Which type is the renderer's own (`RawHtml` …) | — | identity only, no property | `review` polluted (`$$ssr`, `html`, `t`, `h`, `s`, `c`, `u`, `p`) |

A component's props object is handed to the component as it is, by both: what
a component does with inherited props is the app's.

### Depth

Both renderers recurse on the JavaScript stack. Measured under Bun 1.5.0 on
1,000 to 20,000 levels of nesting that data decides, in twelve shapes (host
elements, a recursive component with and without a hook, fragments,
providers, class components, `memo(forwardRef())`, Consumer functions,
elements with props, arrays in arrays, inside a `Suspense` boundary, after a
suspension): **there is no depth `react-dom/server` renders and the renderer
does not.** `react-dom/server` renders 1,000 levels of every shape and 2,000
of the five lightest; the renderer renders at least 2,000 of every shape and
10,000 of the lightest. Where the renderer does overflow:

- in the first walk, or in a task before the shell: the page is handed back
  (`a tree deeper than the stack`), and its outcome is `react-dom/server`'s —
  which, deeper than its own limit, is an error of the page as it was in 1.x;
- in a task after the shell: the boundary fails, as it does in
  `react-dom/server` at its lower limit, and the page's `onError` hears a
  `RangeError`, so a shared copy is not stored.

An overflow never becomes an error page that the renderer made and React
would not have.

## Differences from React found by review, and how each is now tested

An independent security review of the branch found these. Each was first
written as an input rendered by both renderers (or, for behaviour, as a case
with a stated right answer), red before its fix.

| Found | Input | Before | Now | Test |
| --- | --- | --- | --- | --- |
| Inherited props were enumerated | `<div {...JSON.parse('{"key":"1","__proto__":{"dangerouslySetInnerHTML":{"__html":"<img src=x onerror=alert(1)>"}}}')} />` | React `<div></div>`, the renderer wrote the `<img>`; 670 of 1,014 generated cases differed | own props only; 0 differ | `review.test.ts` → `programs/review.ts proto` (1,014 cases); `escape-fuzz` draws such props in 30 % of elements (JSON `__proto__` rows, inherited props, null-prototype props, proxies, getters that change or throw) |
| The raw-HTML marker was a property | `Object.prototype.$$ssr = 1`, any component with an `html` prop | `props.html` written unescaped; 181 of 297 cases under pollution differed | by identity; 0 of 600 differ | `programs/review.ts polluted`: `Object.prototype` polluted with 40 names, one at a time, over 15 trees |
| `use()` returned another promise's value | an async component whose child calls `use(p2)` | `use(p2)` returned the async component's element | the state is dropped on a promise child | `programs/review.ts async`; `programs/async-fuzz.ts` (400 trees per run, 3,000 on the schedule; 9,400 run while fixing, 0 wrong) |
| A task suspended twice was retried from its first node (found by that fuzzer) | a promise that resolves to `<A />`, `A` async | `A` called again at every ping, 1,686 times in 3 s, the page never ended | a task carries the node that threw | `programs/review.ts async`; the fuzzer counts calls of async components in both renderers |
| A context without a provider read what `react-dom/server` had left (found by that fuzzer) | a page under `<Secret value="A">` streamed by `react-dom/server`, then a page of the renderer with no provider | the second page read `"A"` | reads the default (`_currentValue2`) | `programs/review.ts async` (use, `contextType`, Consumer; interleaved pages of both renderers) |
| An abandoned walk kept running | a `Suspense` part waiting, then a refusal or an error in the first walk | the part rendered later, for a request `react-dom/server` was rendering again | the request is retired | `programs/review-engine.ts abandoned` |
| A refusal after the shell was never read | something handed back, returned by a component after `use()` inside `Suspense` (then a portal; since a portal is React's error, a `SuspenseList`) | the route stayed with the renderer; on a `hydrate = false` page the fallback stayed for good | see 5 above | `programs/review-engine.ts late` (23 cases, with the decay of a refusal) |
| `cache()` keyed objects by JSON | `perms(new User(1))`, `perms(new User(2))` | one entry | identity | `programs/review-engine.ts cache` (23 cases) |
| A request's store outlived it | a timer created in a render that calls a cached function later | answered from the finished request's store | calls through | the same, two cases |
| A key written as a JSX string was copied as source | `<li key="a\">` under `BORGO_SSR_STATIC=1` | the module did not parse; entities were not decoded | its value, as JSON | `programs/review-engine.ts transform` (16 cases) |
| The transform's cache did not name the parser | another `oxc-parser` | an entry made by another parser was used | the key names its version, and Bun's | `review.test.ts` |
| One refusal pinned a route until restart | a refusal that came from one request's data | `react-dom/server` for that route for the life of the process | tried again, later and later; counted | `programs/review-engine.ts late` |
| Depth was stated, not measured | 1,000 to 20,000 levels | "at a different depth" | the table under "Depth" | `programs/review-engine.ts deep` (60 cases) |

### The second review

A second, independent review of the fixed branch found no injection and no
leak between requests; the first review's fixes hold, one of them in part
(the `use()` state, N2). Its six findings, each red before its fix:

| Found | Input | Before | Now | Test |
| --- | --- | --- | --- | --- |
| N1 (medium). The wait of a route handed back never came down | `<div>hello {q}</div>` with `?q[x]=1` parsed to an object, about once an hour | each refusal doubled the wait for the life of the process, whatever the renderer rendered in between: after nine, one request an hour kept a healthy route with `react-dom/server` for every visitor | an object as a child is React's error, as in `react-dom/server` (the same message; inside `Suspense` the same bytes), and no refusal; for what is still refused, the wait counts refusals in a row and starts over once the renderer has rendered the route again | `programs/review-engine.ts backoff` (34 cases with N4) |
| N4 (low). A refusal after the shell was recorded when the response ended, and every request in flight counted | a part refused after 5 ms in a response another part keeps open; fifty requests at once | the route stayed with the renderer while that response was open; fifty concurrent refusals were fifty steps: an hour's wait from one burst | the renderer says it at once (`onRefused`); a refusal of a route already handed back is not counted: one burst, one step | the same |
| N2 (low). `use()` in a Consumer's function or a class's `render` handed its state to the next component | `<Ctx.Consumer>{() => [use(p1), <B />]}</Ctx.Consumer>`, `B` calls `use(p2)` | `B` read `p1`'s value | the state goes to the node the task stopped at, and to no other | `programs/review.ts async` (65 cases); `programs/async-fuzz.ts` draws the shape, in a Consumer and in a class |
| N3 (low). The transform wrote an attribute named twice twice | `<a href={u} href="/safe">` under `BORGO_SSR_STATIC=1` | `<a href="…u…" href="/safe">`: a browser follows the first, React writes only the last | such an element is not precompiled | `programs/review-engine.ts transform` (31 cases); `programs/transform-fuzz.ts` draws repeated names |
| N5 (low). The tables of names kept the first 4,096 names of any length | 4,096 distinct long keys spread onto an element or a `style` object | megabytes of key strings for the life of the process, and every later name worked out again on each use | only names of 64 characters or fewer are kept | `programs/review-engine.ts cache` (27 cases) |
| N6 (low). A finished request still held the page it rendered | a component that leaves an interval behind, `cache()` in use | each such request pinned its segments — the whole HTML of the page | see 11 above | `programs/review-engine.ts retired` (6 cases: 24 MB rendered each way, under 4 MB kept) |

Two things that review's inputs showed about `react-dom/server` itself, which
shape how N2 is tested. `use()` outside a function component is outside
React's rules, and `react-dom/server` 19.3.1 keeps the state of such a call in
a variable of its module **from one render to the next**: for the tree above
it writes `ONE<b>ONE</b>` in a fresh process, `ONE<b>TWO</b>` after some
renders, and — after a render in which a component read another promise —
the value of *that render's* promise in `<b>`. So the renderer is not
compared with `react-dom/server` on that tree; it is compared with
`react-dom/server`'s bytes for the tree that keeps the rules (the same render
function as a function component), which is the answer the reviewer expected
and the only stable one. An app that calls `use()` there has this leak under
`react-dom/server` today, with or without borgo's renderer.

**What `react-dom/server` throws on is thrown here too** (the two cases that
paragraph used to list as still refused; changed after the second review, red
first). A portal, and an element whose type is not a component — `undefined`,
`null`, a number, a boolean, a bigint, a plain object, an object or a symbol
React does not know — which data reaches through `components[row.kind]` or a
portal behind a flag a visitor sets. Until this change both were refusals:
the page was rendered a second time by `react-dom/server`, which threw, and
the route was handed back for 30 seconds or more, so a visitor could keep a
healthy route on the slow path by sending such a request at each new try.
Now the renderer throws React's own error with `react-dom/server` 19.3.1's
message (`Portals are not currently supported by the server renderer. …`,
`Element type is invalid: expected a string … but got: undefined.`,
`ReactDOMServer does not yet support scope components.`): one render, the
error page it always was, no refusal, nothing remembered for the route.
Inside a `Suspense` boundary it is that boundary's error, in the same bytes
as `react-dom/server`'s; after the shell it is `$RX` and no refusal.

Which types are invalid is read from `renderElement` of the installed
`react-dom/server` (`react-dom-server.bun.production.js` 19.3.1), not
guessed: it renders a string, a function, the symbols `Fragment`,
`StrictMode`, `Profiler`, legacy hidden, `Activity`, `SuspenseList`,
`ViewTransition`, `Suspense`, and the objects whose `$$typeof` is
`forwardRef`, `memo`, a context, a consumer or `lazy`; it throws its own
error for a scope; everything else is `Element type is invalid`. Of that
list the renderer does not render two, `SuspenseList` and `ViewTransition`,
and those two alone are still handed back (`element type
Symbol(react.suspense_list)`): they come from the app's source, not from
data. A new React that adds a type to `renderElement` would be thrown on by
the renderer where `react-dom/server` renders it — the pin (`PINNED_REACT`)
is what keeps such a React from being rendered by the renderer at all.

| Input | Before | Now | Test |
| --- | --- | --- | --- |
| `h(components[row.kind])` with a `kind` nobody wrote; an element whose type is `null`, `42`, `true`, `10n`, `{}`, an object from JSON, an element, a portal, an unknown symbol — as the root, and under a component in a list | refused (`element type undefined`), rendered again by `react-dom/server`, which threw; route handed back | React's error, the same message; `react-dom/server` not called; no refusal | `programs/review-engine.ts throws` (86 cases) |
| a portal as the root, as a child, returned by a component, in a list, made by `createPortal` | refused (`portal`), the same | React's error, the same message | the same |
| both inside `Suspense`, before and after the shell | refused; after the shell the route was handed back for ten minutes | the boundary's error, `react-dom/server`'s bytes; `$RX` and no refusal | the same |
| twenty such requests in a row on a route, then a good one | 21 renders by `react-dom/server`, the route handed back | 0, and the good one is the renderer's | the same |
| `SuspenseList`, `ViewTransition`, and every other type `react-dom/server` renders | handed back / rendered | unchanged: the same bytes, or handed back for those two | the same |

## What each test covers

| Test | Compares | Count (`BORGO_SSR_FULL=1`) |
| --- | --- | --- |
| `engine-diff.test.ts` | a hand-written corpus (every hook, element kind, form control, boundary state) against `react-dom/server`, as written and through the transform in both of its modes | 57 cases |
| `escape-fuzz.test.ts` | hostile strings in text, attribute names and values, URLs, style, script, style, textarea, select — bytes against `react-dom/server`, and a parsed-tree check for injected nodes; both escape implementations | 40,000 trees |
| `transform-fuzz.test.ts` | generated modules: components returning JSX among components that clone, filter, count, map and inspect their children and props, helpers, held elements, contexts — the module as written by `react-dom/server` against the transformed module by the renderer and by `react-dom/server` | 3 × 6,000 components |
| `layers-fuzz.test.ts` | the layered mode's markers and prop codec | 2 × 3,000 trees |
| `cache.test.ts` | `cache()` calls through without the renderer and through the renderer's once it is there | 3 tests |
| `review.test.ts` | what the security review found, as above: inherited props and a polluted `Object.prototype` against `react-dom/server`; `use()`, retries and contexts with both renderers at once; the abandoned walk, the late refusal and its decay, `cache()` keys and retention, depth, the transform's keys and cache key, the codes of the log lines; and the second review's six (the wait of a route handed back, a burst of refusals, `use()` outside a function component, an attribute named twice, the tables of names, what a finished request holds); and what `react-dom/server` throws on thrown in its words, a portal and an invalid element type | 14 tests: 1,014 + 600 + 65 cases, 400 fuzzed trees (3,000), 6 + 23 + 34 + 6 + 27 + 60 + 31 + 86 cases |
| `e2e/server-pages.e2e.ts` | `BORGO_ENGINE=2`: documents against `react-dom/server`'s, island ids in Chromium, `cache()`, async components | 9 tests |
| `boot.test.ts` | pinned/unpinned React, a canary that differs, a missing parser, a file the transform throws on, the lazy boot, the transform's cache (hit, stale, missing, filled after the boot), the switches, the extracted scripts | 15 tests |
| `libraries.test.ts` | sonner, Radix, react-aria-components, swr, react-hook-form, zustand, jotai rendered by both (when installed) | 6 |
| `e2e/ssr-string-hydrate.e2e.ts` | the corpus hydrated in Chromium by React's development build: no warning, no recoverable error | 56 cases |
| `e2e/renderer-pages.e2e.ts` | every document of the example app from three servers (`react-dom/server`, the renderer, the renderer with the transform) | 38 paths |
| CI `react-release` (scheduled) | all of the above on React `latest`, `next`, `canary` | — |
| CI `renderer-musl` | the parser's musl build loads; the transform's tests on alpine | — |

### `"use client"` boundaries of a server page (`BORGO_ENGINE=2`)

Reachable from `borgo start` with the switch, on a `hydrate = false` page
whose build found a module beginning with `"use client"` (`boundaries.ts`,
`boundaries-build.ts`, `boundary-runtime.js`; in the engine, `layers.bound`
and `renderBound`). What a reviewer should attack:

**What is a boundary is decided by identity, never by data.** At build the
graph of each server page is read from the files (oxc), and its client
modules' exports are listed per page. At run time the server imports those
same modules and holds a `WeakMap` from each exported value (and from what an
export holds under a name of its own, `Dialog.Title`) to its place in the
page's list. A component is a boundary when the *type* of the element being
rendered is a key of that map. A request cannot make such a value: a string,
a number or an object parsed from JSON is not a key (`referenceTable`
tests), and `components[row.kind]` picks among values the app already holds.
The reference written to the browser is the index, a number the server
chose, or `[index, "Name"]` where the name is an own enumerable key of the
export read at boot.

Identity cuts both ways. A client module that only exports again what a
module *without* the directive wrote (`"use client"; export { UserRow } from
"./UserRow"`) makes that value a boundary wherever the page draws it, also
where a server module imported it from `./UserRow` directly: the props
passed there are serialised, though nothing in that server module names a
client module. The build follows names, which limits how often this happens,
and warns when it does (`BORGO_E4155`, `classifyPages` `warnings`); it does
not prevent it.

**What crosses.** `crossProps` walks the props and writes: strings, finite
numbers, booleans, `null`, arrays, and objects whose prototype is
`Object.prototype` or `null`. Refused with `BORGO_E4151` (the page fails as
on any throw): functions, symbols, bigints, `NaN`/`Infinity`, `undefined` in
a list, any other prototype (class instances, `Date`, `Map`, promises),
an object reachable from itself, a value nested more than 64 levels deep
(before the walk's own recursion could exhaust the stack: a `RangeError`
there would be taken by the engine for "a tree too deep", and the route
handed back to `react-dom/server` for everyone - it is this request's error
instead), and a key named `__proto__` (which an
object literal in the browser would take for a prototype). Getters are read
once, on the server. The copy the server-side render of the component is
given is the same walk's output, so both sides see the same values.

**Where it is written.** Not in a comment and not in an attribute: one
inline script at the end of the body, `self.__b=[…]`, under the page's
nonce, written by `scriptJson` — the function the page's own props script
uses (`<` as `\u003c`, U+2028/U+2029 escaped) — and passed through the same
local-path redaction. An array literal, read by the page's entry; a string
in it is a string wherever it sits.

**Server children are out of band.** An element among the props is not
written as data. The engine renders it where the client component draws it,
between `<!--~s<k>.<token>-->` and `<!--~/s<k>.<token>-->` (or, undrawn, at
the end of the document, in a `<template data-b=~l<k>.<token>>` after
`<!--~l<k>.<token>-->`), and the
record lists
`[k, ...path]`. Nothing *inside* the
props says "this is a slot": there is no reserved string, so no string from
a request can become one, and an object shaped like a React element that
came from JSON has a string `$$typeof` and is refused by React as it always
was.

**Undrawn server children are sent.** (How: "What waits", above.) A client component decides in the
browser what it shows, so what it is given is rendered and sent whether or
not its server render drew it: `<Gate allowed={false}><AdminSecrets/></Gate>`
puts the secrets in a `<template>`. This is React's own model and is kept
(closed dialogs, tabs); what was a trap is that other renderers of the same
page behaved differently, and they no longer do (below). A developer meets
it in three places: the documentation's section of that name, a line of
`borgo dev` once per component and page (`BORGO_E4153`; `layers.undrawn`,
counted in `BORGO_SSR_STATS` as `undrawn`), and `<OnlyIfDrawn>`: a slot
whose element was wrapped in it is rendered only where the client component
draws it, and otherwise *not rendered at all* - also under a server component
that waits and is taken up again later, or in the fallback of a Suspense -
its components do not run (`renderWaits` skips `sl.g`). The wrapper is recognised by identity in
`crossProps`, never by a prop or a string; drawn by a server component,
where it would guard nothing, it throws `BORGO_E4152`. What to attack: a
path by which a guarded slot is rendered without being drawn and without
passing `renderWaits` or `apart`, and a guarded slot drawn twice.

**Markers data could forge.** The boundary and slot markers are comments.
Text and attributes cannot write a comment (escaping, above). Raw HTML the
app passes to `dangerouslySetInnerHTML` can - sanitised user content keeps
comments in more than one sanitiser's default - and a page whose CSP stops
an injected `<script>` would not stop a comment. So every marker that opens
(`b`, `c`, `s`, `l`) carries a token drawn for that render
(`boundaryToken`: 8 characters of `[0-9a-z]` from `crypto.getRandomValues`,
about 41 bits), and the browser takes a marker only when its token is
`self.__b[0]`, which the nonced script wrote. HTML the app holds was written
before the token existed, so it cannot carry it. It is not the CSP nonce and
is not derived from it: the page cache swaps the nonce in a stored copy by
replacing its bytes (`isr.go`), the edge copy refuses a document whose
nonced script text holds the nonce (`cdn.go`), and a nonce in a comment
could be read by markup without script. A stored or exported copy keeps its
token, and the argument holds for it as long as no HTML written *after* the
copy was made is put into it - which nothing in borgo does. It costs 9 bytes
per opening marker and 11 in the script. Not a secret against a reader of
the same document: an attacker whose HTML is inserted *by script, after
load* can read `self.__b[0]`; that attacker already runs in the page.

Around the token, the scan gives nothing to a marker that is not the
server's: `n` must be digits and `self.__b[n]` an array (`~blength`,
`~b__proto__` are no record); a closing comment closes only the innermost
open marker *with the same parent* (an HTML parser that moved one - `<p>`
around a block element - costs that boundary, and markers opened under a
parent the walk has left are dropped); every mount is in a `try`, so one
boundary that throws does not stop the rest (`boundaries-dom` tests for
each).

**A failed Suspense boundary.** When the content of a `<Suspense>` in the
server layer fails after a boundary inside it was recorded, its segment is
dropped and so are its records: `layers.written` blanks them (`0`, the index
kept), so the props of a component that is in no markup are not in
`self.__b` (`boundaries-dom` and `boundaries-react` tests).

**The same page under `react-dom/server`** (`boundaries-react.ts`): with
`BORGO_SSR=react`, in the second drawing of `borgo dev`, while the renderer loads, when it is off
and when it hands a page back, the tree `react-dom/server` is given has a
stand-in for every server component (which calls it and walks what it
returns) and for every client component of the table (which records it
through the same `boundaryLayers`/`crossProps` and writes the same markers).
A marker is written as an element whose name is this render's token,
`<borgo-<token> m="…">`, and exchanged for the comment on the way out
(`swapMarkers`). The name is what makes it one, and it is not known to
anybody before the page is sent: whatever attributes react-dom/server adds
to it - a `<ViewTransition>` puts its names on every element directly in it
- and whatever they hold, a `>` in a value too, it is read to its own end
(R5-1). One that says what this version does not know is said and taken
out. Until the third review it was a `<template>`, the token was not compared
and the closing template carried none: raw HTML of the app's holding
`<!-- <template data-borgo-m="/"></template><img …> -->` - one harmless
comment to a sanitiser that keeps comments - left the server as
`<!-- <!--~/--><img …> -->`, a comment that ends at the marker and an
element after it that nothing had sanitised. The page's CSP stops a script
there and not markup (a form, a link, an image request). A test holds each
forged shape inside a comment, cut at every byte. What is held
back, a marker cut between two pieces of the stream, is not read again until
a piece with a quote in it comes: a value of any length costs its own
length, and all else of the page has gone out before it. Boundaries are marked `~c`: their ids are those of their place in the
whole page's tree, so each record carries that place as its fifth value -
a string of numbers and dots the server computes from the lengths of the
lists of children on the way (nothing of the request's is in it but those
lengths) - and the browser hydrates the boundary at the same place. The
browser reads it as numbers only (`+a[i]`): a place that is not numbers
puts the boundary nowhere React draws, and a list as long as the number
says is built per boundary, so a forged record could cost the browser
time and nothing else - and whoever can forge a record owns its props
already. A document whose places are not all known carries none, and its
boundaries are rendered anew (`createRoot`).
Undrawn server children are rendered at the end of the page, apart, under
the contexts their boundary stood in; a guarded one is not rendered. A
record whose marker is not in the bytes written (a failed Suspense) is
blanked before the script is written. What to attack: a component shape the
stand-ins miss, so that a boundary below it is silently inert (function,
class, memo, forwardRef, lazy, context consumer, async, promises and
iterables are covered by tests; an element type the walk does not know is
left as it is, and what it draws is not walked); a server component that
compares `child.type` with a component (types of component elements are
replaced only when React is handed them, in `rewrite`, so what a server
component *receives* is the app's own elements); `<Island>`, which is left
whole so that a client component inside it stays the island's.

**Context across server children.** The page is one React tree: a client
component among another's server children is a portal drawn by the slot it
stands in, so what a *client* provider around it provides reaches it as in
any React tree, on both sides. A context a *server* component provides
reaches client components during the server render only, and the two then
disagree - documented, not detected.

**The browser side.** The entry imports the page's client modules by name
and nothing else; `self.__b` is read once. A boundary is a portal into a
container object that stands for the nodes between two comments; slots are
adopted as elements with `dangerouslySetInnerHTML: {__html: ""}` and
`suppressHydrationWarning` — the markup is the server's, already parsed by
the browser, and is not parsed again or re-inserted from a string anywhere
in the runtime. DOM clobbering: the runtime looks up nothing by id or name
(`self.__b` is assigned by a script before the entry runs; a page with CSP
that blocks the inline script leaves `__b` undefined and the entry mounts
nothing). One name is read that a script may not have set: `self.__bi`,
which the islands' entry of an app with boundaries leaves so that an island
among server children shown later is hydrated (`islandsShownLater`; the two
entries may be two bundles, so it is a global and not an import). On a page
without islands nothing sets it, and an element of the app's own HTML with
`id="__bi"` is then what a browser answers by that name: the call is in a
`try`, so it costs nothing (`boundaries-react.test.ts`), and it is made only
the first time server children leave their template. The entry hydrates an
element once (a `WeakSet`), whoever asks and however often.

**A hostile package marked `"use client"`** gets what any imported package
gets on the server (it runs there to render) and, new with this mode, its
code in the browser for the pages that import it, with the props those pages
pass. It gets no more of the server than a non-client package would: the
build never follows a client module's imports as server code, and the entry
imports only the names the page asked for. It cannot make *another* module a
boundary, and a module is not a boundary because some string says so — only
the directive in the file the build read. Its exports' statics are walked
one level by the server (`Object.keys`, property reads): a getter there runs
at boot, in a process the package already runs in.

**No file of its own for nesting.** Until the one-tree runtime, what mounted
a boundary among another's server children was a file built apart
(`boundary-nest.js`, served as `b--nest-<hash>.js`), which the runtime asked
for with an `import()` when its scan of the document found such a boundary,
and which the server named in a `modulepreload`. Neither exists now: every
boundary of a page is a portal of one React tree, the code for it is in the
page's entry, and the runtime imports nothing while it runs - there is no
address it could be made to fetch, from the document or from anywhere. The
engine still keeps `inSlot` (true while it walks server children, drawn or in
a template) and passes it to `layers.bound`, which no longer reads it.

**A Suspense of the server's among server children.** The engine writes
`<!--$-->...<!--/$-->` around a completed Suspense in every layer, so a
slot's nodes may hold such a pair that is not the runtime's. The root around
the slot is shown it as a boundary that never hydrates (it must not describe
nodes it did not make), and a client boundary inside it is mounted from the
end of the slot, between comments of its own. Before this was told apart
from the runtime's own pair, such a boundary was never hydrated.

**Addresses in the document.** The entry, its chunks and the nest file are
names from `.borgo/boundaries.json`, read with a plain-name filter
(`^[A-Za-z0-9._-]+\.js$`), prefixed by the asset origin and HTML-escaped.

**Elements made of nodes (the late read).** A client component that reads
`child.props.children` for the first time in the browser is handed elements
the runtime makes then of the slot's nodes, with what the server wrote
beside the slot (`boundaries.ts`, sidecar; `boundary-runtime.js`, late).
The nodes are this response's markup, but by the time they are read a
script of the page or an extension may have changed them. What a node can
become is bounded in the runtime, not by trust in the document: its tag's
name as a string type, the value of an attribute on a fixed list (`class`,
`id`, `title`, `lang`, `dir`, `role`, `data-*`, `aria-*`) as a string
prop, a text. A node never gives a component type (a client component
comes from its own record, found by the marker the runtime's scan matched
with the token at load - a marker forged afterwards has no record), nor a
`ref`, a `key`, a function, a `style`, an `href`, or
`dangerouslySetInnerHTML`: those are in the server's script or absent. So
whoever changes the document changes what a component reads of it as
text - which the document already showed - and may make it draw an element
of another tag with listed attributes (a `<script>` React creates does
not run). The sidecar is written through `crossProps` and `scriptJson`
like any record; a visitor's list among children is wrapped as a list of
texts there too (test: a list that looks like `[8]`, `[9]`, a tag).

Three things were added after the third review (note 30). A node is never
made into `script`, `style`, `iframe`, `object`, `embed`, `base`, `meta`,
`link` or `form`: the server writes each of those beside the slot, so a
page nobody changed reads as under React, and one that is only among the
nodes makes the read give up. The read also gives up, and hands the
component the slot as before there was a late read, wherever the nodes are
not what the server wrote beside them - an element of another tag, one
missing, one too many: a parser that moved them (`<p>` holding a `<div>`,
a `<div>` in a `<table>`, an `<a>` in an `<a>`) or anything that changed
them. So a prop from the script (an `href`) is never put on an element
that holds another node's text. And a listed attribute whose value holds a
CR or a NUL, which a parser does not leave as written, is in the script.

**A control's `name` is data.** A `<form>` answers `form[name]` with its
control of that name before anything of its own. The runtime keeps nothing
of its own on an element (which boundary a node belongs to is in a
`WeakMap`; its marks are on comments it matched with the token) and reads
`parentNode`, `nextSibling`, `nodeType`, `localName`, `attributes`,
`tagName`, `namespaceURI` and `contains` through the prototypes' getters.
Thirteen such names are opened in Chromium (`form-named-*`). One is left:
React's change-event plugin reads `nodeName` of the element it knows
closest to a click, which for the server's markup in a slot is the slot's
top node; a form there with a control named `nodeName` makes React's own
listener throw, and that click is not heard. Nothing hangs.

**One record, one boundary.** A record the runtime cannot read (which no
data was found to produce since `<div>{null}</div>` was fixed) leaves its
own boundary as the server's markup and is reported to the window; the
other boundaries of the page are hydrated.

**Bytes out per byte in.** Linear everywhere measured. A text that is in a
description is in the document twice, once as markup and once in the
script, where `<`, U+2028/9, control characters and lone surrogates are six
bytes each: ten bytes out per byte in at worst (plain markup is four). A
`dangerouslySetInnerHTML` string inside a described element is likewise
there twice. Not reduced: the browser needs the prop to hand the component
what React hands it.

**Server time.** What is written beside a slot is remembered per element
for the render: a component that looks into every level walks the tree
once (it was once per level, the square of a deep tree).

**A kept copy.** The token says one thing: this comment was written by the
render that wrote the script, after the data was in. A page the front's
cache keeps (`revalidate`) is one document served to many, so its token is
known to whoever was served it - and is worth nothing to them, because the
copy is whole and no data enters it afterwards: a later render has another
token. It would be weakened only by something that adds a visitor's text
to the document after it was kept and before the entry runs (an include at
an edge, a script of the app that writes HTML from the URL), which borgo
does not do.

Held by: `boundaries.test.ts` (directive, graph, the re-export warning,
references, every refusal with its path, the depth limit, `scriptJson`
round trip of hostile strings and keys, the record filter, the tail, the
token's shape, `<OnlyIfDrawn>` in `crossProps`), `boundaries-dom.test.ts`
(engine output hydrated by `react-dom/client` in happy-dom: no recoverable
error, same nodes, ids equal on both sides, events, slots, forged markers
with and without the token, moved and lone closing comments, a mount that
throws, a failed Suspense, providers across server children, failed
hydration, undrawn and guarded slots) and `boundaries-react.test.ts` (the
marker exchange cut at every byte; for each page shape, the records of the
two renderers equal and the document in the browser equal before and after
the same clicks; the hand-back through the renderer in production mode; an
island and a boundary on one page, and an island among server children shown
later) and `boundaries-dev.test.ts` (the render service of `borgo dev` on the
fixture app, from an app never built through an edit of a client component,
of a server component, a prop that cannot cross and a build refused and
mended: what it answers and which files its documents name, without a
browser).
**Not held by anything yet:** a real browser's parser and React's hydration
in it (happy-dom is not an HTML5 tree builder: the moved-marker cases are
built by hand), `borgo dev` in a browser (its two development bundles side
by side, the reload after a save), the full `review`/`layers-fuzz`
suites after the engine changes, and any fuzzing of `crossProps`, of
`swapMarkers` or of the runtime's marker scan.

**Server children that cross as elements.** A client component is handed its
server children as React elements (`boundaries.ts`, `describer`; in the
browser `build` of `boundary-runtime.js`). What is written of a child is a
fourth place of the boundary's record, in the same script as its props and
through the same escaping (`scriptJson`): a tag, a key, the child's props and
its text. It is a second way for a server component's output to reach
`createElement` in the browser, so it is held to what the first allows:

- A description is a list the server made, and its first place says what it
  is: a string is a host tag, a number one of five kinds. Data is never a
  description: a text is a string or a number, and a list among children -
  whatever it holds, a list shaped like a description too - is written as
  `[0, [...]]`, a list of children. The browser reads a description only
  where the server said one stands, and anything that is not a list is a
  text. Test: "a visitor's text is a text wherever it stands", and in a
  document "a visitor's data among them is text in the browser", both seen
  failing with the wrapping of lists taken out.
- A child's props are crossed by `crossProps`, the function that crosses a
  boundary's own: JSON and nothing else, on objects without a prototype, a
  key named `__proto__` refused. A child whose props cannot cross so - a
  handler, a ref, an element in a prop, that key - is not described at all:
  it stays one slot, markup the browser places and does not read.
- The tag is the string the server component wrote, as in the markup; the
  renderer refuses a tag it would not write before the document exists. A
  client component among the children is named by its place in the page's
  table, found by identity as every boundary is.
- No part of a description is written into markup or into a comment, so
  none of it can open a marker. A marker's text carrying this render's token
  inside a child's text or attribute is text on both sides.
- A server component among the children is called outside the renderer,
  with no hook answering; one that needs the renderer (a hook, `async`, a
  throw) is left to it, as one slot. What it was called with is what the
  page passed it; nothing of a request chooses which function is called.
- Whether a child was drawn is told of markup by the renderer, and of a child
  that crossed whole by whether its props were read (`watching`): a component
  that reads a child and does not draw it is not said. The rule the notice
  stands for is unchanged, and so is `<OnlyIfDrawn>`, which is never
  described: what it holds is not in the document unless it is drawn.

Not covered: what a described child's `dangerouslySetInnerHTML` holds is in
the document twice, markup and script, and is the app's raw HTML in both.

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
  task. Depth is measured (see "Depth"): the renderer goes deeper than
  `react-dom/server` in every shape tried, under Bun 1.5.0 on Windows x64;
  the limits are the stack's and will be other numbers on another runtime,
  platform or stack size, and the test asserts the relation (never shallower
  than React), not the numbers. No test measures worst-case time or memory
  against hostile data sizes.
- **Prototype pollution is tested name by name, not exhaustively.** The
  `polluted` program sets one name of `Object.prototype` at a time, forty of
  them, chosen by reading both renderers for the names they read. A name
  neither list has would not be caught by it; the own-property loops are what
  holds there, and the table above is the audit.
- **A route can still be kept with `react-dom/server` by requests that are
  refused one after the other.** The wait starts over when the renderer has
  rendered the route again; a visitor who sends what is refused at each new
  try, before any other request of the route, still makes it grow. The page
  is correct throughout, and what data alone can make the renderer refuse is
  narrower than it was: not an object as a child, not a portal, not an
  invalid element type. What is left is what the app's own code does with
  data (a hoisted `<title>` drawn only for some rows, a function as a form's
  `action`, a tree deeper than the stack). Not measured under real traffic.
- **A page that hydrates and is refused after the shell** shows that boundary
  rendered by the browser, once per route and waiting period. It is correct
  and slower for that visitor; nothing measures how often it happens in an
  app.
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
