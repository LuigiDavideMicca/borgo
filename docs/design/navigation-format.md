# Design note: the format of navigation by data

Status: **decided, and being built**: steps 1 to 6 of section 8 are done, behind a switch (`BORGO_ENGINE=2` with `BORGO_NAVIGATION=1`): a link between two server pages, or between a server page and a hydrated one, is answered by data, and from one page by data to another what is the same place is changed where it stands. This is what the feature is built from. A reference reader and writer exist for the tests alone (`packages/borgo/test/navigation-format.ts`, `internal/navigation/format_test.go`), and both are held to one file of cases, `packages/borgo/test/fixtures/navigation-format.json`. Where the text and the cases differ, it is a bug of one of the two.

Going from one server page (`hydrate = false`, `BORGO_ENGINE=2`) to another loads a document today. With navigation by data the server renders the same components and sends the **values** they drew; the browser has the literal parts as **templates** from the build, makes or changes the DOM in place, and the client components that stay keep their state.

The rule under everything below: **a wrong page is never shown; a document is loaded instead.** The document always works, so every doubt costs one page load and nothing else.

## 1. Words

- **Template**: the literal elements of one piece of JSX, with numbered **holes**. Made by the build, named by the hash of its content.
- **Answer**: what the server sends for one navigation: lines of JSON, the first one the **header**.
- **Node**: one thing drawn: a text, a template with its values, a list, a client component...
- **Token**: eight characters of `[0-9a-z]`, random, new for each answer, on every line of it.
- **Place**: the path of a node in its answer (section 2.3). It decides what is kept.
- **Tab**: the page in the browser, with the build it was loaded from.

## 2. What an answer is made of

### 2.1 Lines

An answer is UTF-8, one JSON array per line, each ended by `\n` (JSON escapes the line ends inside it).

| Line | Meaning |
| --- | --- |
| `["borgo",1,token,build,route,{header}]` | the first line, always |
| `["d",token,id,template]` | a template the tab may not have (2.5) |
| `["n",token,node]` | the page, exactly once |
| `["i",token,loader,[sheet, ...],{id: [name, client, props]}]` | the islands in the line after it (2.2). React's in a line of their own, whose `loader` is `""` and whose sheets are none; those of other frameworks only in an app that has adapters |
| `["w",token,number,node]` | the content of the waiting part of that number |
| `["x",token,number,digest]` | that part failed: its fallback stays |
| `["go",token,url]` | the visitor is sent to `url`; ends the answer |
| `["load",token,reason]` | load the document; ends the answer |
| `["z",token,lines before this one]` | the end |

The fields of the header, all optional, but a page line needs `tpl`:

| Field | Value |
| --- | --- |
| `tpl` | name of the page's set of templates, 12 hex digits; absent when no page is drawn (2.5) |
| `t` | the set itself, `{id: template}`: there unless the tab said it has it |
| `csp` | the policy of the page as today's props answer says it, left out when empty |
| `code` | `[[number, file, export], ...]`: the client components the page uses. Names of files of the build, never addresses: the tab puts its own asset base before them |
| `js` | `[[script, sheet, ...], ...]`: the client entries of the page, all of which stay (section 8, step 9). Names of files, as in `code` |
| `head` | `{title, lang, meta: [{...}], links: [{...}], ld: [text, ...]}`, after the server's filters (`safeHeadAttrs`, `safeHeadLink`). An `href` is `https?://` or starts with one `/` and no backslash after it: `/\host` is another site to a browser |
| `over` | `[layout, slot]`: an intercepted page, shown in that slot over the page that stays (section 7, rule 8). It has no `js`, `head` or `vt`: those are of the page under it |
| `vt` | view transitions, as in the props answer |
| `i18n` | the messages, only when the tab said it holds another version |

An unknown line, field or kind of node is **refused**, not skipped. The build id says that both halves are of one build, so what is unknown is a mistake and not a newer server. Refused, here and below, means: this answer is dropped and the document is loaded, with a code that says why (`Refusal` in the reference).

The page line is read and checked **whole** before the DOM is touched; so is each `w` line.

### 2.2 Nodes

| Node | Written | Drawn |
| --- | --- | --- |
| nothing | `null` | nothing, but its place is kept |
| text | `"..."`, or a whole number | a text node, by `createTextNode` or `data =` |
| template | `["t",id,...values]` | its elements, value *i* in hole *i* |
| element | `["h",name,{attributes},...nodes]` | an element the build has no template for: a spread, a name or a child known only at run time |
| fragment | `["f",...nodes]` | its nodes; a place for each |
| list | `["l",id,[key,...values],...]` | rows of one template |
| mixed list | `["k",[key,node],...]` | rows that differ |
| segment | `["g",name,address,node]`, for the page `["g",name,address,node,ref]` | a layout, a slot of a layout or the page. `ref`: the number in `code` of the page's `ErrorBoundary` export, or `null` where it has none; an error of a client component of the page that nothing caught costs the page and not its layouts, as in a document |
| waiting | `["w",number,fallback]` | the fallback until the line of that number. Number `0`: a `Suspense` whose content was there in time, and the node is the content |
| client component | `["c",ref,key,props,[[number,path,built,node],...]]` | the component `ref` of `code`, with its server children (2.4) |
| raw HTML | `["r",name,{attributes},html]` | an element, and its `innerHTML` |

**Text.** `null`, `undefined`, `true`, `false` and `""` draw nothing and are written `null`. A reader accepts `""` as nothing and refuses `true` and `false`. Whole numbers up to 2^53-1 are JSON numbers, with `-0` as `0`; every other number is written as the text JavaScript gives it (`"0.1"`, `"1e+21"`), so Go, a browser and a log never disagree on a digit. A `Date` is not a child in React either; one an app formatted is a text. Texts are written as a parser would have left them, so that a page reached by a link has the DOM of the document: `\r\n` and `\r` become `\n`, NUL is dropped (U+FFFD in an attribute, a `<textarea>`, a drawing or a formula), half a surrogate pair is U+FFFD.

Two texts side by side are two text nodes, one per place, with no comment between them.

**Attributes** are text or a whole number; `null` is an attribute that is absent and `""` one that is empty. The server has already turned React's names into HTML's (`className` to `class`) and `true` into `""`, or `"true"` for `aria-` and `data-`. `style` is the text the document would have. All are set with `setAttribute`, by the document's own rules; `xlink:href` and `xml:lang` with their namespaces. **Never as a property**: a field that is typed in keeps what is in it, and its default changes.

**Lists.** A key is a text or a whole number, and `1` and `"1"` are one key. The writer gives a key that comes twice to the first row, and `null` to the others; a reader refuses one that comes twice. An element with a key that stands in no list is a list of one, `["k",[key,node]]`: under another key it is another element. Rows without a key are told apart by their order among the rows without one. Changing a list: rows whose key is gone are removed, the rest are moved to their order, new ones are made. A row that is moved keeps its nodes.

**Conditions** need no kind of their own: `{open && <p/>}` is a hole that holds `null` or a node. Something that is `null` on one side of a refresh and drawn on the other moves nothing beside it.

**Namespaces** are the place's and never the answer's word: under `svg` elements are SVG, under `math` MathML, under `foreignObject` HTML again. One template can therefore be drawn in both. Server children of a client component are made when it shows them, in the namespace of where it does.

**Tables and other trees a parser would change** need nothing: no parser runs. The document of such a page differs from React's tree today, and `borgo dev` already warns about it.

**Raw HTML** is only `dangerouslySetInnerHTML`, only in its own element. Its nodes have no places: when the text changes, all of them are replaced; when it does not, none is touched.

**`useId`** of a server component starts with the token of its answer, so two answers in one page cannot give one id twice. An id that differs is an attribute that differs. Client components have the ids React gives them in the tab.

**`<Island>`** is drawn like any element: its marker with `data-borgo-island` and `data-borgo-iid` (its place, and the number of the drawing there after the first: a skeleton and its content are two islands), and in it what its component drew on the server. Its name, when it starts and its props are its **row**, in the `i` line before the line that draws it; a marker without one is an element and nothing else. The browser makes its root anew (`createRoot`, not `hydrateRoot`: the two texts side by side of an answer have no comment between them), and from then on what stands in it is the island's: a later answer does not touch it, and one whose row says another word replaces it whole. The file that starts islands is one for the app; the document says its name beside the id of the build, so an answer need not.

**An island of another framework** ([Islands of another framework](adapter-islands.md)) has a marker too, `["r","div",{"data-borgo-island","data-borgo-iid"},html]`, and a row, in an `i` line of its own. That line has the file of the islands' loader, which is imported if the tab has not got it, and the stylesheets, which are waited for (three seconds at most) before anything is drawn. A row is written only for a marker that is in the line: an island that was rendered and thrown away, or that waits, is not told. The applier hands the loader the element it made and its row; the loader mounts what it was handed, once it is in the document, and nothing else.

**`<CsrfField>`** is written without its value. The browser fills it from the cookie, as `csrf.go` lets it (the double submit). A value on the wire is refused. A tab that has no such cookie yet loads the document, which gives it one.

### 2.3 Places, and what is kept

A place is written as a path: `/` and the number of the hole or child; `/k"key"` or `/#n` for a row; `/g"name|address"` for a segment; `/w` for the content of a waiting part and `/w~` for its fallback; `/s[path]` for a slot of a client component. **A node of the new answer is the same node as an old one when three things agree: the place, the kind, and the name** (template id, element name, or `ref` and `key` of a client component). The same: changed in place, state kept. Otherwise the old one is removed, its components unmounted, and the new one is made. `kept` in the reference computes this and the cases under `then` hold it.

- **A segment** is named by the build and by its address. A layout's address is empty, or the parameters it reads of its own path; a page's is its pathname without the query. So `/tasks?sort=due` keeps what `/tasks` holds, layouts stay from page to page, and `/tasks/2` never inherits what was typed at `/tasks/1`. The page in a **slot** has the parameters of its own file's path, so a `default.tsx` stays and an `[id].tsx` does not; a page **shown over another** has its pathname. Each of them is one opaque child (`Kept`) where a layout hands it to a client component: a provider around `{children}` would otherwise be described to that component node by node, and the segment lost.
- **Another query is the same page, and a form that posts is anew.** `/edit?id=2` in the place of `/edit?id=1` must not send what was written for 1. Nothing is compared. When the page's line has another address than the page on screen, the forms that post (`method=post`, or a control with `formmethod=post`) are looked for before the change, in the whole document: in a page over the page only its own. A form a client component drew is not one of them: React's elements are told by React's own property on them, and those made of what the page gave a component carry a mark (`borgo`, a function, in no attribute). One with `data-borgo-keep` is not either. Each of the others goes back to what its attributes say, with the controls that are its by `form=`, and those with a `form=` that finds no form. Then, in the same commit as the change, every place in such a form is drawn again, and an element React made gets another key. A form that was there and posts only from now on is drawn anew by a second commit. A part still to come that holds such a form or control, in the document or in a portal, shows its fallback; other parts go on showing what they had. Files and passwords are emptied before the change. The same where a layout stays and the pathname changes; a page read again at the same address, and a part that comes later, are left alone (decision 53).
- **A client component** gets its new props by a render of the same React element, as from any parent. `key` starts it anew.

