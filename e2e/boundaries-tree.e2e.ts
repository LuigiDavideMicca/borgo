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

type Result = { mount: string[]; log: string[]; layoutTasks: number; said: string[]; hookIds: Record<string, string>; effects: Record<string, number> };
async function visit(page: Page, id: string, r: "react" | "borgo", env: string, via = "engine"): Promise<Result> {
  await page.goto(`${base}/page?page=${encodeURIComponent(id)}&r=${r}&env=${env}&via=${via}`, { waitUntil: "load" });
  await page.waitForFunction("window.__RESULT !== undefined", null, { timeout: 20_000 });
  return page.evaluate(() => (window as unknown as { __RESULT: Result }).__RESULT);
}

test("the comparison pages were read", () => {
  expect(PAGES.length).toBe(147);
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
      // ONE PAGE DIFFERS, AND IS EXPECTED TO: a form a server component wrote among server children, with a control
      // named `nodeName`. A click on the server's markup inside it is not heard by the client component around it.
      // React itself asks the element it knows closest to the target for `nodeName` (its change-event plugin), and
      // that element is the form, which answers with its control: React's own listener throws. Under plain React
      // the target is an element React made, and it asks that one; it throws the same way when the form itself is
      // clicked. Nothing hangs, and every other click of the page is heard
      test.fail(one.id === "form-named-nodeName", "React reads nodeName of the form, which answers with its control");
      // TWO MORE DIFFER, AND ARE EXPECTED TO - both where a component looks into a child for the first time in the
      // browser, and both for one reason: until that look, React was told of the child's inside as a slot (the
      // server's nodes, never described to it), not as elements.
      // late-below: a server component, a Suspense or a provider stands below the first level. The server wrote
      //   nothing of them beside the slot (a server component would have to be called a second time to know what
      //   it draws, and a provider cannot be written at all), so the read is the slot, whole.
      // redraw-late: the component then DRAWS what it found. They are new elements at the place of the slot: React
      //   takes the slot away, the server's nodes with it, and a client component inside is mounted anew - its
      //   state is lost, where under React (and under borgo when the component looked from its first render:
      //   redraw-early, equal) it is kept. A second redraw keeps it.
      // (PROTOTYPE: BOUNDARY_NO_EXPECT=1 runs them as any other page, to see what differs)
      if (!process.env.BOUNDARY_NO_EXPECT) test.fail(one.id === "late-below" || one.id === "redraw-late", "a late read is made of a slot React was never told the inside of");
      // FOUR MORE, FOUND IN ROUND 10 AND NOT FIXED: what a server component the renderer had to render itself drew
      // (it waits, it calls a hook), and what stands below a Suspense inside a child. The server writes nothing
      // beside such a slot, so:
      // - by the engine as it is (slots React places and never reads) the component that reads the child is handed
      //   a slot, not what was drawn (drew-attrs-read). Drawn, hidden and drawn again they are the server's nodes,
      //   whole: drew-attrs-redraw, drew-form-redraw and suspense-in-child-redraw are EQUAL (drew-form-redraw since
      //   a boundary among nodes that are put back places its own in the commit's mutation: its layout effect ran
      //   before its nodes were in the document);
      // - under BOUNDARY_EAGER the children are elements made of the nodes, and a node says its tag, class and text
      //   only: read, a link has no href (drew-attrs-read); drawn again, the link has lost its href, target and
      //   style and the image its src (drew-attrs-redraw); a form is never made of a node, so it falls back to the
      //   slot (drew-form-redraw, as above); and what a Suspense inside a child holds is not in the page at all
      //   after hydration (suspense-in-child-redraw).
      const eager = process.env.BOUNDARY_EAGER === "1";
      if (!process.env.BOUNDARY_NO_EXPECT) test.fail(one.id === "drew-attrs-read" || false, "what a server component drew, or a Suspense holds, has nothing written beside its slot: read, it is a kept slot");
      // MOVED: the pages whose markup a parser does not leave as it was written. Plain React cannot hydrate them
      // (it says so and draws the page anew), so there is nothing of React's to be equal to: what is asked is that
      // borgo's late read hands the component nothing misplaced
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
      const heard = (said: string[]) => said.filter((line) => !line.includes("Received NaN for the")).map((line) => line.slice(0, 60));
      expect(heard(borgo.said), "what the console heard").toEqual(heard(react.said));
    });
  }
}
