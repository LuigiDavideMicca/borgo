import { quiet } from "./page";
// borgo's renderer in a browser: for every case of the renderer's corpus
// (packages/borgo/test/ssr-string/corpus.tsx)
//   1. the DOM its HTML makes equals the DOM react-dom/server's HTML makes, after React's own inline
//      scripts ran;
//   2. hydrating its HTML with DEVELOPMENT React says exactly what hydrating react-dom/server's HTML says:
//      nothing at all for most cases (no mismatch, no recoverable error), and the same warnings where a
//      case warns on purpose;
//   3. the same two, with the server rendering the module as the static-segment transform writes it while
//      the browser has the module as written;
//   4. for the cases that stream: hydration that starts while boundaries are still pending.
// The server is packages/borgo/test/ssr-string/programs/hydrate-server.ts, a process of its own with
// NODE_ENV=production, as `borgo start` renders.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

// read at collection time by a throwaway run of the corpus: the names are the tests
const corpus = fileURLToPath(new URL("../packages/borgo/test/ssr-string/programs/hydrate-server.ts", import.meta.url));
const NAMES = (
  JSON.parse(
    spawnSync(
      "bun",
      [
        "-e",
        `import { cases } from ${JSON.stringify(fileURLToPath(new URL("../packages/borgo/test/ssr-string/corpus.tsx", import.meta.url)).replace(/\\/g, "/"))}; console.log(JSON.stringify(cases.map((c) => ({ name: c.name, async: !!c.async }))));`,
      ],
      { windowsHide: true, encoding: "utf8", timeout: 180_000 },
    ).stdout || "[]",
  ) as { name: string; async: boolean }[]
)
  // a whole document cannot be put inside this harness's <div id="root">
  .filter((c) => c.name !== "fb-html-document");

let server: ChildProcess | undefined;
let base = "";

test.describe.configure({ mode: "parallel" });

test.beforeAll(async () => {
  server = spawn("bun", [corpus], { windowsHide: true, env: { ...process.env, NODE_ENV: "production" }, stdio: ["ignore", "pipe", "inherit"] });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the hydration server did not start")), 60_000);
    let out = "";
    server!.stdout!.on("data", (d: Buffer) => {
      out += d.toString();
      const m = /PORT (\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve("http://127.0.0.1:" + m[1]);
      }
    });
    server!.once("exit", (code) => reject(new Error("the hydration server exited " + code)));
  });
});

test.afterAll(() => {
  server?.kill();
});

type Seen = { before: string; after: string; log: string[]; pending: boolean };
async function visit(page: Page, name: string, r: "react" | "string" | "static", mode: "dom" | "hydrate", settle: number, early = false): Promise<Seen> {
  await page.goto(`${base}/page?case=${encodeURIComponent(name)}&r=${r}&mode=${mode}${early ? "&early=1" : ""}`, { waitUntil: "load" });
  await page.waitForFunction("window.__READY === true", null, { timeout: 15_000 });
  // React reveals streamed boundaries in a batch up to ~300 ms after first paint: none is pending any more
  await page.waitForFunction(() => {
    const comments = document.createTreeWalker(document.getElementById("root")!, NodeFilter.SHOW_COMMENT);
    while (comments.nextNode()) if (comments.currentNode.nodeValue === "$?" || comments.currentNode.nodeValue === "$~") return false;
    return true;
  }, null, { timeout: 15_000 });
  await page.waitForTimeout(settle);
  await quiet(page);
  return page.evaluate(() => ({
    before: (window as any).__BEFORE as string,
    after: document.getElementById("root")!.innerHTML,
    log: ((window as any).__LOG as string[]).filter((x) => !/Download the React DevTools/.test(x)),
    pending: (window as any).__PENDING_AT_HYDRATE as boolean,
  }));
}

test("the corpus was read", () => {
  expect(NAMES.length).toBe(56);
});

for (const c of NAMES) {
  test(`${c.name}: same DOM and same hydration as react-dom/server`, async ({ page }) => {
    test.setTimeout(240_000);
    // the cases name images, stylesheets and media that do not exist
    await page.route(/\.(png|jpg|webp|avif|css|mp4|vtt|swf|woff2|js)$/, (route) =>
      route.request().url().endsWith("/bundle.js") ? route.continue() : route.fulfill({ status: 204, body: "" }),
    );
    const settle = c.async ? 400 : 100;
    // streamed boundaries: react-dom/server also flushes partial segments where the renderer waits for the
    // whole boundary, so the instruction scripts differ and its text keeps its separators; the content must match
    const norm = (h: string) => (c.async ? h.replace(/<script[^>]*>[\s\S]*?<\/script>/g, "").replace(/<!-- -->/g, "") : h);
    const reactDom = await visit(page, c.name, "react", "dom", settle);
    const reactHyd = await visit(page, c.name, "react", "hydrate", settle);
    for (const r of ["string", "static"] as const) {
      const dom = await visit(page, c.name, r, "dom", settle);
      const hyd = await visit(page, c.name, r, "hydrate", settle);
      expect(norm(dom.after), `${r}: DOM before hydration`).toBe(norm(reactDom.after));
      expect(hyd.log, `${r}: what React says while hydrating`).toEqual(reactHyd.log);
      expect(norm(hyd.after), `${r}: DOM after hydration`).toBe(norm(reactHyd.after));
    }
  });
}

for (const c of NAMES.filter((c) => c.async && c.name !== "shell-suspends")) {
  test(`${c.name}: hydration that starts while boundaries are pending`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.route(/\.(png|jpg|webp|avif|css|mp4|vtt|swf|woff2|js)$/, (route) =>
      route.request().url().endsWith("/bundle.js") ? route.continue() : route.fulfill({ status: 204, body: "" }),
    );
    const strip = (h: string) =>
      h
        .replace(/<script[^>]*>[\s\S]*?<\/script>/g, "")
        .replace(/<!-- -->/g, "")
        .replace(/<template[^>]*><\/template>/g, "");
    const reactDom = await visit(page, c.name, "react", "hydrate", 400, true);
    for (const r of ["string", "static"] as const) {
      const ours = await visit(page, c.name, r, "hydrate", 400, true);
      expect(ours.log, `${r}: what React says`).toEqual(reactDom.log);
      expect(strip(ours.after), `${r}: DOM after hydration`).toBe(strip(reactDom.after));
    }
  });
}
