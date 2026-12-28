// A server page's "use client" boundaries against one React tree, in a browser. Each page of
// packages/borgo/test/boundaries-tree/pages.ts is opened twice: as plain React has it (react-dom/server's markup,
// one hydrateRoot of the whole page) and as borgo has it (its renderer's document, its runtime). The components
// log every layout effect with what the DOM holds at that moment, every effect and its cleanup, every handler in
// the order it ran; the page's steps log the DOM between clicks. The two logs must be the same lines: commits,
// transitions, Suspense, error boundaries, context, Activity, StrictMode, portals and ids as in one tree.
// With React's production build, and with its development build (where StrictMode acts).
// The server is packages/borgo/test/boundaries-tree/server.ts, a process of its own.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const program = fileURLToPath(new URL("../packages/borgo/test/boundaries-tree/server.ts", import.meta.url));
// read at collection time: the names are the tests
const PAGES = JSON.parse(
  spawnSync("bun", ["-e", `import { scenarios } from ${JSON.stringify(fileURLToPath(new URL("../packages/borgo/test/boundaries-tree/pages.ts", import.meta.url)).replace(/\\/g, "/"))}; console.log(JSON.stringify(scenarios.map((s) => ({ id: s.id, title: s.title }))));`], { encoding: "utf8", timeout: 60_000 }).stdout || "[]",
) as { id: string; title: string }[];


let server: ChildProcess | undefined;
let base = "";

test.describe.configure({ mode: "parallel" });

test.beforeAll(async () => {
  server = spawn("bun", [program], { env: { ...process.env, NODE_ENV: "production" }, stdio: ["ignore", "pipe", "inherit"] });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the server of the comparison pages did not start")), 90_000);
    let out = "";
    server!.stdout!.on("data", (d: Buffer) => {
      out += d.toString();
      const m = /PORT (\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve("http://127.0.0.1:" + m[1]);
      }
    });
    server!.once("exit", (code) => reject(new Error("the server of the comparison pages exited " + code)));
  });
});

test.afterAll(() => {
  server?.kill();
});

type Result = { mount: string[]; log: string[]; layoutTasks: number; said: string[]; sent: string; untouched: boolean; kept: boolean; missing: string[]; twice: string[]; final: string; pairs: Record<string, boolean>; hookIds: Record<string, string>; effects: Record<string, number> };
async function visit(page: Page, id: string, r: "react" | "borgo", env: string, via = "engine"): Promise<Result> {
  await page.goto(`${base}/page?page=${encodeURIComponent(id)}&r=${r}&env=${env}&via=${via}`, { waitUntil: "load" });
  await page.waitForFunction("window.__RESULT !== undefined", null, { timeout: 20_000 });
  return page.evaluate(() => (window as unknown as { __RESULT: Result }).__RESULT);
}

test("the comparison pages were read", () => {
  expect(PAGES.length).toBe(497);
});

// The ids themselves, printed: what the server wrote on the element and what useId gave in the browser, for a
// client component in each kind of place among server children - inside a kept slot (what a waiting server
// component drew, a form in it, a Suspense in a child), inside a built child, and directly among the children
for (const via of ["engine", "react"] as const) {
  test(`kept-ids, the ids side by side (${via === "react" ? "the document by react-dom/server" : "borgo's renderer"})`, async ({ page }) => {
    await visit(page, "kept-ids", "borgo", "development", via);
    const pairs = await page.evaluate(() => [...document.querySelectorAll("[data-id]")].map((el) => `${el.getAttribute("data-id")}: server ${el.id} / hook ${(window as unknown as { __IDS: Record<string, string> }).__IDS[el.getAttribute("data-id")!]}`));
    console.log(`IDS ${via}\n  ` + pairs.join("\n  "));
    expect(pairs.length).toBe(5);
    for (const pair of pairs) expect(pair).toMatch(/^\w+: server (\S+) \/ hook \1$/);
  });
}

