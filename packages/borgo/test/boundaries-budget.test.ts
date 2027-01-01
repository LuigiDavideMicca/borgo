// What the entry of a server page weighs: the runtime of src/boundary-runtime.js as an app's entry holds it, with
// one client component that is nothing, minified as the build minifies and gzipped, React outside. Every page with
// a client component sends it, so it has a budget: a change that grows it past the budget fails here with the
// figure, and whoever makes it either takes the bytes back or raises the budget to the measured figure with a
// sentence of what the bytes bought.
//
//   26/12  2,635 B without the elements piece, 2,954 B with it (what `borgo build` writes: elements are on)
//          of which, since the one-tree runtime (2,311 B): +32 an uncaught error empties the page as React does;
//          +219 a server child drawn in two places is two trees; +12 an option's value; +319 the elements piece
//          (server children as elements, undefined and iterables in a list, a stand-in's key); +61 the client
//          components of a page are mounted in the order of the page, as React mounts them (they were not,
//          from the fourth side by side on)
//   26/12  2,702 B and 3,009 B: +67 and +55. A page react-dom/server wrote is hydrated and no longer drawn anew:
//          a boundary is placed by the lists of children on the way to it, which its record says, and the
//          boundaries of borgo's renderer by the same lists, counted from their numbers (one way for both)
//   26/12  3,621 B with elements: +612. A component that looks into a child's children for the first time in
//          the browser is handed elements, made of the slot's nodes and of what the server wrote beside it
//          (it was handed one element that stood for the markup). Without elements nothing: 2,702 B
//   26/12  3,132 B and 4,050 B: +430 and +429. An error no error boundary of the app caught leaves the notice a
//          hydrated page shows ("This page stopped working", a button that loads the page again) and not an
//          empty page: the entry holds the boundary a hydrated page is rendered in (router.ts,
//          makeRouteBoundary) - the one implementation, its words included
//   26/12  4,087 B with elements: +37. A Map among the children is a Map, and a thing of the app's own that is
//          gone through is one, not a list
//   26/12  4,115 B with elements: +28. An element whose children may be looked into is made without a copy
//          where React leaves its props open (production): about a millisecond less on a page of 500 rows
//   27/12  3,122 B without, 4,121 B with elements (from 3,097 and 4,082, measured: the split of 26/12 had taken 35
//          and 33 B back and the figures here had stayed): +25 and +39. A record the runtime cannot read costs its
//          own boundary and is said, not the page; among children NaN and the infinities are numbers, and
//          children that are undefined, or not there at all, are that for a component that asks
//   27/12  3,240 B without, 4,248 B with elements: +118 and +127. A form answers form[name] with its control of
//          that name, and a name is data: nothing of the runtime is kept on an element any more (a WeakMap, and
//          marks on comments only), and what it follows from node to node - parentNode, nextSibling, nodeType,
//          localName, attributes - is read through the getters every node has. A control named parentNode made
//          the walk up from any click in its form endless
//   27/12  4,338 B with elements: +90. The late read gives up where the nodes are not what the server wrote
//          beside them (a parser moved them, something changed them), and never makes a script, a style, an
//          iframe, an object, an embed, a base, a meta, a link or a form of a node
//   27/12  4,356 B with elements: +18. A title, a meta or a link that react-dom/server lifted out of a slot is
//          read late from what was written of it, with no node taken for it
//   27/12  4,439 B with elements: +83. A client component that is a class looks into a child in its render and
//          is handed elements, as a function is: a class has no hooks out, so its render is wrapped once and
//          says itself that it is under way
//   27/12  3,446 B without and 4,659 B with elements: +206 and +220. The page between its layouts is a holder in the browser's tree, in the
//          boundary a hydrated page is rendered in - an error nothing caught costs the page and not the layouts,
//          the page's ErrorBoundary export is shown, onClientError is told - and the element the page is the
//          content of is found from the runtime's own marker, never by its id
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundaryEntrySource } from "../src/boundaries";

