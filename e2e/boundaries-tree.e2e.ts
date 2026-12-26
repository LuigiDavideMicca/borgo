// A server page's "use client" boundaries against one React tree, in a browser. Each page of
// packages/borgo/test/boundaries-tree/pages.ts is opened twice: as plain React has it (react-dom/server's markup,
// one hydrateRoot of the whole page) and as borgo has it (its renderer's document, its runtime). The components
// log every layout effect with what the DOM holds at that moment, every effect and its cleanup, every handler in
// the order it ran; the page's steps log the DOM between clicks. The two logs must be the same lines: commits,
// transitions, Suspense, error boundaries, context, Activity, StrictMode, portals and ids as in one tree.
// With React's production build, and with its development build (where StrictMode acts).
// The server is packages/borgo/test/boundaries-tree/server.ts, a process of its own.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const program = fileURLToPath(new URL("../packages/borgo/test/boundaries-tree/server.ts", import.meta.url));
// read at collection time: the names are the tests
const PAGES = JSON.parse(
  spawnSync("bun", ["-e", `import { scenarios } from ${JSON.stringify(fileURLToPath(new URL("../packages/borgo/test/boundaries-tree/pages.ts", import.meta.url)).replace(/\\/g, "/"))}; console.log(JSON.stringify(scenarios.map((s) => ({ id: s.id, title: s.title }))));`], { encoding: "utf8", timeout: 60_000 }).stdout || "[]",
) as { id: string; title: string }[];

// Where borgo is not plain React, by design. An error no error boundary catches unmounts React's root: under
// react-dom that is the whole page, which is left empty. Under borgo React's tree is the client components, and
// every one of them is unmounted in the same way - same effects cleaned up, same line in the console - while what
// the server components wrote is not React's to take away, and stays
const DIFFERS: Record<string, { react: string; borgo: string }> = {
  "error-uncaught": { react: "end []", borgo: "end [srvtext=server text]" },
};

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
async function visit(page: Page, id: string, r: "react" | "borgo", env: string): Promise<Result> {
  await page.goto(`${base}/page?page=${encodeURIComponent(id)}&r=${r}&env=${env}`, { waitUntil: "load" });
  await page.waitForFunction("window.__RESULT !== undefined", null, { timeout: 20_000 });
  return page.evaluate(() => (window as unknown as { __RESULT: Result }).__RESULT);
}

test("the comparison pages were read", () => {
  expect(PAGES.length).toBe(32);
});

for (const env of ["production", "development"]) {
  for (const one of PAGES) {
    test(`${one.id} (${env} React): ${one.title}`, async ({ page }) => {
      test.setTimeout(60_000);
      const react = await visit(page, one.id, "react", env);
      const borgo = await visit(page, one.id, "borgo", env);
      // the steps did something: a page whose log is empty on both sides would be equal for nothing
      expect(react.log.length).toBeGreaterThan(1);
      const differs = DIFFERS[one.id];
      if (differs) {
        // the one page that is not React's line for line, and exactly how
        expect(react.log.at(-1)).toBe(differs.react);
        expect(borgo.log.at(-1)).toBe(differs.borgo);
        expect(borgo.log.slice(0, -1), "what was logged after the page was hydrated, but the last line").toEqual(react.log.slice(0, -1));
      } else expect(borgo.log, "what was logged after the page was hydrated").toEqual(react.log);
      expect(borgo.mount, "the order of the first effects").toEqual(react.mount);
      // what React itself says of the page (an error nobody catches, a mismatch) is the same, and nothing else is said
      expect(borgo.said.map((line) => line.slice(0, 60)), "what the console heard").toEqual(react.said.map((line) => line.slice(0, 60)));
    });
  }
}