// via: who writes the document of the page under borgo - its own renderer ("engine"; a page it does not take, one
// with a part still waited for after the first, is react-dom/server's as in server.ts), or react-dom/server for
// every page, with the same records and markers ("react": borgo dev with BORGO_SSR=react)
// The pages that need a real library (packages/borgo/test/boundaries-tree/libraries, not a workspace member:
// `bun install --omit=peer` there, so that the page runs the workspace's React and no second copy). Where the
// folder is not installed they are skipped by name, not left out - on a developer's machine. With CI set they fail
const LIBRARIES = [{ id: "lib-radix-slot", title: "Radix Slot (asChild) and Slottable over a child a server component wrote" }];
const installed = existsSync(fileURLToPath(new URL("../packages/borgo/test/boundaries-tree/libraries/node_modules/@radix-ui/react-slot/package.json", import.meta.url)));
for (const [env, via] of [["production", "engine"], ["development", "engine"], ["production", "react"], ["development", "react"]] as const) {
  for (const one of [...PAGES, ...LIBRARIES]) {
    test(`${one.id} (${env} React${via === "react" ? ", the document by react-dom/server" : ""}): ${one.title}`, async ({ page }) => {
      test.setTimeout(60_000);
      // (in CI the folder is installed by the job, .github/workflows/ci.yml: missing there is a failure, not a skip)
      if (LIBRARIES.includes(one) && process.env.CI) expect(installed, "packages/borgo/test/boundaries-tree/libraries is not installed: bun install --omit=peer there").toBe(true);
      test.skip(LIBRARIES.includes(one) && !installed, "packages/borgo/test/boundaries-tree/libraries is not installed");
      // NO PAGE IS MARKED AS EXPECTED TO DIFFER. The three that were - a form with a control named nodeName, a late
      // read below the first level, a late read that is drawn - differed on the path that is gone (server children
      // as slots React was never told the inside of, read late); they are equal now. What is left of the second
      // is a page of its own, kept-below: a child that holds a Suspense or a provider of the server's is kept, and
      // a component that reads into it is handed what stands for the markup - compared with a plain React page
      // that has a component standing there, which is what the docs say it is given (docs/client-navigation.md)
      // MOVED: the pages whose markup a parser does not leave as it was written. Plain React cannot hydrate them
      // (it says so and draws the page anew), so there is nothing of React's to be equal to: what is asked is that
      // what borgo builds of the nodes hands the component nothing misplaced
      // THE ONE PAGE THAT IS ASKED TO DIFFER, and how: a provider a server component wrote is the server's. The
      // document says "dark" under it, written while the server rendered; the client component, hydrated, reads
      // the context's default - where a page hydrated whole reads "dark" in the browser too. A provider in a
      // client component reaches it on both (docs/client-navigation.md, "Context crosses server children")
      if (one.id === "server-provider") {
        const html = await (await fetch(`${base}/page?page=server-provider&r=borgo&env=${env}&via=${via}`)).text();
        expect(html).toContain('<i data-v="s">dark</i>');
        expect(html).toContain('<i data-v="c">dark</i>');
        const whole = await visit(page, one.id, "react", env);
        const ours = await visit(page, one.id, "borgo", env, via);
        expect(whole.log.find((line) => line.startsWith("themes:"))).toBe("themes: s=dark c=dark");
        expect(ours.log.find((line) => line.startsWith("themes:"))).toBe("themes: s=light c=dark");
        return;
      }
      if (one.id.startsWith("moved-")) {
        const alone = await visit(page, one.id, "borgo", env, via);
        expect(alone.log.filter((line) => / (text|tag it was not written under): (true|false)$/.test(line))).toEqual(["an href on an element that holds another text: false", "a text under a tag it was not written under: false"]);
        return;
      }
      const react = await visit(page, one.id, "react", env);
      const borgo = await visit(page, one.id, "borgo", env, via);
      // the steps did something: a page whose log is empty on both sides would be equal for nothing
      expect(react.log.length).toBeGreaterThan(1);
      // no page is an exception. ONE THING IS NOT BARE REACT'S, on both sides of the comparison: the page plain
      // React is given stands in the boundary a page hydrated whole by borgo stands in (router.ts,
      // makeRouteBoundary; browser.ts), so an error no error boundary of the app catches is compared with what
      // such a page shows - the notice "This page stopped working" in place of the page - and not with the
      // empty page bare React leaves. A server page has the same boundary and the same notice (the owner's
      // decision), and React says the error in the console itself, once
      // (the first line of the log says whether the server's nodes were kept: a document react-dom/server wrote is
      // hydrated as one of borgo's renderer is, and a page drawn anew would differ there)
      if (process.env.BOUNDARY_TOLD) console.log(`LOG ${one.id} ${env} ${via}: untouched ${borgo.untouched}\n  mount: ${borgo.mount.filter((line) => line.includes("borgo: ")).join("\n  mount: ")}\n  borgo: ${borgo.log.join("\n  borgo: ")}\n  react: ${react.log.join("\n  react: ")}\n  said: ${borgo.said.join(" | ").slice(0, 900)}\n  react said: ${react.said.join(" | ").slice(0, 300)}`);
      // MARKUP A PARSER MOVES, and raw HTML that is not whole (nest-*, raw-unbalanced, closer-hoisted-closer*).
      // THE ORACLE OF THESE PAGES IS NOT PLAIN REACT - which cannot hydrate such a document, says so, and draws the
      // page anew from components a server page does not have in the browser. It is the document itself, as a
      // visitor without scripts has it: nothing of borgo's reads the page's HTML back or puts a moved node where
      // it was written (that was a second HTML reader, and a script injection: security review, note 52, N-1).
      // What is asked: every element and every text the server sent stands in the document after the page ran
      // exactly where the browser's parser put it (`untouched`: the document before any code and after it are
      // the same, element for element, comments and scripts aside - so nothing of borgo's is added either); no
      // node was replaced; the client components AFTER the moved markup work; a client component whose own pair
      // of comments the parser parted is left without its code and said once; and in development it is said
      // while the page is written, in React's words
      if (one.id.startsWith("nest-") || one.id === "raw-unbalanced" || one.id === "closer-hoisted-closer" || one.id === "closer-hoisted-closers") {
        const sent = await (await fetch(`${base}/page?page=${encodeURIComponent(one.id)}&r=borgo&env=${env}&via=${via}`)).text();
        expect(sent).not.toContain("(function(t,K,m)");
        expect(sent).not.toContain("data-borgo-raw");
        expect(borgo.log[0]).toBe("-- hydrated, the server's nodes are kept: true");
        expect(borgo.untouched, "the document is what the server sent, as the parser left it").toBe(true);
        // (and text for text: none the server sent is gone, none stands twice - a counter's number aside)
        expect([borgo.missing, borgo.twice], "no text the server sent is missing or stands twice").toEqual([[], []]);
        const left = borgo.said.filter((line) => line.includes("the browser moved nodes"));
        // (development: what is said while the page is read is one report, each thing on lines of its own)
        const reported = borgo.mount.flatMap((line) => line.split("\n\n"));
        const written = reported.filter((line) => line.includes("In HTML, "));
        if (one.id.startsWith("nest-")) {
          // (the parser moved nodes inside the children, between their two comments: they are kept as markup,
          // and both client components - the one inside the moved markup and the one after it - work)
          // ON A DOCUMENT react-dom/server WROTE, in eight of these pages, the client component INSIDE the moved
          // markup is left without its code: its record says "drawn where it stands among the elements", and the
          // children are kept after all (boundary-runtime.js, put). Its nodes are all there. THAT IS SAID, never
          // silent: every record the server wrote is accounted for when the scan ends (lost) - one line for each
          // client component that is not drawn, with its name. (One page has a line more, with either renderer:
          // a <form> in a <form>, whose inner form the parser drops: that parts a pair of the component around
          // it or of a child of it, with either renderer, and the component is left - while the counter inside
          // it, whose own two comments are whole, is drawn where it stands and works. And Firefox's parser
          // does the same to one more, in nest-svg-drawn, that Chromium's and WebKit's leave together: with
          // either renderer, in production and in development)
          const parted = one.id === "nest-form-drawn" || (one.id === "nest-svg-drawn" && test.info().project.name.includes("firefox"));
          // (where the wrapper itself is left - Firefox's svg page - the counter inside it, whose own two comments
          // are whole, is drawn where it stands: so it is with the <form> page in every browser)
          const inner = via === "react" && !parted && ["nest-host-drawn", "nest-host-redraw", "nest-host-read", "nest-list-drawn", "nest-suspense-drawn", "nest-svg-drawn", "nest-table-drawn", "nest-waiting-drawn"].includes(one.id);
          expect(borgo.log.at(-1)).toMatch(inner ? /^counters: nested=0 later=1 \|/ : /^counters: nested=1 later=1 \|/);
          const lines = env === "production" ? left : reported.filter((line) => line.includes("the browser moved nodes"));
          if (one.id === "nest-form-drawn") expect(lines.some((line) => (env === "production" ? /of <\w+>, left/.test(line) : line.includes("in or around <Wrap>"))), lines.join(" | ")).toBe(true);
          expect(lines.length, lines.join(" | ")).toBe((inner ? 1 : 0) + (parted ? 1 : 0));
          if (inner) expect(lines.some((line) => (env === "production" ? /^console\.error: borgo: the browser moved nodes of <\w+>, left as the server wrote it$/.test(line) : line.includes("the browser moved nodes in or around <ClickCard>"))), lines.join(" | ")).toBe(true);
          // said while written, by a development server only, and they are the words React says of the same page
          // (React's development build says them as a format and what goes in it: "In HTML, %s cannot be a
          // descendant of <%s>." with "<div>" and "p")
          expect(written.length > 0, "said in development, never in production").toBe(env === "development");
          // (with either renderer: the <div> in a <p> that every one of these pages holds among the children of
          // a client component - on react-dom/server's, where an element that is described and the child it
          // holds are written at two times, the pair is said all the same)
          if (env === "development") expect(written.some((line) => line.includes("In HTML, <div> cannot be a descendant of <p>.")), written.join(" | ")).toBe(true);
          for (const line of written) {
            const [, tag, how, under] = /In HTML, (<[\w-]+>|text nodes) cannot be a (child|descendant) of <([\w-]+)>/.exec(line)!;
            if (tag !== "text nodes") expect(react.said.some((said) => said.includes(`In HTML, %s cannot be a ${how} of <%s>.`) && said.includes(`${tag} ${under}`)), `React says ${tag} cannot be a ${how} of <${under}>`).toBe(true);
          }
        } else if (one.id === "raw-unbalanced") {
          // (the raw HTML's end tags closed the elements around it: the client component it stands in is parted,
          // left as it stands with the client component among its children, and said once; the one after works)
          expect(borgo.log.at(-1)).toBe("counters: among=0 later=1");
          expect(left.length + reported.filter((line) => line.includes("the browser moved nodes")).length).toBe(1);
          if (env === "production") expect(left[0]).toMatch(/^console\.error: borgo: the browser moved nodes of <\w+>, left as the server wrote it$/);
          else expect(reported.find((line) => line.includes("the browser moved nodes"))).toContain("often raw HTML with an unclosed or extra tag");
        } else expect(borgo.log.at(-1)).toBe("later: 1");
        return;
      }
      // A STRAY </template> among what waits (pages.ts, stray-*). Plain React is given what the browser is not to be: a
      // page without the stray tag in its document. The client component behind the tag is left and said once; all else
      // is alive, in its place, with its own props, and what the page guarded is in nothing that was sent
      if (one.id.startsWith("stray-")) {
        const sent = await (await fetch(`${base}/page?page=${encodeURIComponent(one.id)}&r=borgo&env=${env}&via=${via}`)).text();
        expect([sent.includes("sk_live"), sent.includes("countin")], "sent: what waits, and not what is guarded").toEqual([false, true]);
        const [tag, ns, where] = /^stray-(.+)-(html|svg|math)-(\w+)$/.exec(one.id)!.slice(1) as [string, string, string];
        const lines = [...borgo.said, ...borgo.mount.flatMap((line) => line.split("\n\n"))].filter((line) => line.includes("the browser moved nodes"));
        expect(lines.length, lines.join(" | ")).toBe(tag === "whole" ? 0 : 1);
        if (tag !== "whole" && env === "development") expect(lines[0]).toContain("in or around <CountIn>");
        expect(borgo.said.length, borgo.said.join(" | ")).toBe(env === "production" ? lines.length : 0);
        expect(borgo.log.filter((line) => /^(counters|r links|guarded)/.test(line))).toEqual(["counters: first=1 later=1", "counters: first=1 before=1 after=1 later=2", "r links: " + [1, 2, 3].map((k) => `/r/${k} :: row ${k}`).join(" | "), "guarded: false"]);
        expect(borgo.mount.filter((line) => /^(hand|id) /.test(line)), "handed its own, under the id the server wrote").toEqual(react.mount.filter((line) => /^(hand|id) /.test(line)));
        expect(borgo.mount.filter((line) => line.startsWith("id two")).join()).toContain("true");
        // (WHAT A STRAY TAG REVEALS: what stood behind it, where the tag ended the outermost template - in SVG and MathML
        // borgo's renderer has the template in the drawing, where <desc> or <mtext> holds what gets out - and never alive)
        const out = borgo.log.find((line) => line.startsWith("out: "));
        const hidden = tag === "whole" || tag === "end-open" || (via === "engine" && (ns !== "html" || (where === "nested" && tag !== "ends")));
        expect(out).toBe(hidden ? "out: 0 of 0" : "out: 1 of 1");
        expect(borgo.log.find((line) => line.startsWith("behind it: "))).toBe(hidden ? "behind it: " : "behind it: 0");
        return;
      }
      // PARTED FROM ITS HOLDER AND WHOLE ITSELF (pages.ts, parted-*): drawn on its own
      if (one.id.startsWith("parted-")) {
        const lines = [...borgo.said, ...borgo.mount.flatMap((line) => line.split("\n\n"))].filter((line) => line.includes("the browser moved nodes"));
        // (an open <table>: the two after it stand bare in the table, and are left and said too)
        const table = one.id === "parted-table";
        expect(lines.length, lines.join(" | ")).toBe(table ? 3 : 1);
        expect(borgo.log.at(-1)).toBe(`counters: in=1 later=${table ? 0 : 1}`);
        expect(borgo.mount.filter((line) => line.startsWith("id ")), "each under the id the server wrote").toEqual(["one", ...(table ? [] : ["two"])].map((name) => `id ${name}: the hook's value is an element's id: true`));
        expect(borgo.mount.filter((line) => line === "onClientError: <Needs> stands outside <Gives>").length, "its error is its own, and told once").toBe(one.id === "parted-throws" ? 1 : 0);
        return;
      }
      // A PLACE IS BOUND BY WHAT IT CARRIES (pages.ts, bindx-*; security review, note 53): the oracle is plain
      // React for every client component that is alive - what it is handed, and the links of the second list
      // each on their own text - and the document itself for the rest: nothing the server sent is missing
      if (one.id.startsWith("bindx-")) {
        // (what a component says it was handed is said in its first layout effect: `mount`)
        const pick = (log: string[], start: string) => log.filter((line) => line.startsWith(start));
        const handed = (side: typeof borgo, name: string) => pick(side.mount, "hand " + name);
        const lines = [...borgo.said, ...borgo.mount.flatMap((line) => line.split("\n\n"))].filter((line) => line.includes("the browser moved nodes"));
        const [a, b] = [handed(borgo, "A"), handed(borgo, "B")];
        const later = pick(borgo.log, "counters");
        if (process.env.BOUNDARY_TOLD) console.log(`BIND ${one.id} ${env} ${via}: A ${a.length ? "alive" : "left"}, B ${b.length ? "alive" : "left"}, pairs ${JSON.stringify(borgo.pairs)}, kept ${borgo.kept}, untouched ${borgo.untouched}, lines ${lines.length}\n  A borgo ${a[0]}\n  A react ${handed(react, "A")[0]}\n  ${lines.join("\n  ")}\n  ${pick(borgo.log, "r links")[0]}`);
        expect(handed(react, "B").length).toBe(1);
        // NEVER A PROP OF ANOTHER ROW: a component that is alive is handed what plain React hands it
        if (a.length) expect(a, "the list is handed its own").toEqual(handed(react, "A"));
        if (b.length) expect(b, "the next client component is handed its own").toEqual(handed(react, "B"));
        // A PAIR THAT IS WHOLE IS DRAWN: the next client component and the one after it, wherever the parser left
        // their own two comments under one parent (browser.ts, pairs: read off the document before any code ran)
        // (which pages those are is written here, and the document agrees: after a <table> left open in table
        // mode the comments of both stand in the table and their elements before it - bare pairs, left)
        const whole = !/^bindx-raw-\w+-table(-row)?$/.test(one.id);
        // (BIND_RED: set to run these pages against a source from before note 53, whose closing comments say no
        // number - the document's own pairs cannot be read there, and what is asked of the page is the rest)
        if (!process.env.BIND_RED) expect([borgo.pairs.B, borgo.pairs.later], "the pairs as the document has them").toEqual([whole, whole]);
        if (whole) {
          expect(b.length, "the next client component's own pair is whole: it is alive").toBe(1);
          // (not held against plain React here: on a document with end tags too many it draws the page anew
          // and leaves what the parser put outside its root - every link twice)
          expect(pick(borgo.log, "r links"), "every link of the second list is on its own text, once").toEqual(["r links: " + (one.id.startsWith("bindx-nest-") ? [1, 2, 3, 4, 5] : [1, 2, 3]).map((k) => `/r/${k} :: open row ${k}more ${k}`).join(" | ")]);
          // (and every row of the first list that the server wrote has its own text, wherever the parser left it:
          // an element the parser itself made again to hold what it moved - a link in a link - has none)
          if (one.id.startsWith("bindx-nest-")) expect(pick(borgo.log, "pay rows")[0]!.replace(/^pay rows: /, "").split(" | ").filter((row) => !row.endsWith("NO TEXT")).map((row) => row.replace(/^\/?pay[/-]/, "")), pick(borgo.log, "pay rows")[0]).toEqual([1, 2, 3, 4].map((k) => `${k} :: row ${k}`));
        }
        if (whole) expect(later, "the client component after them works, once").toEqual(["counters: later=1"]);
        else expect([b.length, later], "bare in a table: left, and nothing drawn twice").toEqual([0, ["counters: later=0"]]);
        // ...and one that is not drawn is said, each once: the list (a child of it was parted), and whichever of
        // the two after it the parser parted
        // (what stood BEFORE the markup always works)
        if (/^bindx-(raw|nest)-/.test(one.id)) expect(pick(borgo.log, "before"), "the client component before it works").toEqual(["before: 1"]);
        const dead = [a.length || !("A" in borgo.pairs) ? 0 : 1, b.length ? 0 : 1, later[0] === "counters: later=1" ? 0 : 1].reduce((x, y) => x + y, 0);
        // (a production entry says the name its bundle gave the component: counted there with the inner one's line)
        if (env === "development") expect(lines.filter((line) => /<(Hand|ClickCard)>/.test(line)).length, "each client component that is left is said once").toBe(dead);
        else expect(lines.length).toBeGreaterThanOrEqual(dead);
        if (!dead && !one.id.startsWith("bindx-nest-")) expect(lines.filter((line) => !/<Shows>/.test(line) || env !== "development").length).toBeLessThanOrEqual(1);
        // NO CONTENT MISSING, NONE TWICE: every text the server sent is in the document after the page ran, as
        // often as it was sent. Where React hydrated every client component without drawing one anew, every
        // element and every text is the same NODE, where the parser put it; where it drew one anew (as plain
        // React does on such a document: it says so) and all three are alive, the document is plain React's
        expect(borgo.missing, "no text the server sent is missing").toEqual([]);
        expect(borgo.twice, "no text the server sent stands twice").toEqual([]);
        const anew = borgo.said.some((line) => /#418|#423|#425|Hydration failed|hydrat/i.test(line));
        if (!anew) expect(borgo.kept, "every node the server sent is in the document after the page ran").toBe(true);
        else if (!dead) expect(borgo.final, "drawn anew, as plain React draws it").toBe(react.final);
        return;
      }
      // (<OnlyIfDrawn> among children that were not drawn: what it holds is nowhere in the document)
      if (/^guard-.*-undrawn$/.test(one.id)) {
        const sent = await (await fetch(`${base}/page?page=${encodeURIComponent(one.id)}&r=borgo&env=${env}&via=${via}`)).text();
        expect(sent).toContain("gatebox");
        expect(sent).not.toContain("sk_live");
      }
      // (a healthy page: every client component of it is drawn, and none is said to be left)
      expect([...borgo.said, ...borgo.mount].filter((line) => line.includes("the browser moved nodes")), "no client component is left").toEqual([]);
      expect(borgo.log, "what was logged after the page was hydrated").toEqual(react.log);
      if (one.id === "error-uncaught") {
        expect(borgo.log.at(-1)).toBe('end [] the notice: <main role="alert" data-borgo-error=""><h1>This page stopped working</h1><p>Something on it failed while it was being shown. What you had typed elsewhere is untouched.</p><button type="button">Reload the page</button></main>, alone in #root: true');
        // (nothing of the error is in the notice)
        expect(borgo.log.at(-1)).not.toContain("boom");
        expect(borgo.said.filter((line) => line.includes("boom in render")).length).toBe(1);
      }
      expect(borgo.mount, "the order of the first effects").toEqual(react.mount);
      // what React itself says of the page (an error nobody catches, a mismatch) is the same, and nothing else is said
      // (ONE LINE IS LEFT OUT, on both sides: React's development build says "Received NaN for the `children`
      // attribute" when it is handed <p>{NaN}</p> to hydrate. Under borgo that <p> is the server's markup, which
      // React is never handed, and nothing says it; the component is handed NaN, and the page shows "NaN", as there)
      // (...AND ONE IS BORGO'S OWN, in development only: what a client component that reads a kept child is told -
      // who read which child, why it is kept, what to do. A production page says nothing of it, a development page
      // of the generated family says it exactly where the component reads below a kept child, and of a child
      // that is not kept nobody is told)
      const told = borgo.said.filter((line) => line.includes("borgo: <") && line.includes("read the props of"));
      if (process.env.BOUNDARY_TOLD) for (const line of told) console.log(`TOLD ${one.id} ${env} ${via}: ${line.slice(0, 150)}`);
      if (env === "production") expect(told, "a production page says nothing of a kept child").toEqual([]);
      else if (one.id.startsWith("gen-")) {
        // (a page of the family whose title says "kept": never told on any other. Told where the component reads
        // the PROPS of the kept child - Wrap, which names each child's class. LateRead looks at the type alone,
        // which nothing can watch - React reads the type of every element it draws - and is told nothing)
        if (!one.title.includes("(kept:")) expect(told, "nobody is told of a child that is not kept").toEqual([]);
        else if (one.id.endsWith("-drawn")) expect(told.length, "told of the kept child it read").toBe(1);
      }
      // A BIG SHELL (development): a boundary handed more than 2,000 elements says so once, with what their
      // making cost. A production page says nothing; in <Kept> nothing is made, and nothing is said
      const big = borgo.said.filter((line) => line.includes("elements built in"));
      if (env === "production" || one.id === "time-shell-5000-kept") expect(big, "nothing is said of a big shell").toEqual([]);
      else if (one.id === "time-shell-5000") {
        expect(big.length).toBe(1);
        expect(big[0]).toMatch(/borgo: <PassShell> was handed 15\d\d\d elements built in \d+\.\d ms\. If it only draws them, wrap them in <Kept>\./);
      }
      const heard = (said: string[]) => said.filter((line) => !line.includes("Received NaN for the") && !told.includes(line) && !big.includes(line)).map((line) => line.slice(0, 60));
      expect(heard(borgo.said), "what the console heard").toEqual(heard(react.said));
    });
  }
}