A page segment that shows its error is made anew. An `<Island>` whose row says another word is another island: what is in it is its own, and an answer does not change it. Its words are its name, `client` and its props. Its scope (`data-borgo-iid`) is not one: it has the token of the answer in it, and the island of a layout stays from page to page. The marker's own attributes follow the answer, as any element's do; what is in it does not, nor do the ids its root was started with.

The server renders **all** layouts for every navigation and sends them. It does not ask what the tab has: the answer would be the client's word (and half a page of the last user after a sign-in).

**What is drawn for the first time after a document.** The tab has the document's DOM, not a tree of places. It is not walked to guess one: that would bind by position (section 5, invariant 3). The first answer makes the page anew, and its client components start again (section 8, step 7). Between two answers the browser has the tree, and changes in place. What is lost on that first navigation - the state of a layout's component, the scroll of an inner box, a field of a server form - is lost on every navigation today.

### 2.4 Client components and their server children

`props` is what `crossProps` lets through today, as plain JSON: no functions, 128 levels, `__proto__` refused. A server child is not among them. It is a **slot**: `[number, path, built, node]`, where `path` is where it goes in the props (`["children"]`, `["items",0]`). The number is the slot's own in the whole answer. The path must be vacant: no prop of that name, or a `0` in a list. So a prop's data can never be taken for a slot, nor a slot for data.

- `built` 0: a node. The component places it and does not look inside.
- `built` 1: children the component reads (it uses `Children.map` or `cloneElement`), as React elements by their React props: `["e",name,key,props,...]`, `["e","",key,{},...]` for a fragment, `["a",...]` for an array, `["s",number,node]` for a child that is only placed (and `["s",number,node,key]` for one that has a key: a component may read it), and texts, numbers, booleans and `null` as they are. Which of the two is what the renderer already decides for the document.

**What a component does not draw.** `<OnlyIfDrawn>` promises that its children are not sent when no component draws them. So when a page has one, the client components around it are rendered on the server for a navigation as they are for a document, and a slot that was not drawn is written with `null`. Without one they are not rendered for a navigation at all, which is where the time is saved.