const MARGIN = 24;
// (27/12: 3,606 and 5,008 measured. Without elements +156 B: every method the runtime calls on a node that may be
// a form, or on the document, goes through the node's prototype, a reference is an own place of the table, and
// the notice is placed even where clearing fails - security review 4, B4-1 to B4-5. With elements the rest of
// the rise is the BOUNDARY_EAGER prototype, which still stands beside the late read it is to replace: this
// figure is not the one eager is to be judged by)
// (27/12, later: with elements 5,288 measured, +280 B for reading beside a slot what the nodes say - a text and a
// number by a mark, an element's said props from its node, a key by rule. It took 870 to 3,000 B gzip out of the
// document of a 500-row page. Still with the late read beside the prototype)
// (27/12, round 9: 3,659 and 5,399 measured, +53 and +111 B: a slot that is all its element holds is closed by
// the runtime where the element ends, and the number of a slot that follows the one before it in a list is
// worked out. On a 500-row page that is 500 comments and 499 numbers less: 900 to 1,200 B gzip of the document)
// (27/12, round 9, later: 3,707 and 5,443 measured, +48 and +44 B: a slot comment with no number is the one
// after the slot that ended last. 940 B gzip less on a 500-row page, which is then smaller than the same page
// by classic SSR whatever its keys are)
// (27/12, round 11: 3,769 and 5,504 measured, +62 B: a boundary among the nodes of a slot that are put back - a
// kept child drawn again - places its nodes in the commit's mutation, among the nodes gathered in a fragment, so
// that a layout effect of its component finds them in the document, as under React)
// (round 11, later: with elements 5,450: a slot that is itself a child is no longer built of its nodes)
// (round 11, the slot path: 4,009 and 5,688 measured, +240 and +238 B. What they bought: a slot drawn again left
// a <template> of ours in the page, an element put before it by the component around landed after its nodes, a
// list of such slots turned around did not move them, and two of three were lost when the list was hidden and
// shown - pages around-kept and gen-*-redraw. The template leaves the document, React's two calls that name it
// are answered for the slot's nodes, and a slot's nodes are read soundly where React moved them)
// (round 11, one path: with elements 5,325 measured, -363 B. The late read, its guess of who is reading (React's
// internals), the wrap of a class's render and the prototype's switch are gone: server children are built from
// their nodes at the start, or kept. Without elements nothing changed: 4,009)
//   27/12  THE FLOOR, itemised from the build that runs: 4,009 B without elements, 5,384 B with. Each piece taken
//          out of the runtime and the entry built again (the difference is what the piece weighs; pieces share
//          bytes under gzip, so the column does not add up to the total):
//
//            piece                                                        with elements   without
//            the notice of an error nothing caught (makeRouteBoundary)         351           359
//            hardening: getters and methods called through the prototype       246           229
//            the key of a row not written (1: follows; id, data-key, data-id)  108             -
//            the nodes of a slot read again when it is taken away (now)        106           104
//            the page holder and what stands in the page's stead                95            99
//            the template of a slot leaves the document (all of it)            117           115
//              of which the element's own insertBefore and appendChild          51            47
//            a row that is the row before it under another key ([13])           63             -
//            slot comments without a number                                     38            41
//            a slot that ends with its element (no closing comment)             22            23
//            the number of a slot that follows not written ([2])                14             -
//            the kept kind                                                       6             -
//            what a development entry says (two lines, the watching)             0             0
//
//          Nothing here is left to take without giving something up that a page of the comparison holds: the
//          notice is the owner's decision; the hardening is review 4's (a control named parentNode); a template
//          left in the document is an element React would not have put there, and its nodes do not follow it
//          when React moves it or puts a node before it unless the element it stood in answers for it - no
//          cheaper way was found (an observer comes after the layout effects; a wrapper element is not React's
//          tree). The marks pay for themselves in every document with a list: [13] is 63 B here and 1,900 B less
//          in a page of 500 rows with a link each. The 3,450 and 4,417 once aimed at are not reachable with the
//          notice, the hardening and the slot's own nodes in: those three are about 900 B
//   27/12  4,017 B and 5,393 B: +8 and +9. The notice of a failed page is placed also where a node of the page
//          cannot be taken away (it stayed in a fragment nobody saw: the guard's own test found it)
//   27/12  4,064 B and 5,444 B: +47 and +51. A hydrated slot with a client component directly among its nodes
//          moves whole when the component around turns its children: React moved the nodes it knows and the
//          client component's stayed (page kept-optout, red before). The dev word for <Kept> costs 0 here.
//   27/12  5,457 B with elements: +13. An element's attributes are read by number, not gone through as a list:
//          on 5,000 rows passed through (15,000 elements) that read went from 10.3 to 6.1 ms in Chromium's
//          profile, and the page's hydration median from 68 to 48 ms
//   27/12  5,537 B with elements: +80. A written text is matched to its node by what it says - what a parser makes
//          of it: a NUL dropped, a CR an LF, half a surrogate pair U+FFFD - and takes no node where a parser
//          makes none. A text of one NUL took the node of the text after it and moved every URL of its level
//          onto the next element (security review, note 51, A-1; 40 pages text-*, 8 red before)
//   27/12  5,583 B with elements: +46. The digits a key ends with are walked back by hand, not by /\d+$/, which
//          costs the square of a key of digits that ends in a letter (security review, note 51, D-1)
//   27/12  4,080 B and 5,596 B: +16 and +13. The comment that closes a marker is taken only with the render's
//          token (security review B-1), and the two methods a slot's element answers React with are each set on
//          their own, a refusal left (E-1: a form with a control named insertBefore)
// 27/12, after the second security review (note 52): 4,289 and 5,800 (+209 and +205). What they bought: the
//          floor for markup a parser moved, in the browser's half and nowhere else - a client component whose
//          pair of comments the parser parted is left as it stands (not hydrated, no node moved or taken away),
//          said once, and nothing inside it is led or adopted (left, gone: about 190 B); and -0 among described
//          children read back as -0. The server no longer reads the page's HTML or sends a script that rebuilds
//          it: that was 1.3 kB of script per offending part in the DOCUMENT, never in this entry
// 27/12, round 15: 4,437 and 5,941 (+148 and +141). Every record the server wrote is accounted for when the
//          scan ends: a client component that is not drawn - inside one that is left, not made (a child of
//          its own cut short by the parser, a record that cannot be read), among children kept after all on a
//          document react-dom/server wrote, or without its comment - is said, one line each. It was silent in
//          9 of the 13 nest-* pages and on a real app's page; whatever drops one tomorrow cannot be
// (4,437 and 5,941 before the third security review, note 53: +245 and +234 for every binding being explicit and
// checked - a comment is paired with the one that says the same kind and number under the same parent, instead of
// with whatever closed next; what stood in a client component that is left is passed on and drawn where it
// stands; a pair found bare in a table is not hydrated; the account cannot throw and names its cause)
// (4,816 and 6,317 after it, +134 and +142: server children nobody drew are taken only from a template that says in
// its own tag whose they are, never from what stands after a comment; and they are what they were written as in SVG
// and in MathML - the namespace a client component among them is made in, the wrapper the template says it has, the
// element a template stands in inside a drawing. Reading them as HTML left every one of them unseen)
// (28/12: 5,027 and 6,546, +211 and +229. No client component takes, or changes, another's place: a marker written in
// a template says which and is read nowhere else, a record of react-dom/server's path says the holder its place is
// counted from, lists that do not agree are not placed; and what is parted from its holder and whole itself is drawn
// by a root of its own, where it shared the page's tree, moved its neighbours' ids and took the page down with an
// error of its own. One </template> in raw HTML left a whole page without its code)
// (28/12, the fourth security review, note 54: 5,450 and 6,960, +423 and +414. Taken out: the roots of their own for
// what was parted, the reading of a copied slot, the component around each boundary, everything that knew of a stray
// </template>. Put in: a part of the page that came late is moved into place by React's own instruction before anything
// is read; a copied slot is bound node by node; what the server took for SVG's or MathML's is held against the place
// React shows it in; markup of the app's among what waits is an element React makes of a record; a child that failed on
// the server is an error where it is shown; and how deep client components may stand in one another)
// (28/12, the fifth, note 58: 5,799 and 7,300, +349 and +340. Taken out: the count of how deep client components stand,
// which the server does. Put in: a view transition that is under way is waited for, one that ours stands behind is told
// to end, and a react-dom whose names are not the ones read here is said; server children shown in a drawing and written
// for HTML, or the reverse, are said; and a component that is not drawn for its place says that and not another cause)
// (29/12: 5,829 and 7,330, +30 both. A slot that begins with a hidden field is hydrated: React goes past one it is not
// told of, by its type and its name, and drew the slot again without what was typed in it)
const BUDGET = { opaque: 5829 + MARGIN, elements: 7330 + MARGIN };