Such a page is given up as it is and made again with its client components rendered, the first time an answer meets one (and, by the same road, when a server component among the children of one reads a context that is not borgo's own: that component may provide it). From then on the server knows it of the page. Its lines all leave together, when the last of its parts is ready: whether a component draws what it was given is not known before. If the first time is after the page line, the answer ends with `load`.

What a component does not draw outside `<OnlyIfDrawn>` is sent, as in the document. Its error is its own there too: `null`, and an `x` line.

At most 100 client components stand in one another (`DEEPEST`), as in a document.

### 2.5 Templates

`[number of holes, ...parts]`. A part is a literal text, the number of a hole, or `[name, {attributes}, ...parts]`; the value of an attribute is a text, a hole, or `["/tasks/", 0]`, a list of texts and holes. JSON, **not HTML**: elements are made with `createElementNS`, and there is no index path into something a parser built. The number of values must be the number of holes, and each hole must be used.

An attribute that takes a URL may be split into parts only after a literal that settles what kind of URL it is (`https://...`, or starts with `/`, `#` or `?`). Any other is one whole hole. The joined value is checked all the same. (The build of step 1 never splits: every value that is not a literal is one hole. A reader takes both.)

Templates are the second output of the pass that writes the HTML pieces of the renderer, with the same hole numbers, and the build compares the two: an element whose HTML is not exactly what its template says is no template. So the elements with rules of their own (`input`, `select`, `textarea`, a `pre` that begins with a line end), one that would carry a `nonce`, an `on...` attribute, one name twice or the CSRF value, and JSX written between the tags of a component that is not the page's own are drawn as `h` nodes.

A template's id is 8 characters (48 bits of its SHA-256); two templates with one id stop the build.

Each route has one set, named by a hash of what it holds (12 hex digits). It holds the templates of the page and of its layouts that are drawn **whatever the data is**. The first answer that draws the page brings the set in its header (`t`); the tab keeps it, says in `X-Borgo-Tpl` which sets it has (the last 20), and is then told the name alone. A copy kept for everybody always has the set in it. Any other template comes with the answer as a `d` line, when it is drawn. A `d` line may not replace a template of the set, and it belongs to its answer: the next one brings its own again.

"Whatever the data is" is what the build can prove, and what it cannot prove travels. A template is in the set when it is reached from the page, or from a layout, by these steps alone:

- the component has **one** `return`, a statement of its body itself, or is an arrow with an expression. A second one anywhere (an early return, a `switch`, a loop, `try`) and nothing of that component is taken. A `throw` is no matter: outside a waiting part it takes the whole answer, which then names no set;
- from there through elements, fragments, arrays, types and React's own transparent wrappers. Not through `?:`, `&&`, `||`, `??`, a call, a variable, a prop, `Suspense` or `Activity`;
- into a component named by a tag whose name is bound once in its module, found through imports and barrels. Not one given as a prop or chosen at run time, nor a `"use client"` module, nor a package;
- into what stands between a component's tags only if that component, by these same rules, draws its `children`, and never writes to them or hands its props on whole;
- into the page only if every layout around it draws its `children` so. A layout that may show a sign-in form instead hides all that is inside it.

A template drawn both under a condition and not is in the set. A text imported from another module is a value in a hole, never a literal.

**No literal text of a page is in a public file.** The sets are in `.borgo/navigation.json`, which is not served, and leave the server in an answer that draws the page to whoever is asking. (Until step 7 they were files under `/assets/`, protected by a name nobody could guess, and cost a second round trip the first time a route was opened; section 8.) *Tests*: `navigation-app.test.ts` builds an app with a page behind a guard and looks for its words in everything under `public/`; the endpoint's: a refused, redirected or failed answer has neither `tpl` nor `t`; the cases "a set of templates ...".

There is no table of routes in the browser: the patterns of server pages stay out of the bundle, as `X-Borgo-Held` already takes care.

### 2.6 What never travels

`script`, `style`, `link`, `meta`, `base`, `html`, `head`, `body`, `frameset`, `noscript`, `template`, and `title` outside SVG. A page that draws one below its layout answers `["load",token,"element"]`; the build knows most of them and says so. Raw HTML that contains `<script` or `</script` answers `"raw"`: in a document that script runs, with `innerHTML` it would not, and the page would be another one. The word anywhere in it is enough, since no code of borgo's reads HTML.

The document, its `<html>` and `<body>` are the root layout's literals, and stay. A root layout whose attributes on them depend on data answers `"element"`.

## 3. The bytes

**JSON, by position.** Measured on pages of `site/` and `examples/tasks` (60 tasks) that were built and served; raw bytes / gzip -9. *Answer* is this format with its header; *set* is the templates of the page, sent once to a tab.

| Page | Document | Props JSON | Answer | Set | HTML, µs | Answer, µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| site `/` | 61,521 / 15,206 | 2,294 / 880 | 34,937 / 10,390 | 17,041 / 5,399 | 165 | 483 |
| site `/docs` | 32,428 / 9,101 | 16,733 / 5,983 | 21,934 / 7,630 | 3,197 / 1,484 | 129 | 244 |
| site `/docs/client-navigation` | 82,650 / 22,434 | 68,781 / 18,901 | 79,588 / 21,245 | 3,665 / 1,505 | 118 | 457 |
| site `/docs/cron` | 42,405 / 11,271 | 28,364 / 8,006 | 38,690 / 10,113 | 3,665 / 1,505 | 134 | 356 |
| site `/changelog` | 161,623 / 47,440 | 148,061 / 44,302 | 155,414 / 46,185 | 3,338 / 1,489 | 48 | 318 |
| site `/benchmarks` | 23,919 / 5,783 | 4,273 / 1,426 | 11,769 / 3,895 | 4,183 / 1,885 | 83 | 152 |
| site `/privacy` | 17,531 / 5,157 | 118 / 122 | 5,493 / 1,475 | 8,726 / 3,569 | 28 | 69 |
| site `/showcase` | 19,371 / 5,225 | 120 / 123 | 7,880 / 2,077 | 6,022 / 2,375 | 42 | 110 |
| tasks `/` | 20,550 / 2,868 | 12,994 / 1,467 | 4,937 / 1,357 | none | 56 | 104 |
| tasks `/tasks/1` | 10,342 / 2,138 | 3,546 / 780 | 7,323 / 1,405 | none | 21 | 99 |
| tasks `/about` | 2,282 / 1,004 | 480 / 339 | 1,369 / 611 | 702 / 388 | 5 | 14 |
| tasks `/en/blog` | 2,253 / 909 | 958 / 556 | 1,716 / 724 | 527 / 290 | 3 | 9 |
| tasks `/islands` | 3,121 / 1,338 | 482 / 340 | 1,510 / 636 | 856 / 465 | 4 | 14 |

These are the shipped writer's (step 3), with the sets the build makes. The two times are the render alone, of the same elements, one after the other in one process; the loaders, the proxy and gzip are the same for both. Making today's props answer of the same data is a `JSON.stringify`: 0.2 to 45 µs. Tasks `/` and `/tasks/1` are hydrated pages and are not navigated by data: they are here as if they were, all their templates in the answer, to compare with what people have now. On a page that small the answer is **larger** than the props.

What this says: against the document, 3% to 71% less after gzip, by how much of the page is prose. Against today's props, more nearly everywhere: 4% to 28% on pages of prose, two to seventeen times where the text is in the code (props leave it in the JavaScript chunk, which a server page does not have), and a little less on a long list, where only the columns that are drawn are sent. To write one takes two to seven times the HTML of the same page, and stays under half a millisecond. **The gain is not bytes. It is that the page is not thrown away, and that no component code is sent.**

- *A binary format* would save part of what is mostly text already, and costs a decoder; `JSON.parse` costs none.
- *Numbering every value* (`{"0":...}`) costs 0.3% to 25% more, 13 to 400 bytes, and catches nothing the count of holes does not: inside one JSON value nothing can come between two entries. Everything that binds two **different** lines or slots has its number and token.
- *HTML* would need the parser, and with it everything section 5 removes.

**Escaping** is `JSON.stringify`'s. The answer is not HTML and is never put into any, so `<` stays as it is.

**Streaming.** The header and the page line leave as soon as every part outside a `Suspense` is ready; `w` and `x` lines as their parts are, in any order; `d` lines before what uses them. A waiting part may stand in another's **content** and not in its fallback. Its number is used once in an answer.

**A kept answer with parts.** A page that is kept with [live parts](component-cache.md#navigation-by-data) is answered by the front from two sides: the copy has the lines up to the page's, where each live part is a part that waits, and the `w` lines come from a draw for the visitor. It is one answer to the reader: the same token, numbers used once, and a `z` line that the front counts. The ids of a part begin with the token, `l` and its number, so they meet no other; while it is drawn they begin with a word nobody knows, and the token is taken out of what the part itself says ([why](renderer-threat-model.md#server-pages-borgo_engine2-what-of-the-layered-mode-is-reachable)). The parts that are ready with the page are in the same write.

**A cut answer.** No `z` line, a last line without its `\n`, a wrong count, or a part that never came. Before the page line has been applied nothing was touched: the document is loaded. After it, the page shown is right and its waiting parts are not: the document is loaded, unless something is typed on the page. Then the fallbacks stay, and the load waits as `docs/design/mutations.md` describes for a page that must be loaded.

**Limits**, checked by both sides. The writer that meets one answers `"limit"`; the reader refuses.

| Limit | Value | Why |
| --- | ---: | --- |
| one line | 16 MiB | the largest page measured is 0.15 MiB |
| brackets in one another, per line | 500 | counted by a loop **before** `JSON.parse` and before anything recursive sees it. The reader still passes at 600 with half of V8's default stack and fails at 700; Chromium's HTML parser stops at 512 |
| nodes in an answer | 200,000 | |
| waiting parts | 1,000 | |
| client components in one another | 100 | the engine's |
| levels of a component's props | 128 | the engine's |

*Measured with the applier* (`e2e/navigation-client.e2e.ts`, "the deepest answers"; Chromium 161, Firefox 162, WebKit 27.2): 498 elements in one another, 494 in a server child, 100 components in one another and 99 whose last makes its child anew in an `<svg>` are all drawn with half of the stack spent before React is called. Firefox and WebKit still draw them with nine tenths spent; Chromium gives up on the 494 in a server child between one half and three quarters, and then the document is loaded and the tab lives. The limits stay. What the limit does not hold back is Chromium's own layout: some 200 **block** elements in one another end the tab there, in a plain document too, so refusing them here would load what ends it.

## 4. Requests, builds and caches

`GET <the page's address>&__borgo=nav&__borgo_build=<id>`, with the headers `X-Borgo-Nav: 1` and `X-Borgo-Tpl` (the sets of templates the tab has), and `__borgo_i18n` as for props. `__borgo_from`, the address the tab is on, is there only for a link that may open over it: the server looks both up in its own table and says `over`, or answers the page (decision 20). Answered with

```
Content-Type: application/x-borgo-nav; charset=utf-8
Cache-Control: private, no-store
X-Content-Type-Options: nosniff
Cross-Origin-Resource-Policy: same-origin
X-Borgo: nav
X-Borgo-Who: <18 hex digits, where there is a session or a tenant>
X-Borgo-Code: <the file of the page's components, where it has any>
```

The status is the page's (200, 404, 401, 403), and the answer is applied for those. Any 5xx is a document load.

**Who may ask** is decided by the front, behind the app's own middleware and before a cache, a moved address or the render service, and again by the render service:

| Request | Answer |
| --- | --- |
| without `X-Borgo-Nav: 1`: opened, linked to, an image, a cache that fetches it | 400, plain text, `no-store`; nothing is rendered |
| with the header and a `Sec-Fetch-Site` that is not `same-origin` | the same |
| a method that is not GET or HEAD | 405 |

**What answers in the page's place**, and where the document would say it: another build, before any loader runs, is `load build`; `hydrate` and `entry` too are told before a loader. A redirect - of `redirects.ts`, of the app's middleware, of a guard, of a loader, of the language - is `go` with a 200, and a relative one is read from the page's address. `notFound()`, and an address no page has, are the app's 404 page as an answer. Any other `Response` of the app's is `load error` with its status, its cookies and nothing else of it. An error is `load error` with the document's status, 500 or 503: the app's `_500` page is the document's to show. An answer that draws no page has `""` for its route and names no file.

**What the app is told** is the page's own address: a loader, a guard and `middleware.ts` see neither the four names a navigation adds nor its header, so a page that draws its address, or sends to a sign-in with the way back in it, is the document's.

The header's `head` is what the document's head has of the page, after the same checks; `csp` is the page's own part of the policy as `csp.ts` keys it; `i18n` is what a props answer says, without the messages where the tab says it holds them; `over` waits for step 8.

**The build id** is a hash of the version of this format, the names of all sets of templates, and the names of the client components' files: exactly what the two halves must agree on. Neither id of today will do. `build` in the props answer is the name of `client.js`, which a change of a server page leaves as it was, and which an app of server pages alone need not have. `build` in `build-output.json` is random for each build, so two instances that built the same source would never agree. With a hash of content a deploy that changes only a loader or an API keeps open tabs working, which is right: what they are sent is still for the templates they have.

The id is written in the document, in one of its own scripts, with the names of the files a tab may ask for: `window.__BORGO_NAV__ = [id, nav-….js, client-….js, islands-client-….js, b-runtime-….js]`, a 0 for one the build does not have. A server page with a client component says it, and a hydrated page; one with nothing hydrated does not, nor one that runs client entries. A tab reads it once, at its start: the script goes with the page. It is sent with each request, compared by the server **before it runs a loader**, sent back in the first line, and compared by the tab.

| Situation | What happens |
| --- | --- |
| Tab older than the server (a deploy) | the server answers `["load",token,"build"]` before rendering; the document is loaded, and the tab is on the new build |
| Tab newer than the server (rollback, or the old instance of a rolling deploy) | the same: ids are equal or not, there is no order between them |
| A server from before this format | it does not know `__borgo=nav` and answers a document: the content type is not ours, and the address is loaded |
| Two instances, different builds | each request is decided by the instance that answers. At worst every second link is a document load until the deploy ends |
| The answer agrees, but a component's file is gone or fails | document load. A file of the build is named by its content, so one that arrives is the right one |
| The document that is loaded comes from the other build | it is a whole page with its own id: nothing to do |
| **Tenants**: a tab of one, of a configuration that is no more, or of a domain that has moved | in an app with tenants the id is a hash of the build and of the stamp of the tenant's configuration: the same `build`, whatever else the two pages have in common |
| **`borgo reload`**, with tabs open | a navigation is answered by the build that is served when it comes, and by it to the end. The same id: the tab goes on by data. Another one: one document, as after a deploy. The files the tab may still ask for - the reader, the entries of its pages, those of `client/` with their sheets - stay for the build served before |
| A reload to a build without navigations, or from one | the front has no switch of its own: each build's table of pages says it (`navigates`), so the build that is being made ready, one that is refused and the one that ends each answer as they were built |
| Load after load | a navigation loads a document at most once, and the document needs no second request: there is no loop |

### Caches

- The page cache of the front (`isr.go`) keeps an answer only where it would keep the page's props, under its own key: the page's query as the page declares it, `__borgo=nav`, the build id and the version of the messages, each in one spelling (`navigationKey`), and after them a `#`. The front refuses a page's address with one in its query (400), which only a client of somebody's own can write, so no address of a document has the key of an answer. It never keeps one that draws no page - an id a visitor made up is not a copy each - nor a render that is not of the kind that was asked for (`notTheAnswer`). The token in a kept answer is then shared, as the one of a kept document is: it tells answers apart and is no secret.
- Every check that reads **HTML** to decide whether a page may be shared (`csrfFieldRe`, nonces) reads nothing here. The format carries neither, and the writer reports "this drew a `CsrfField`" as a fact, not a pattern. It is complete when the last line is out, and a shared render is read to its end before anything of it is sent.
- A CDN, a mirror and a service worker never keep one: `no-store`, and the tests on `Has("__borgo")` that are there. What the app's middleware or `next({ headers })` says of caches and of the content is said of the document, and does not reach the answer.
- `Vary` is not what holds this: the address is another one, and without the header it answers nothing.

## 5. Security: what must hold

Each has its reason and its test. *Case* names are of the shared file; a *step* is one of section 8, for what a reference that draws no page cannot show.

1. **A value that is not drawn is not sent.** Loaders return whole rows. The writer is given what components **returned**, never what they read: no props of server components, no loader data, no "columns the component reads" (the prototype sent `row.salary` for `{row.salary > 1000 && <b/>}`). Literals too: 2.5. *Cases*: "of a loader's object, only what is read", "a template the page draws only sometimes". `navigation-writer.test.ts`: every server page of `examples/tasks` with a word of its own in each field of its data, and in one more field of each object; what a component reads, a condition, an error, a part that failed, a slot that is not shown.
2. **Nothing is parsed as HTML but the raw node.** Text is `createTextNode`, attributes `setAttribute`, elements `createElement` and `createElementNS`; `innerHTML` occurs once in the applier. A value cannot change its kind: an object where a node goes is refused. *Cases*: "markup in a text is a text", "data in the shape of an object", "a node where an attribute goes", "a kind nobody knows". `navigation-client.test.ts` counts the sinks in the source; in the browser each of them is made to say when it is used, on an answer of hostile texts.
3. **What binds two things names both.** A late part, a slot, an end: number and token, each used once, checked. Nothing is bound by what is next to it, by order or by count. The security reviews of the document's markers kept finding this one class of hole; here there are no markers, and this keeps it so. *Cases*: all under "bindings".
4. **A tag, an attribute and a URL are allowed or refused as in the document.** One function on the server (`sanitizeURL`, the attribute names) for both outputs, and the reader refuses again: `on*`, `nonce`, `javascript:` whole or joined from parts, the elements of 2.6. `style` goes through `setAttribute`, so the page's policy decides on it as on the document's. *Cases*: "hostile values". `navigation-writer.test.ts`: attributes and values drawn both ways.
5. **The policy is the document's.** A tab cannot change its `Content-Security-Policy`. Another `csp` than the tab's is a document load. No nonce travels: a component's file is loaded by `import()` from the tab's own asset base. *Cases*: "another policy", "a component from another site".
6. **Permissions are asked again for each answer**, by the same guards and the same `can`. Undecided is a 503, and the document load shows the error page; refused is the page's own 401 or 403. An answer that asked is refused by the page cache, as today. Prefetching asks too, and gets the same answer. *Test*: `navigation-doors.test.ts` asks 96 addresses of one app - guards, layouts, slots, loaders, the app's middleware in Go and in TypeScript, `//borgo:permit` that says yes, no and nothing - as seven visitors, each address as a document and as an answer. Whatever refuses the one refuses the other, with its status; nothing ran for the answer that did not run for the document; a refusal names no file, no component and no word of the page's.
7. **An answer is nobody else's.** `private, no-store`, its own key in the front's cache with scheme and host or the site's id as for props, so no other visitor, tenant or site is served one. A copy asked for by a shared render is of nobody. *Test*: `navigation-tenants.test.ts`, two tenants and a third that comes and goes, kept pages and not, many at once, a name nobody has, a store that is down; `navigation_test.go`, the front alone, 200 requests of two tenants for one page by both doors.
8. **A page is never changed into another visitor's.** The front says whose each answer is in `X-Borgo-Who`: a keyed hash of the tenant and of the session as it is written (`WithSession` of the app's middleware before the cookie), none for nobody. It is said of the request, so a kept answer has the asker's. The tab changes a page in place only where the word is the one of the page on screen. After a sign-in, a sign-out, another account or another tenant everything is made anew, layouts and client components too; a session that is only renewed keeps its word. *What it does not see*: an app with sessions of its own that never says `WithSession`. There the server's part is the new visitor's, as always, and a client component of a layout keeps its state, as on hydrated pages today. *Test*: `navigation_test.go`, `navigation-router.e2e.ts`.
9. **An answer is never a document, nor a document an answer.** Opened as a page, the address gives a 400 in plain text (a browser does not send the header); the type is not one a browser shows and `nosniff` holds it. A document read as an answer fails at its first line. *Cases*: "a document in place of an answer", "today's props". *Test*: `navigation_test.go`: both orders, a cache that keeps by address and ignores `Vary`, a mirror, queries written to be taken for the other one, a render service that sends the wrong kind; without the header, in both test files.
10. **Another site cannot read one.** The header makes a cross-origin request ask first, which borgo's front refuses without `cors`; `same-origin` resource policy holds `<script>` and `<img>`. A browser's `Sec-Fetch-Site` that names another site is refused even with the header, so an app that lets another origin write it opens nothing by that. An answer sets no `borgo_csrf` cookie and holds no token: the field is drawn without a value and the tab fills it. *Test*: `navigation-served.e2e.ts`, a page of another site that asks in four ways; `navigation-doors.test.ts`.
11. **An error says a digest.** `["x",...]` takes `[\w-]{0,64}` and refuses anything else, `load` a word from a fixed list; the reason is in the server's log. `borgo dev` loads the document, which has the overlay. *Case*: "an error's words in place of a digest".
12. **Being sent elsewhere is checked twice.** `go` is `https?://` or starts with one `/`, with no backslash, space or control character. To another origin it is a plain navigation of the browser's. *Cases*: "sent to ...".
13. **Hostile data costs a refusal, not a page.** Limits before recursion; tables without a prototype or read with `hasOwn`. *Cases*: "limits", "a template by the name of a method", "a slot into a prototype", "`__proto__` in the props".

What it does not defend: whoever controls the server's answer controls the page, as with a document. The reader's checks are there for data that finds a hole in the writer, and for bytes from the wrong place.

## 6. When a document is loaded instead

Found by the **browser before asking**: a page whose path the tab has not shown, unless the visitor came to its link 75 milliseconds before the click or it is a step through history (section 8, the rule); a page without `BORGO_ENGINE=2` or without a build id; a page with nothing hydrated (no entry runs there, and it stays without JavaScript); a link the client router already leaves alone (another origin, `target`, `download`, a modified click, `data-borgo-native`); a page that loaded, or a target that asks for, a client entry (`scripts`) that does not say it can stay.

Said by the **server**, with `load` and one of these words: `build`; `element` and `raw` (2.6); `limit`; `hydrate`: the page is hydrated as a whole and belongs to today's router; `entry`: it asks for a client entry that does not say it can stay; `error`: the render failed before its first line, or a component gave something this format has no node for. Before the page line nothing was shown. `load` may also be the **last line of an answer whose page line has gone**: a late part goes beyond a limit, draws an element of 2.6, or is the first of its page to need its client components rendered (2.4). The tab loads the document then as for a cut answer.

Found by the **browser in the answer**: no answer (a reading nobody asked for gives up after 15 seconds and leaves the page, as today); a 5xx; another content type; any refusal (`utf8`, `json`, `frame`, `order`, `version`, `build`, `token`, `truncated`, `count`, `node`, `template`, `holes`, `value`, `key`, `name`, `attribute`, `url`, `html`, `number`, `slot`, `component`, `limit`, `csp`, `csrf`, `props`); a file of templates or a component that does not load; an exception while the DOM is changed. A page on screen whose nodes another script has moved or taken away (a translation puts each text in an element of its own) is not changed: it is made anew, from the same answer, and no document is loaded.

`over`: the answer is of a page shown over another, and the slot it goes in is not on the page, or a part of it will not come: the document is that of its address, so the whole page.

An exception while the DOM is changed is the only thing that can leave half a page on screen, for the time of the load: the applier stops and calls `location.replace`. Each is counted, with its word, in `borgo_navigation_documents_total{reason}`. The tab says it as it goes: `?__borgo=nav` of the address it leaves, with the word in `X-Borgo-Nav` in place of the `1`; the front counts a word of its list, answers 204 and renders nothing, and refuses any other. The browser's own words are `cold`, `address` (a file, an api, too many redirects), `network`, `answer` (not one of ours), `elsewhere`, `over`. Not counted: a link the router leaves alone, and a page loaded after a mutation, which was no navigation. (`borgo dev` has no navigation by data, so there is no console to tell.)

## 7. How it behaves

What the router of hydrated pages does today is what this does too, by the same code (`mount.ts`, taken apart in step 5). Only what differs or needs a rule is written out.

1. **Scroll**: to the top, or to the hash, after the page line is applied; back and forward restore what `sessionStorage` holds for the entry. A page that is still waiting for parts restores as far as it reaches and once more when its last part is there, unless the visitor scrolled meanwhile.
2. **Focus**: one rule for both kinds of page. On another page it goes to the `h1` or the main part and the title is announced, also from an element that is kept: after a click in the menu of a layout that stays, somebody with a keyboard or a screen reader is in the new page and not still in the menu. It is not taken from a field somebody types in, and a query that is replaced, or stepped back to, moves nothing; there an element that is kept keeps it, with its selection, and one that has to move does where the browser can move a node (`moveBefore`). (Hydrated pages leave it too on a step back between two addresses of one route; here the element that had it is gone with its page, so it goes to the title.) A late part never takes the focus.
3. **What is being typed**: attributes and never properties (one but: `muted` is a property too when the element is made, since a browser reads the attribute from its parser only), so a kept field keeps its text, selection and composition; one that nobody touched follows its new default. A `select` whose choice is the visitor's keeps it: an `<option selected>` that comes would take it. A **refresh** nobody asked for (after a mutation) waits until nothing is typed if it would have to make the page anew, which only the first after a document does.
4. **History and bfcache**: an entry holds its address, not its answer: going back asks again, as with props. A page out of the bfcache comes back alive with its tree, and nothing is asked. While going back, the old page stays until the page line.
5. **View transitions**: as today, opt-in; the DOM is changed in the callback of `startViewTransition`, **after** the page line was checked, and scrolled there. Late parts come after it. Both pages must ask, of whichever kind they are, and it must be another page; none runs for a visitor who wants less motion. A navigation that comes before the callback has run takes the page over, and the callback then draws nothing. A transition that is skipped changes nothing.
6. **Prefetch**: on hover, focus and touch, with `X-Borgo-Prefetch: 1`, 10 seconds and 16 answers, as today. A prefetched answer is held as it comes, and read, checked and drawn by the click. The file of the page's components is fetched with it (and not run): the front of the answer names it in `X-Borgo-Code`. All are dropped when the window loses the focus or is hidden (who signs out elsewhere has gone there), when an app's code calls `navigate()`, and they go by the visitor's form token, so another token has none.
7. **Overtaken**: each navigation has a number, and a later one aborts the request of the one before. A line of an answer that is no longer the current one is dropped, waiting parts too. Going away from a page that still waits aborts its answer; until the next page is there its parts go on coming.
8. **Intercepted routes and slots of a layout**: a slot is a segment. `over` names the layout and the slot: only that segment is changed, the page under it stays with its state and its address is remembered. Closing the modal goes back. A reload gives the whole page. It is between two pages of one kind: a server page over a server page, by data; a hydrated one over a hydrated one, as before. From one kind to the other the page itself is shown. Section 8, step 8, says how it stands.
9. **A mutation during a navigation**: the reading that follows it waits for the navigation. An answer asked for **before** the mutation's answer came does not cover it, so the page is shown and read once more (`docs/design/mutations.md`, the same clock). A reading that a mutation asked for changes the page or leaves it: no server, an error, a redirect, a page that is gone leave it as it is, still marked as old. Where it could only be drawn anew - the page came as a document, another visitor, another build - nothing is touched until nothing is typed in it. `X-Borgo-Held` says the route in the header's words, `=/path`, as server pages do.
10. **Loading, per segment**: a slot's or a page's `Loading` is the fallback of a waiting part. While a navigation has no answer the old page stays, as today. Where the **same place** waits again the content on screen stays, with what is typed in it, until the new one comes, and the fallback is not shown; if the part fails (`x`), the fallback takes its place.
11. **Client components**: those that go run their clean-ups before the new nodes are in; all changes of one line are one React commit. One that waits for something in the browser (`use`, `lazy`) and has no `Suspense` of its own holds back only the part it stands in: the page between its layouts, or a waiting part, whose other nodes are shown (decision 17).
12. **Forms** post and load a document as they do now. An action answered in this format is for later (step 10).

## 8. What it touches, and the steps

| Section | Code of today |
| --- | --- |
| 2.5 templates | `ssr-string/transform.js` (the pass is there; its output today is pieces of HTML, so this is a second output of one analysis), `build.ts`, `boundaries-build.ts` |
| 2.2, 3 the writer | `ssr-string/engine.js`, `static-runtime.js`: the same walk with another sink; `boundaries.ts` (`crossProps`, slots, `OnlyIfDrawn`) |
| 2.3 places, moving | `boundary-runtime.js` (`box` is an object between two comments that reads its parent when asked, so its nodes may be moved), the records |
| 4 the endpoint | `server.ts`, `util.ts` (`runPropsRequest` is its model), `page-middleware.ts` (what a redirect of the app's middleware is for the props door), `isr.go` (`propsQuery`, `interceptedQuery`, `csrfFieldRe`), `front.go`, `build.ts` (the id) |
| 5.6 permissions | `permissions.go`, nothing new |
| 7 behaviour | `mount.ts`, `mutation.ts` |

Each step is up to a day of an agent, is reviewed alone, and leaves the switch off until step 8. The switch is `BORGO_NAVIGATION=1` beside `BORGO_ENGINE=2`; without it a build is byte for byte what it was. It does nothing under `borgo dev` and in an export.

1. **Templates from the build**: the second output of the transform, the sets, which templates are unconditional, the build id. Test: template and values drawn give the DOM of the HTML renderer, for every component of its corpus. *Done*: `navigation-templates.js`, `navigation-build.ts`. The id of the build is a hash of the format's version and of the names of the sets and of the components' files, 16 hex digits, in `.borgo/navigation.json` with the set of each route. It is one for LF and CRLF sources but where a client component has a line break inside a quoted JSX attribute: the bundler keeps the CR, the component's file is another one, and tabs of the other build load a document. The files of `examples/tasks` are 268 to 465 bytes gzip, those of `site/` 1.5 to 5.4 kB, and the build of `site/` is about 0.2 s longer (3.1 to 3.2 s).
2. **The endpoint**: the request, header, id, statuses, `load`, cache keys, cross-origin, tenants, permissions. *Done*, after steps 3 and 4 and so with real pages: `navigation-server.ts` is the door in the render service, `navigation.go` the front's part. How it stands:
   - **It is the props' door with another answer.** `server.ts` asks it where it asks for props, after the same middleware, guards and loaders; `pageParts` in `util.ts` makes the head, the language and the providers of a page for the document and for the answer.
   - **The front does nothing by itself.** The render service says in its table of routes that it answers navigations, and only then does the front know the name. An app without the switch, `borgo dev` and an export are what they were.
   - **The server's modules come from the build too** (`.borgo/navigation-modules.json`): compiled again at boot, a template's number could be another than the one in the browser's file.
   - **A visitor who goes away stops the render**, a part that fails after the page line is `x`, and the front's limits of time, size and number are those of any page.

   Over http, on loopback, 120 requests of each by turns; the front's page cache keeps the site's pages, and "drawn" is an address it has not seen. Bytes are gzip, medians in milliseconds:

   | Page | Document | Answer | Kept: document, answer | Drawn: document, answer |
   | --- | ---: | ---: | ---: | ---: |
   | site `/` | 16,185 | 10,836 | 0.44, 0.41 | 4.7, 3.7 |
   | site `/benchmarks` | 6,281 | 3,862 | 0.32, 0.32 | 2.7, 1.9 |
   | site `/changelog` | 48,919 | 46,808 | 0.37, 0.34 | 4.3, 4.0 |
   | site `/docs/pages-and-routing` | 40,207 | 38,760 | 0.36, 0.33 | 5.2, 4.5 |
   | site `/privacy` | 5,580 | 1,388 | 0.28, 0.26 | 2.0, 1.5 |
   | tasks `/about` | 1,003 | 814 | | 0.47, 0.49 |
   | tasks `/en/blog` | 909 | 882 | | 0.34, 0.37 |

   A page that is mostly raw HTML saves nothing but its layouts. Drawn beside their documents in Chromium, under the policy the front sends: 63 pages of an app made for it, 76 of `site/` (its root layout without its client entry, or each would be `load entry`) and 9 of `examples/tasks`, with no difference but the site's count of who is there.

   Left to step 5, and found by drawing the real pages: the tab's part of an answer's header has to be in place **before** the page is drawn (`shown` is called after), since an island reads the language as it starts; and the islands' entry reads the language of the document once and keeps it, as a bundle of its own, so it has to be told of the next page's. The attribute with the id goes with the page's nodes at the first navigation: the tab reads it when it starts.
3. **The writer**: nodes, slots, waiting parts, `x`, `go`, head. Test: this file of cases with the real writer; for each page of the corpus the drawn answer equals the document's DOM; invariant 1. Sizes published again. *Done*: `navigation-writer.ts`, `ssr-string/navigation-lines.js` and, in `ssr-string/engine.js`, what `wire` is asked at. It is one walk with the HTML renderer - components, hooks, contexts, `Suspense`, errors, what waits and is taken up again, `useId`, keys - and it parts at six places, each held to the document by a test:
   - **a leaf** (`wireLeaf`): a text, nothing, a template's id;
   - **an element without a template** (`wireHost`): the document's own functions write its tag, and the attributes are read back from that text, so that a rule for an attribute, an address, a form field exists once. *Test*: 20 elements by 54 props by 27 values, both ways;
   - **a template's holes** (`wireOps`), **a list** (`wireList`);
   - **a client component** (`wireComponent`): what crosses is `crossProps` and the describer of `boundaries.ts`, told to describe to the end; the component is rendered only for 2.4;
   - **the flush** (`wireFlush`): which templates travel is decided from what is in the line, so that what a failed part had drawn leaves nothing behind.

   Tests: `navigation-writer.test.ts` draws the renderer's corpus and 69 cases more, as written and compiled, and the pages of `examples/tasks`, from the answer and from the document, and compares the two trees. The document's bytes are what they were, and its time is within what two runs of one renderer differ by. Left to step 2: the header's `head`, `csp`, `vt`, `i18n` and `over` are taken as they are given, and which contexts are borgo's own is the caller's to say (`borgoContexts`, held to the source by `navigation-contexts.test.ts`).
4. **The reader and applier, first drawing**: all kinds, limits, one `innerHTML`; no router. Test: the cases in Chromium, Firefox and WebKit; the stack; half-applied failures. *Done*: `navigation-client.js`, one file of the app's build (`nav-<hash>.js`), named in `.borgo/navigation.json` and in the build's id, asked for by no document and not in the worker's precache. How it stands:
   - **It mounts nothing.** It checks a line whole, makes the nodes in a fragment, and writes by hand what `boundary-runtime.js` finds in a document: comments, slots, heaps. That runtime draws them, in the one React root the page has; between the marks `<navigation>` it holds what a document does not need, and the build cuts that out without the switch.
   - **The nodes are changed in React's own commit**, in an insertion effect: after the clean-ups of the components that go, before a layout effect of one that comes.
   - **Places are a tree** (what a place draws, what stands at its top, the list and the element it is in, what is in it by hole, child or key), with no comment in the page for them. Step 6 changes them.
   - **A server child is made when it is shown**, once for each place that shows it, in the language of that place.
   - **`code` names the entry of the page a component is from**, the file a document of that page loads. An entry exports its table (`nav`), and starts nothing in a tab where one runs. It brings its own copy of the runtime, 7.5 kB gzip that are in the cache if the page was ever opened.
   - **`navigate(kit, source, tab)`** is all the router has to call. `tab`: `build`, `csp`, `csrf()`, `signal`, `islands` (the file of the islands' entry, imported before the page is touched where that entry is not running), `shown(header)`, and one of `load(reason, drawn)` and `go(url)`, called once or not at all. The router stops the answer that was overtaken with `signal`; without it one that is refused still asks for its document.

   The tests draw 129 cases of the format, and the renderer's corpus and 87 cases more, each as written and compiled, beside their documents: same elements, attributes, languages and fields, before and after up to 36 clicks, and nothing said in the console.
5. **The router**: `mount.ts` taken apart so that both kinds of page share history, scroll, focus, prefetch and overtaking. No change for hydrated pages, and their bundle may not grow by more than 100 bytes. *Done*. How it stands:

   - **`tab.ts` is what a tab does whichever kind of page is on screen**: the entries of history and their keys, scroll, focus and the title that is said, the head, links, what is fetched ahead, the newest navigation. `mount.ts` goes to hydrated pages with it and `navigation-router.ts` to pages by data.
   - **The two are two files of the build, each with `tab.ts` in it, and one at a time has the tab.** What it knows of the tab - the key, the position, the address, the shell's icons - goes to the other with the page (`leaveTab`, `enterTab`), in the same task in which one page goes and the other comes. The listeners of the one that has not got it answer nothing. They find each other in `globalThis.__bt`.
   - **From a server page to a hydrated one**: the server says `load hydrate`, the tab imports the app's client entry, which mounts nothing by itself there, and that draws the page as it draws any it goes to. The second time the tab knows the address and asks for its props at once. **From a hydrated page to a server one**: the client entry holds no page of that address, imports the file that reads answers, and hands over. There the runtime comes from `b-runtime-….js`, an entry with no component of its own, built for an app with both kinds.
   - **A step through history is the same road.** Before the router is there (it comes at a hover, a touch, the focus, or in idle time), and after a reload, a step to an entry of this tab loads the document of its address.
   - **Why nothing loops.** A document never comes back to data by itself: it asks when somebody goes somewhere. A redirect and a hand-over between the two kinds count together, and after ten the address is the browser's. `load hydrate` for an address the client entry does not hold is a document at once. A page that breaks off after it was drawn is loaded once, and not over a navigation the visitor has started. `navigation-router.e2e.ts` counts the documents after each thing that goes wrong, from both kinds of page, and that nothing is asked for after them.
   - **The language** is in place before the page is drawn: the messages a tab holds by version, `#borgo-i18n`, the copy of borgo in the page's entry (`self.__bl`) and the one in the islands' (`self.__bi`).
   - **Not in this step**: a page is made anew also where only its query changed, and its client components start again; `revalidate()` in a page by data loads it, and so does a form; a page inside a slot is answered whole; no view transition runs to or from a page by data, so there is nothing for reduced motion to stop; the reason of a document is neither counted nor told in the console.

   **With the switch off** (an app of 94 pages, built and asked before and after, with and without `BORGO_ENGINE=2`, exported, and under `borgo dev` with the switch on): every answer is what it was but for the names of files. Of the files, the hydrated pages' client bundle is another one, and the files that import from it differ by the letters it exports under. That app has no islands: their entry was only weighed, 3,731 bytes before and after.
6. **Changing in place**: places, lists, conditions, client components kept or not. *Done*. How it stands:

   - **In two halves.** The first reads the new answer beside the tree of the one on screen, makes what is new outside the page and writes down what is to be done; if it cannot, the page is as it was. The second does all of it in one commit of React's: what goes has cleaned up, then nodes go, texts and attributes change, nodes come and move, then the components that come run their layout effects. An error in the second half is a document, as in any answer.
   - **What a place remembers** is the node it was drawn from, its nodes, and what is in it by hole, by child or by key. Nothing is looked for in the page by position: before the page is touched each node that stays must still stand where the tree has it.
   - **In place only from an answer of the same visitor** (section 5, 8) to another. The first after a document or a hydrated page is made anew: step 7.
   - **A client component of a layout keeps its state only if borgo's contexts are the tab's**: the entry of a second page made them again, and React then takes the components under them for others. Now the first entry makes them.
   - **The tests**: the cases under `then` in a browser; chains of random answers, each held against the same page drawn anew in a frame - same page, same objects where the place is the same, clean-ups run once, nothing left behind - with answers that are overtaken, refused, or fail half way in between, and components that have hidden what they were given: 3,300 chains, some 19,000 answers, were run once with none wrong, and 160 run each time. `navigation-router.e2e.ts` does it in an app: a layout with typed text, a selection, a scrolled box and a component; rows by key under a filter; sign-in, another account, sign-out.
   - **A form** in a page by data still loads it. `revalidate()` and mutations came with step 8.

   **Time**, milliseconds, median, from the bytes of the answer to the layout of the page, Chromium, processor as it is; "React" is a page hydrated whole that is given the new props as JSON. A table in a layout, each row four cells and a link; with a client component in each row where it says so.

   | Rows | What changed | In place | Made anew | React |
   | ---: | --- | ---: | ---: | ---: |
   | 5 | the text of one | 0.9 | 1.1 | 0.1 |
   | 200 | the text of one | 2.9 | 6.2 | 1.4 |
   | 200 | their order, most of them | 8 | 8.9 | 4.2 |
   | 200 | ten new ones first | 2.5 | 9.2 | 1.2 |
   | 200 | another page in the same layout | 7.5 | 6.3 | 4.8 |
   | 200, a component in each | the text of one | 3.5 | 17.7 | 1.5 |
   | 200, a component in each | their order, most of them | 13.1 | 17.9 | 6.5 |
   | 200, a component in each | ten new ones first | 3.4 | 19 | 1.3 |
   | 200, a component in each | another page in the same layout | 17.8 | 17.6 | 7.8 |
   | 1,000 | the text of one | 13.8 | 34 | 7 |
   | 1,000 | their order, most of them | 32.6 | 36.4 | 26.9 |
   | 1,000 | ten new ones first | 5.7 | 35.3 | 3.6 |
   | 1,000 | another page in the same layout | 33 | 34.1 | 24.8 |
   | 1,000, a component in each | the text of one | 18.7 | 83.3 | 9 |
   | 1,000, a component in each | their order, most of them | 58.7 | 82 | 39 |
   | 1,000, a component in each | ten new ones first | 16 | 93.1 | 5.4 |
   | 1,000, a component in each | another page in the same layout | 84.5 | 84.4 | 40.2 |

   Changing in place is never the slower one, and it wins where little changed: 2 to 6 times on long lists. It wins nothing where the page is another one, or nearly every row moves, and there it is kept for what it keeps: the layout, what is typed, the state of components. Nothing is left out for being slow. A hydrated page with the same rows is about twice as fast to change (the checks of the reader, and 0.8 ms for the two files, are in ours); what it paid before is its components' code and the hydration of all of it.
7. **The first navigation after a document**: *left out, on what was measured.* It would keep the client components of a document alive through the first answer, by moving them into the page made anew. What stands against it:

   - *What it keeps*: the components of the layouts, once per document. A page's own go with it, and from the second page on everything is kept already. In milliseconds nothing: a component that starts again costs 0.05 (1,000 rows made anew: 83 ms with a component in each, 34 without), and a layout has a handful.
   - *What it costs*: a place in the record of every client component of every document, for tabs that may never go anywhere (500 of them: 829 bytes gzip without, 1,951 with); the tab must know **whose** the document is, which today only an answer says (section 5, 8) - so a word more in each document, and in none that is kept for everybody; and a second way to bind a component to its place, by a name the server writes in two different walks, which is where notes 51 to 54 found their holes. None of the tree React has of a document has the shape of the one an answer makes, so each component would have to stay where the document put it for as long as it lives.
   - *What is lost without it*, and is lost by a document today: on the first navigation of a tab a menu that was opened closes; and on the page a visitor landed on, the first reading after a change (step 8) starts its components again. From the second on both are kept. The page of the documentation says it.

   It can be added later without a change of the format but one field in the record.

   **A page by data, against the document.** Chromium, headless; from the click to the frame that shows the page (the document: its first contentful paint), median of 5, milliseconds. A tab that stands on a page of the app. *Cold*: a page never seen, its component's file not in the cache; *warm*: it was opened before, as a document; *later*: cold, in a tab that has shown a page by data; *come to*: cold, with the mouse on the link 250 ms before the click. Pages: a few words; 40 cards; a text of 80 kB; a table of 500 rows.

   | Latency, bandwidth, processor | Page | Document cold / warm | Data cold | warm | later | come to |
   | --- | --- | ---: | ---: | ---: | ---: | ---: |
   | 50 ms, 10 Mbit/s, as it is | a few words | 109 / 121 | 164 | 94 | 169 | 15 |
   | 50 ms, 10 Mbit/s, as it is | 40 cards | 126 / 118 | 174 | 87 | 170 | 22 |
   | 50 ms, 10 Mbit/s, as it is | a text | 133 / 125 | 181 | 107 | 176 | 28 |
   | 50 ms, 10 Mbit/s, as it is | 500 rows | 137 / 134 | 190 | 110 | 184 | 38 |
   | 50 ms, 10 Mbit/s, 4 times slower | a few words | 188 / 177 | 210 | 144 | 192 | 58 |
   | 50 ms, 10 Mbit/s, 4 times slower | 40 cards | 250 / 176 | 272 | 156 | 251 | 147 |
   | 50 ms, 10 Mbit/s, 4 times slower | a text | 282 / 237 | 343 | 239 | 311 | 148 |
   | 50 ms, 10 Mbit/s, 4 times slower | 500 rows | 348 / 355 | 497 | 386 | 396 | 215 |
   | 150 ms, 1.6 Mbit/s, as it is | a few words | 210 / 225 | 394 | 201 | 386 | 206 |
   | 150 ms, 1.6 Mbit/s, as it is | 40 cards | 218 / 222 | 404 | 200 | 405 | 209 |
   | 150 ms, 1.6 Mbit/s, as it is | a text | 225 / 226 | 404 | 330 | 397 | 212 |
   | 150 ms, 1.6 Mbit/s, as it is | 500 rows | 229 / 226 | 417 | 221 | 416 | 224 |
   | 150 ms, 1.6 Mbit/s, 4 times slower | a few words | 299 / 273 | 463 | 265 | 434 | 255 |
   | 150 ms, 1.6 Mbit/s, 4 times slower | 40 cards | 336 / 272 | 514 | 238 | 497 | 313 |
   | 150 ms, 1.6 Mbit/s, 4 times slower | a text | 316 / 266 | 547 | 424 | 565 | 355 |
   | 150 ms, 1.6 Mbit/s, 4 times slower | 500 rows | 437 / 384 | 608 | 376 | 573 | 414 |

   *Where the time went.* The first measurement, before the two changes below, had data 80 ms slower on the first line and 150 on the third: not the drawing, but **two round trips** where a document paints after one and its stylesheet. The answer's first line named the file of templates and the file of the components, and only then were they asked for; a prefetch held the answer without reading it, so a hover saved one of the two. Now the templates come in the answer, and the components' file is named in a header and asked for when the headers are there, by a prefetch too. What is left is that one file, 7 kB for a page not seen before: it is what makes *cold* slower than *warm* by one round trip. With the processor slowed four times the runtime and the reader cost 20 to 60 ms more the first time they run.

   *(An earlier table here had every document one round trip slower: the app that was measured put its stylesheet in `public/assets/` itself, under a name without a hash, and the browser asked for it again each time. The stylesheet borgo builds has its hash in its name and is not asked for twice.)*

   **The rule.** A page is asked for as data when the tab has shown that path, when the visitor came to its link at least 75 ms before the click - with the mouse, the finger or the keyboard - or on a step back or forward. Any other - clicked at once, or `navigate()` from code - is loaded as a document (`cold`). In the table *cold* and *later* lose to the document in every line, on a processor as it is by 40 to 55 ms on the good line and 175 to 195 on the poor one, and *later* is no better than *cold*: a tab that has shown a page by data has not the file of the next one. *Warm* and *come to* are ahead or level, but for the long text on the poor line (a warm one 104 ms behind, 158 with the slow processor): a document paints its first screen while the rest is on its way, and the page of an answer is read whole. That one is kept as data, since it keeps the layout. What the tab knows is the path and not the route, so the second article of a blog clicked at once is a document too, though its file is there.

   *What the visitor loses by it*: on those navigations, what a document always loses - the state of the layout's components, what is typed in it, the scroll of its boxes - and the tab begins again, with nothing shown. With a mouse, a finger that rests or the Tab key it hardly happens; it does with `navigate()` to a page not seen, and after a form or a guard that sends elsewhere.

8. **Mutations, view transitions, loading**: *done.* How it stands:

   - **`revalidate()` and mutations** go by `kinds.r`, which the router puts in `globalThis.__bt` while its page is on screen: every copy of borgo in the tab - the page's entry, the islands', the hydrated pages' - finds it there, and none has to be told. The page is known to a mutation by its address (`=/path`), as a server page is; its components are given the time their data was asked for, so `useMutation` knows which changes an answer covers.
   - **The page a visitor landed on** has no tree (step 7). `revalidate()` draws it anew at once, since the app asked; a mutation's reading waits until nothing is typed, and then draws it anew without a document. From then on it changes in place.
   - **View transitions**: the header's `vt`; a document says it as the last word of `__BORGO_NAV__`. Between the two kinds the hydrated page's root is made inside the callback, so the picture before has the page by data in it.
   - **Loading per segment** was in the reader already (rule 10 of section 7); an app with a slot that waits holds it now, over two pages.
   - **What each part weighs** in the chunk, gzip: mutations and `revalidate()` 339 bytes, view transitions 340, the reasons 72. It was 12,778 of 13,200 with them.
   - **Pages over a page** (`navigation-over.ts`, `navigation-place.ts`; `e2e/navigation-over.e2e.ts`):

     1. *At the build* an interceptor of a server page has its set of templates, its table of client components and its entry, as a page has. `BORGO_E4006` stands without `BORGO_NAVIGATION=1`, and names it; it stands with it too where every page under the layout hydrates.
     2. *Where it goes* is a client component of borgo's around the slot (`Place`), in the document as in an answer. What the slot had is that component's children, and what is shown over the page is drawn in their stead: so it is under the providers of the layout, nothing under it is touched, and a page the visitor landed on has it as one an answer drew. A page under such a layout has one client component for it, also where it had none.
     3. *The tab knows which of its links open there* from a file of its own (`nav-over-<hash>.js`), which an app without interceptors has not: patterns of addresses, from and to, in pairs. Those links are data whether they were come to or not. It is no more than a guess to ask by: the server decides.
     4. *History*: an entry whose state says over which address, and how many steps up. Back closes it, forward opens it again if the page under it is on screen, and is the page itself from anywhere else, as after a reload. From one to another is one step more. Escape, and a link to the page under it, go back all the steps at once.
     5. *The keyboard* goes to the first of `[autofocus]` and the headings in it, unless what was drawn took it, and back to where it was. The title, the head, the scripts and the scroll stay those of the page under it.
     6. *`revalidate()` and a mutation* read both. The page a visitor landed on can only be drawn anew, which would start again what is over it: it is read when that is closed, once nothing is typed in it.
     7. *What it is not told*: a page over one that another visitor's answer drew is a document, `over`. On a page the visitor landed on nobody can say whose that was; what is shown over it is theirs who ask.

   Then one security review of the whole, by somebody else.
9. (9a) **An entry that says it can stay**: *done.* How it stands:

   - **It exports `onPage`**, and that is how it is said: there is no list to keep beside the code. The build reads the exports of each file of `client/` and gives one that has it a module of borgo's in front (`.borgo/entries/`), which calls it with the page of the document; so it is called in every app, with the switch or without. The record of the build says `stays`.
   - **It is told of a page** when the page is whole, as a document runs its scripts, with `{url, signal}`. `signal` is aborted before the page goes, and before it is changed in place; then `onPage` is called again. An entry that adds to the page takes it away on `abort`, or finds it done.
   - **Two pages with different entries**: the header's `js` names each entry's file and sheets, `[[script, sheet, ...], ...]`. A sheet the tab has not is fetched before the page is shown, and applies with it; one the next page does not name goes. What a script did outside `onPage` stays, and the documentation says so.
   - **An entry that says nothing**, beside others or alone, on the page left or on the one asked for: a document, `entry`. A hydrated page with an entry is a document's as before, both ways.
   - Its files are part of the build id. The code is in the navigation chunk only where the app has such an entry: some 290 B gzip more (decision 45).

   **borgo's own site.** It runs on a published borgo 1.7, where nobody calls `onPage`, so the change is not made in `site/`: it was built and measured in a copy, with this branch. What changes there is `client/site.ts`: `dress()`, `reveal()` and `spy()` go in `onPage`, the last two end their observers on `abort`, and the menu closes. It is to be done when the site moves to 2.0. From page to page - docs, home, benchmarks and back - it is one document, with the copy buttons, the table of contents and the sections that arrive. Three faults came to light with it, all mended: a page of islands with no client component did not begin a tab; a page with an svg `<circle>` could not be left without a document; and with `scroll-behavior: smooth` the next page slid to its top.

   | Page | Document, bytes / gzip | Answer |
   | --- | ---: | ---: |
   | `/` | 62,080 / 15,710 | 52,500 / 15,581 |
   | `/docs` | 33,319 / 9,479 | 24,550 / 8,901 |
   | `/docs/client-navigation` | 90,195 / 24,952 | 89,589 / 24,854 |
   | `/benchmarks` | 24,383 / 6,099 | 15,287 / 5,408 |
   | `/changelog` | 162,093 / 48,006 | 158,081 / 47,403 |
   | `/showcase` | 19,841 / 5,405 | 15,709 / 4,820 |

   The answers are no smaller than the documents: the site's pages are kept for everybody, so each has its templates in it, and most of a page is its text. What is saved is time, in milliseconds as in the table of step 7:

   | Latency, bandwidth, processor | Page | Document cold / warm | Data cold | warm | come to |
   | --- | --- | ---: | ---: | ---: | ---: |
   | 50 ms, 10 Mbit/s, as it is | `/docs/client-navigation` | 282 / 234 | 162 | 125 | 80 |
   | 50 ms, 10 Mbit/s, as it is | `/benchmarks` | 230 / 209 | 127 | 107 | 42 |
   | 50 ms, 10 Mbit/s, as it is | `/` | 281 / 233 | 177 | 111 | 92 |
   | 150 ms, 1.6 Mbit/s, as it is | `/docs/client-navigation` | 586 / 445 | 419 | 367 | 212 |
   | 150 ms, 1.6 Mbit/s, as it is | `/benchmarks` | 486 / 410 | 243 | 238 | 76 |
   | 150 ms, 1.6 Mbit/s, as it is | `/` | 525 / 477 | 376 | 299 | 183 |

   **With a processor four times slower the first page by data of a tab was behind the document**: home 869 ms, come to, against 485. Where the time went, in a trace: one layout of the whole page's text, 644 ms of 1,026, after some 80 ms of scripts, none of which asked for a layout. A document has as much to lay out and does it in pieces: what the parser has read is on screen after a first layout of 358 ms, and the whole page 860 later. Whole against whole, data was ahead already (1,089 against 1,605). So a page by data does the same now (`inSteps`, decision 47): what is below the screen is `content-visibility: hidden` until the first paint, and is laid out some 2,000 letters a frame after it. All of it is in the page from the start. The piece that takes the keyboard or holds the focus is not cut, nor anything of a page whose address names a place in it, nor one whose own `style` says how it is laid out; whatever fails, all is shown and the navigation ends; printing shows all at once. Nothing is cut while a view transition runs, the app's own included, nor in a browser that has no `:active-view-transition` to ask: WebKit's process ended where a page was cut under one. From the click to the first paint of the new page / to its last layout, median of 5:

   | Four times slower | Page | Document cold | warm | First by data, come to | The one after it | Shown before |
   | --- | --- | ---: | ---: | ---: | ---: | ---: |
   | 50 ms, 10 Mbit/s | `/docs/client-navigation` | 660 / 1128 | 458 / 712 | 398 / 857 | 326 / 694 | 192 / 555 |
   | 50 ms, 10 Mbit/s | `/benchmarks` | 440 / 592 | 308 / 432 | 166 / 289 | 104 / 224 | 119 / 169 |
   | 50 ms, 10 Mbit/s | `/` | 629 / 1211 | 376 / 642 | 255 / 788 | 203 / 710 | 174 / 513 |
   | 150 ms, 1.6 Mbit/s | `/docs/client-navigation` | 780 / 1103 | 604 / 836 | 397 / 803 | 346 / 844 | 195 / 606 |
   | 150 ms, 1.6 Mbit/s | `/benchmarks` | 624 / 761 | 529 / 694 | 145 / 286 | 195 / 380 | 118 / 183 |
   | 150 ms, 1.6 Mbit/s | `/` | 913 / 1236 | 521 / 876 | 284 / 774 | 188 / 718 | 243 / 501 |

   The first paint is ahead of the document's in every line, so no rule sends slow tabs to documents. The *whole* page is ahead of a document that is cold, and behind one with every file in the cache on two pages of the good line, by 146 ms at most: it is what the steps cost, below the screen. It is a desktop slowed down, and no telephone: none was measured.
10. **Later, on its own decision**: actions answered in this format.

**Bytes in the browser**, gzip:

| Part | Budget | Measured today |
| --- | ---: | --- |
| in the entry of a server page that has one | 0.504 kB | 503 B, of which 285 ask for the router |
| the navigation chunk, loaded when a link is hovered or in idle time | 14.48 kB | 14,479 B; 201 more in an app with islands of other frameworks, some 250 in an app with a client entry that stays, 980 more in one with a page over another, which has a file of 0.6 kB beside it and its addresses |
| - reader, applier and changing in place | 9 kB | 8,766 B, of which 1.8 kB change in place and 0.8 are the forms (decision 53) |
| - router (step 5) | 4.2 kB | the rest. Half of it is `tab.ts`, which a tab with no hydrated page has from nowhere else |
| the hydrated pages' bundle, without the switch | 100 B | 95 B more (10,360 to 10,455); 15 fewer with slots; 88 more with mutations. Two fixes made since for both kinds of page (the scroll of an entry left by a hash link, and what was fetched ahead before a sign-out) bring it to 10,486; the test allows 1.7.0's 10,488. After the security review 10,484 |
| the same, with the switch | | 482 B more (11,243 to 11,725); 10,936 against 10,484 for the page of the budget, which holds it as "navigating" |
| a page with nothing hydrated | 0 | |
| the place in a record, per component (left out, step 7) | 0 | 500 rows: 829 bytes without, 1,951 with |

**Time to the first drawing**, milliseconds, median of 9, loopback, Chromium; from the click to the end of the first frame that shows it. The document: from the request, with every file in the cache.

| Page | Document | By data | JavaScript alone | `innerHTML` of the same page |
| --- | ---: | ---: | ---: | ---: |
| site `/` | 62 | 21 | 6.5 | 2.2 |
| site `/benchmarks` | 61 | 14 | 4.3 | 1.2 |
| 500 rows | 44 | 28 | 8.8 | 2.4 |
| 500 rows with a client component in each | 74 | 74 | 27 | 5 |

The first three are taken in a tab that has shown such a page before. In one that has not, the first layout of its text costs 55 to 100 ms more, whoever makes the nodes: `innerHTML` and data are within a few ms of each other there. (Measured with files of templates, before step 7.) What data saves is the document's start and its files, not the drawing, which costs two to four times `innerHTML`. Making one row and cloning it (decision 4) is not needed by these figures. WebKit and Firefox, first page of a tab: home 165 and 95, documents 138 and 120.

## 9. Internal, and it stays so

This format is between one build of borgo and itself. It has no promise of stability: any release may change it, with the version in the first line and the id of the build. It is not documented for apps, no hook sees it, and **no field is added for anything but a browser tab of the same build**: a native app that wants data has `/api`, whose shape is the app's own. Tools may show it (`borgo dev`), not read it.

## 10. Decisions

Each is a fork with a real other side.

1. **JSON lines by position, not numbered values and not binary.** Numbers cost up to 25% more on small pages and catch nothing the count does not; binary needs a decoder.
2. **An unknown thing is refused, not skipped.** Skipping is for halves of different ages, and the id excludes those. A skipped node is a wrong page.
3. **The build id is a hash of what the halves share, not of the deploy.** A deploy of a loader keeps tabs working. The other side: such a deploy cannot force open tabs to load.
4. **Templates are data, not HTML.** Some more code than `cloneNode` of a parsed template and slower for long lists (it can make one and clone it); in return no parser and no index paths.
5. **Templates under a condition travel with each answer that draws them.** Few do: of the site's 39 templates the 23 that travel are 1.1 kB gzip together, and the 16 in sets 9.4 kB. The other side is telling a visitor texts that only others may see.
6. **No projection of rows.** The prototype's sent the columns a component reads and was twice as fast on 200 rows (20.5 against 47.5 µs); it also sends what is read and not drawn.
7. **Every layout is rendered and sent.** Less work if the tab said what it has; but then the page is a mix of two moments, and of two users after a sign-in.
8. **The first navigation makes the page anew**, components too (step 7). Walking the server's DOM saves that work and binds by position.
9. **Another pathname is another page, another query is the same**, but for its forms (decision 53). Otherwise what was typed at one record shows at the next.
10. **A header is required, beside the address.** One of the two would do for caches; only the header keeps the address from being a page and from being read by another site.
11. **Pages with nothing hydrated keep loading documents.** Zero JavaScript is what they were chosen for.
12. **A client entry may say that it can stay** (step 9a), and then its pages are navigated by data; one that says nothing keeps today's rule, a document. borgo's own site has an entry in its root layout and would gain nothing otherwise. Staying by default would run entries written for one document on many.
13. **`OnlyIfDrawn` renders the client components for a navigation.** Slower for those pages; the promise is a security one.
14. **500 brackets, not 1,000.** The reader failed at 700 with half a stack.
15. **An `<Island>` is drawn, and its root made anew.** The other side is to load a document for every page that has one: that is three of the site's eight pages. What is lost is hydration of nodes that were just made, which would have saved nothing.
16. **A page with `OnlyIfDrawn` does not stream.** Sending the page line first would mean saying later that a slot is empty after all, another kind of line that takes something back. Few pages have one.
17. **A client component that waits in the browser leaves its place empty, and the page is shown.** The server's `Suspense` around it is not drawn again in the browser: its fallback is server markup that has gone. The other side is to keep each fallback for that case; a component that has something to show meanwhile has a `Suspense` of its own.
18. **What reads an answer is given the runtime by the page's entry, and has none of its own.** A second copy would be a second way to mount a component. The price is 215 bytes in each entry, with the switch.
19. **A component comes in the entry of its page, runtime included.** A file for each component would be smaller for a tab that has a runtime; it would also be a second way to cut the app's code, with other shared chunks than the documents have.
20. **`__borgo_from` chooses among what the build knows, and nothing else.** It says which interceptor may answer; who may see the page is asked of the page's guards, as for its document, and of what stands in front of the address that is left. A request with it is never the front's kept copy and makes none, so no word of it is in a key.
21. **In an app with tenants the id is of the build and of the tenant's configuration.** What a tenant's pages have in the document and not in an answer - its public configuration, its theme - is then never another's or an old one's. The price: a change of a tenant's configuration costs each of its open tabs one document.
22. **A `Response` of the app's in the page's place is the document's to show.** Its status is said and its body is not. Reading a text or a file of the app's as a page would need a node for it.
23. **The app's `_500` page is not drawn from an answer.** An error loads the document, which renders the page again: twice the work for a page that fails, and one place where an error becomes a page.
24. **An answer says nothing of caches but `no-store`, whatever the app says.** An app that wants its public pages at a CDN has them there as documents; an answer at a CDN would be one more thing that can be given for the page.
25. **`Sec-Fetch-Site` is read too.** The header alone is enough while no app lets other origins write it. An app that puts its own `Access-Control-Allow-Headers` in front of its pages would open its visitors' pages to them, which its documents are not.
26. **Each kind of page has its copy of `tab.ts`, and the tab is handed over.** One shared file would be a request more for every page that is hydrated, with the switch or without. The price is 2 kB in the file that reads answers.
27. **The file that reads answers may weigh 13.2 kB.** The router is 1 kB over what it was given, and prefetching was kept: what is left is what a link does.
28. **An address that ends in a name with a dot is the browser's.** `/feed.xml` is asked for as a document and not first as data; a page at such an address costs a document.
29. **What was fetched ahead goes when the window loses the focus.** A visitor who signs out in another tab has been there. The other side is a message between tabs, which another browser or another device does not send either. In the *same* tab they go with any request that may change something and goes through borgo's client: `apiFetch`, `api`, a form, an action (`changed.ts`), on both kinds of page. An app that signs out with a bare `fetch` says so with `navigate()` or `revalidate()` (`docs/auth-and-sessions.md`).
30. **A step through history to a page that a client entry does not hold goes by data**, where until now the hydrated page on screen stayed and its props were asked for. With the switch alone.
31. **A part that comes above what is on screen moves nothing while a scroll is restored.** The browser's own anchoring would move the page, and pass for the visitor's hand; it is stopped until the last part is there.
32. **Whose an answer is, is said by the front and compared by the tab.** The other side was to ask the app to load a document after a sign-in, which an app that forgets would pay with one visitor's page inside another's. The hash is the session's data, not its cookie, so a renewal costs nothing.
33. **A place that waits again keeps what it showed.** The other side is the fallback at once, as `Suspense` under another key: a list that is filtered would blink at each letter, and lose what is typed in its rows.
34. **A page that cannot be changed is made anew, and only a page that was touched is a document.** Everything new is made, and every check done, before the first node of the page is changed; what fails until then leaves the old page whole. The price is that a page is held twice for a moment.
35. **Rows move as React moves them**: one that stood after those before it stays, and the others go to it. Fewer moves are possible (the longest run that stays) at the price of code; a list that is reversed moves all rows but one either way.
36. **A server child a component draws is one React element for as long as it is there** (`Slot`). A component that is drawn again would otherwise take its server children out and put them back, and what is focused, scrolled or playing in them would be lost. With the switch only: without it documents behave as in 1.7.
37. **The templates of a page come in the first answer that needs them, and are in no file.** A round trip less the first time a route is opened, and no text of a guarded page in a public file. The price is that a tab gets them again after a document, and a copy the front keeps has them in it: 0.3 to 5.4 kB gzip.
38. **A page the tab has not shown is one the visitor came to, or a document.** The other side is data for it too from the second page on, which keeps the layout alive and is a round trip slower: some 50 ms on a good line, 180 on a poor one.
39. **The components of a document are not moved into the first answer** (step 7). They start again once, as at every document today; what it costs to keep them is paid by every document.
40. **A mutation never draws anew a page somebody is typing in**, though it was the visitor who made the change. Their change is on screen already; what waits is the rest of the page.
41. **`revalidate()` does draw it anew**, on the page a visitor landed on. The app has said "now", and without this switch it was a reload. The other side is to wait as for a mutation, and to return a promise that may not settle for minutes.
42. **The reasons are counted by a request of the tab.** One small request more for a navigation that loads a document. Counting on the server alone would miss what the browser finds, which is what a fault of borgo's would look like.
43. **What only pages over a page need is in a file of their own**, 0.6 kB and the addresses; what the router and the reader do differently is in the chunk of those apps alone (decision 50).
44. **An entry stays by exporting `onPage`**, called again after each change of the page in place. The other sides are a word in `scripts` or in the configuration, which can be there without the code that makes it true; and a call for each page only, which would leave what the entry added in a page that has changed under it.
45. **The code for entries that stay is in the navigation chunk of the apps that have one**, which may weigh 13.3 kB there. A file of its own would save those apps' ceiling of 13.2 and cost them a request.
46. **A page of islands alone loads the runtime of server pages**, 7 kB gzip, with the switch: without it such an app, borgo's site among them, would never begin to navigate by data. The other side is to ask for it when a link is come to, which costs that link a round trip more.
47. **What is on screen is laid out first**, for 415 bytes in every app with the switch, and 27 more not to do it under a view transition, for which the ceiling became 13.375 kB (now decision 53's). The other sides were the loss, or a rule that makes such pages documents and has to guess at the processor.
48. **A page is at its place at once, on hydrated pages too**, where the app has `scroll-behavior: smooth`: the next page used to slide to its top through the length of the one before. The app's own scrolling is as it was.
49. **A page is shown over another of its own kind only.** From a hydrated page a server page would need the hydrated bundle to draw what an answer says, and the reverse a runtime in a page that has none; both open the page itself, which is a page's address after all.
50. **The chunk of an app with pages over a page may weigh 1 kB more than another's.** Everything of it in the file beside would be a second way to draw an answer.
51. **What is over a page the visitor landed on does not wait for that page to be drawn by an answer.** That costs a client component around the slot, and with it the runtime, on every page of such a layout. The other side was a document at the first click of a gallery and a modal at the second.
52. **Escape closes it, whatever it is drawn as.** A page over another is a dialog to who sees it. A `<dialog>` of the app's that closes by a step back of its own is given a tenth of a second for it, so that the two are one step; a handler that calls `preventDefault` keeps it open.
53. **At another address of the same page every form that posts is drawn anew, and nothing is compared.** Two rules were tried before it. The first listed what makes a form send something else: hidden fields, named buttons, the action. Two security reviews found what was not on the list: a read-only field, a select, a radio, `formaction`, visible text, a form given to a client component. The second kept the text only where the server drew the very same form in both answers, and a third review found five ways around that in a day: a number like an id of `useId` (`INV_2024R_1`), a form in a portal, a control outside a form that is itself replaced, a relative `formaction`, and a `change` event, fired to empty a field, on which a component sent the old draft. Each comparison has an edge, and what falls off it sends one record's text to another. A document load loses that text too, so nobody loses anything against 1.7; only the app knows a form that is the same everywhere, and it says so (`data-borgo-keep`).

    - No handler of the app runs for it. A file and a password get their value from the element's own setter with no event; `reset`, `change`, `blur` and `focusout` are stopped at the window while the change is made, before any handler but a listener of the app's on `window` in the capture phase that was added earlier, which still hears them: Chromium says `blur` of a field that has the keyboard and is taken away. Not at the same address, where it is no other record's: the app hears of a field that goes as it does under React. A password whose value a component holds is left to it: without an event the field and the state would say two things, and an event might send.
    - What stands in no document - in a shadow root, open or closed, in a frame, or in no element because a component does not show it now - is not looked for: each place whose root is not the document is drawn again whole, and so is an element React made that is not found in the document. A part that waits with such a place in it shows its fallback.
    - Limits, each in [client-navigation](../client-navigation.md#a-form-that-posts-is-drawn-anew-at-another-address): a form or control a client component draws outside a server's form, a form only a script sends, another record at the same address, and a form that posts only once a late part of it comes.
54. **The two readers of a query are one.** The proxy between the front and the render service drops the pairs net/url cannot read (a `;`, a broken `%`, too many of them), so the front reads `__borgo` with net/url as well. A reader of its own took some answers for documents. `packages/borgo/test/fixtures/navigation-query.json` holds both to one table.
55. **The page of a slot is anew when the parameters of its file are**, and not when the pathname is: what stands beside `/tasks/1` and `/tasks/2` alike is one thing.
56. **What a page is made of cannot break the tab.** A form answers to the names of its fields, the window to every `id` and the document to the `name` of an image, and some of a page is often other people's text. Nodes of the page are asked through the prototypes, the tab's globals only as the window's own, and a navigation that fails in any way is a document. A component of the app's that asks `document.cookie` itself is not covered.
57. **Until its last piece is laid out a page is not whole for "find"** nor, it may be, for what reads it aloud: 0.9 s for 120 paragraphs on the machine it was measured on, longer in a tab nobody sees.
58. **What an answer says of an island of another framework is a line of its own, and never the page.** The document has a table at its end, in a `<script>` found by a key; an answer has no document, and a page's html can hold anything that looks like a table, a tag or a marker. So the rows are borgo's own line, bound to an element by the applier that made it: raw html is in an `r` node, whose inside is handed to nobody, and an element an app made of a stranger's attributes has no row unless it says the id of an island of the same answer, which it can then repeat, with the props that one has. A cached answer keeps its rows because they are in its body, with the token and the ids of the one render that made them. The other side was the island's name and props on the marker, as React's islands have them: less code, and a comment turned into elements could start any island. **No page is put in place from a document that was fetched**: a server page is data or a load, and a hydrated page has its props. So no answer has a header with the key of a table, and none is needed; `read(document, key)` of the loader is there for whoever does it one day, takes the key from outside the document and looks at no tag in it. The loader an answer asks for reads no table of the page it finds. The 201 bytes are in the chunk of apps with adapters alone (`__BORGO_ADAPTERS__`), and the rest is in the loader.
59. **An island stays while its name, `client` and props are the same**, React's and another framework's alike; with other props it is another island, started anew. On a hydrated page new props are handed to the island, because React owns the page there; here its row is all the page knows of it. What must outlive a change of data belongs in a layout, or in props that do not change. Until 29 December the scope was compared as well, which is another in each answer, so no island ever stayed.
60. **A page whose islands are all of other frameworks still ships no React**, and so nothing that navigates: it is come to by data and left by loading a document, as a page with nothing hydrated is (section 6). Decision 46 gives the entry to pages with React's islands, which have React already.
61. **React's islands have rows as well.** Until 30 December their marker held their name, `client` and props, so an element an app made of a stranger's attributes mounted any island of the app, with the props it liked. One rule for all: what mounts an island is a row, bound by the applier to an element it made. 80 B of the reader.