const dir = mkdtempSync(join(tmpdir(), "borgo-entry-budget-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const runtime = readFileSync(join(import.meta.dir, "../src/boundary-runtime.js"), "utf8").replaceAll("\r\n", "\n");

async function weigh(elements: boolean, env = "production"): Promise<{ minified: number; gzip: number; out: string }> {
  const component = join(dir, "c.js").replaceAll("\\", "/");
  writeFileSync(component, "export const C = () => null;\n");
  const entry = join(dir, elements ? "with.js" : "without.js");
  writeFileSync(entry, boundaryEntrySource({ modules: [{ file: component, names: ["C"] }], borgo: false }, runtime, (file) => file, { islands: true, elements, stopped: join(import.meta.dir, "../src/route-boundary.ts").replaceAll("\\", "/") }));
  const built = await Bun.build({ entrypoints: [entry], minify: true, target: "browser", external: ["react", "react-dom", "react-dom/client"], define: { "process.env.NODE_ENV": JSON.stringify(env) } });
  if (!built.success) throw new Error("the entry did not build: " + built.logs.join("\n"));
  const out = await built.outputs[0]!.text();
  return { minified: out.length, gzip: Bun.gzipSync(Buffer.from(out), { level: 9 }).length, out };
}

// The script of a page whose client components wait to be near (boundary-wait.ts) is all such a page downloads until one is.
// (31/12: 1,448 measured. What it buys is React and the page's own entry, 60 kB, not asked for by who never comes to a
// component. Of it, some 550 are what was typed before React came, told to the component that holds the field. 176 are of
// the second review: what is typed while React takes the page over, every choice of a list of many, a component without a
// box, and an error that is not said to who is leaving)
test("the script that waits stays a small one, without React and without what only a navigation by data needs", async () => {
  const entry = join(dir, "wait.js");
  writeFileSync(entry, `import { waitForNear } from ${JSON.stringify(join(import.meta.dir, "../src/boundary-wait.ts").replaceAll("\\", "/"))};\nwaitForNear();\n`);
  const built = await Bun.build({ entrypoints: [entry], minify: true, target: "browser", define: { "globalThis.__BORGO_NAVIGATION__": "undefined" } });
  const out = await built.outputs[0]!.text();
  expect(out).not.toContain("popstate");
  const { length } = Bun.gzipSync(Buffer.from(out), { level: 9 });
  expect(length).toBeLessThanOrEqual(1448 + MARGIN);
  expect(length).toBeGreaterThanOrEqual(1448 - MARGIN);
});

// What the runtime says when server children could not be built of their nodes is for the one who writes the
// page: a development entry says it, and a production entry does not hold a byte of it
test("the line a development entry says when server children are kept as markup is not in a production entry", async () => {
  const line = "as markup it can draw and cannot read";
  expect((await weigh(true, "development")).out).toContain(line);
  expect((await weigh(true)).out).not.toContain(line);
  expect((await weigh(true)).out).not.toContain("a parser moved them");
});

// ...and so is what a development entry says when a client component reads a kept child: the line, its causes
// and the watching itself (a Proxy is in a production entry nowhere)
test("the line a development entry says when a client component reads a kept child is not in a production entry", async () => {
  const dev = (await weigh(true, "development")).out;
  const prod = (await weigh(true)).out;
  for (const piece of ["read the props of", "calls a hook", "is a class", "Proxy"]) {
    expect(dev, piece).toContain(piece);
    expect(prod, piece).not.toContain(piece);
  }
});

// ...and what it says of a big shell - a boundary handed more than 2,000 elements - with the counting of them and
// the clock: a production entry holds none of it
test("the line a development entry says of a boundary handed thousands of elements is not in a production entry", async () => {
  const dev = (await weigh(true, "development")).out;
  const prod = (await weigh(true)).out;
  for (const piece of ["elements built in", "wrap them in <Kept>", "performance.now"]) {
    expect(dev, piece).toContain(piece);
    expect(prod, piece).not.toContain(piece);
  }
  // (nor the set of names already told: the only Set of the entry is not that one - same count with and without)
  expect(prod.split("new Set").length).toBeLessThan(dev.split("new Set").length);
});

// ...and what it says when a parser moved nodes in or around a client component, or when the server said a
// nesting while it wrote the page: a production entry holds one short line for the first, nothing of the second
test("the words a development entry has for markup a parser moved are not in a production entry", async () => {
  const dev = (await weigh(true, "development")).out;
  const prod = (await weigh(true)).out;
  for (const piece of ["the HTML is not valid where it stands", "often raw HTML with an unclosed or extra tag", "__bn"]) {
    expect(dev, piece).toContain(piece);
    expect(prod, piece).not.toContain(piece);
  }
  expect(prod).toContain("left without its code");
});

for (const [name, elements] of [["opaque", false], ["elements", true]] as const) {
  test(`the entry of a server page ${elements ? "with" : "without"} the elements piece is within its budget of ${BUDGET[name]} B gzip`, async () => {
    const { minified, gzip } = await weigh(elements);
    const said = `the entry ${elements ? "with" : "without"} elements is ${gzip} B gzip (${minified} B minified); its budget is ${BUDGET[name]} B`;
    if (gzip > BUDGET[name]) throw new Error(`${said}: ${gzip - BUDGET[name]} B over. Take the bytes back, or raise the budget in this file to the measured figure and say what they bought`);
    // (a budget far above what is measured holds nothing: lower it when the entry shrinks)
    if (gzip < BUDGET[name] - 120) throw new Error(`${said}: more than 120 B under. Lower the budget in this file to the measured figure`);
    expect(gzip).toBeLessThanOrEqual(BUDGET[name]);
  });
}

test("the elements piece is what the difference is: an entry built without it holds none of it", async () => {
  const without = boundaryEntrySource({ modules: [], borgo: false }, runtime, (file) => file, { islands: true, elements: false });
  expect(without).not.toContain("<elements>");
  expect(without).not.toContain("function build(");
  expect(boundaryEntrySource({ modules: [], borgo: false }, runtime, (file) => file, { islands: true, elements: true })).toContain("function build(");
});
