import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectStayed, openMarked, startDev, type DevSession } from "./dev-session";

// React Compiler as an option (docs/react-compiler.md), in a browser: the same
// app built without its react-compiler.json and with it, under react-dom/server,
// under BORGO_ENGINE=2 and with the static-segment transform, then in borgo dev.
// What must hold everywhere: the markup of the server is the same, the browser
// takes it over without a word, every handler answers, and what did not change
// is not drawn again. The compiler is a dev dependency of
// e2e/fixtures/client-entries, whose node_modules the copy is given.
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const packages = (dir: string) => symlinkSync(join(repo, "e2e", "fixtures", "client-entries", "node_modules"), join(dir, "node_modules"), "junction");

const dirs: string[] = [];
const servers: ChildProcess[] = [];
const stop = (proc: ChildProcess) => {
  if (!proc.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true });
  else proc.kill("SIGINT");
};
test.afterAll(() => {
  for (const server of servers) stop(server);
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = (args: string[], cwd: string, env: Record<string, string>) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", windowsHide: true, timeout: 300_000, env: { ...process.env, BORGO_HOST: "127.0.0.1", NO_COLOR: "1", ...env } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout + done.stderr;
};
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

type Served = { base: string; dir: string; built: string };
async function serve(name: string, compiled: boolean, env: Record<string, string>): Promise<Served> {
  const dir = mkdtempSync(join(repo, "examples", "tasks", `borgo-react-compiler-${name}-`));
  dirs.push(dir);
  cpSync(join(repo, "e2e", "fixtures", "react-compiler"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  if (!compiled) rmSync(join(dir, "react-compiler.json"));
  packages(dir);
  run(["go", "mod", "tidy"], dir, {});
  const built = run(["bun", cli, "build"], dir, env);
  const [port, api] = [await freePort(), await freePort()];
  const base = `http://127.0.0.1:${port}`;
  let log = "";
  const server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(api), BORGO_ORIGIN: base, NO_COLOR: "1", ...env },
  });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => (log += chunk));
  servers.push(server);
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(2_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`the ${name} server never answered:\n${log}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  return { base, dir, built };
}

const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  return errors;
};
const drawn = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __drawn: Record<string, number> }).__drawn }));
const since = async (page: Page, before: Record<string, number>, name: string) => ((await drawn(page))[name] ?? 0) - (before[name] ?? 0);

// what the server drew, without what names a build: hashed files, the nonce of the answer
const markup = async (url: string) => {
  const html = await (await fetch(url)).text();
  expect(html).toContain("</html>");
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>|<link[^>]*>/g, "")
    .replace(/nonce="[^"]*"/g, "")
    // the key of its islands, too
    .replace(/ data-borgo-key="\w+"/g, "")
    .replace(/<meta[^>]*(?:nonce|csrf|build)[^>]*>/g, "")
    // the token of this document in the marks around its client components: another at every answer
    .replace(/(<!--~\/?[a-z]\d+\.)[a-z0-9]{8}-->/g, "$1token-->");
};

const renderers: Record<string, Record<string, string>> = {
  react: { BORGO_SSR: "", BORGO_ENGINE: "" },
  static: { BORGO_SSR: "borgo", BORGO_SSR_STATIC: "1" },
  engine: { BORGO_ENGINE: "2" },
};

for (const [name, env] of Object.entries(renderers)) {
  test.describe(`rendered by ${name}`, () => {
    let plain: Served;
    let compiled: Served;
    test.beforeAll(async () => {
      test.setTimeout(420_000);
      plain = await serve(`${name}-plain`, false, env);
      compiled = await serve(`${name}-compiled`, true, env);
    });

    test("the server draws the same markup, with the file and without", async () => {
      for (const path of ["/", "/still"]) expect(await markup(compiled.base + path)).toBe(await markup(plain.base + path));
      expect(compiled.built).toContain("React Compiler");
      expect(plain.built).not.toContain("React Compiler");
    });

    test("a hydrated page: taken over in silence, and what did not change is not drawn again", async ({ page }) => {
      const counts: Record<string, Record<string, number>> = {};
      for (const [what, { base }] of Object.entries({ plain, compiled })) {
        const errors = watchErrors(page);
        await page.goto(base);
        await page.locator("main[data-ready=yes]").waitFor();
        // the element the server sent, kept
        await expect(page.locator("tr[data-row]")).toHaveCount(200);
        let before = await drawn(page);
        await page.locator(".note").fill("abc");
        await expect(page.locator(".said")).toHaveText("3 letters, 200 rows, TABLE-0");
        const typed = await since(page, before, "Row");
        before = await drawn(page);
        await page.locator("tr[data-row='7']").click();
        await expect(page.locator("tr[data-row='7']")).toHaveAttribute("data-chosen", "yes");
        const chosen = await since(page, before, "Row");
        await page.locator("tr[data-row='9']").click();
        await expect(page.locator("[data-chosen]")).toHaveCount(1);
        await page.locator("#by-name").click();
        await expect(page.locator("tr[data-row] td").first()).toContainText("item 0 \u00b7 caff\u00e8 <1> ROW-0");
        await page.locator("#by-name").click();
        await expect(page.locator("tr[data-row] td").first()).toContainText("item 99");
        await page.locator(".filter").fill("item 12");
        await expect(page.locator("tr[data-row]")).toHaveCount(11);
        expect(errors).toEqual([]);
        counts[what] = { typed, chosen };
      }
      expect(counts).toEqual({ plain: { typed: 200, chosen: 200 }, compiled: { typed: 0, chosen: 1 } });
    });

    test("an island, a client component and one the compiler left: all of them answer", async ({ page }) => {
      const errors = watchErrors(page);
      await page.goto(`${compiled.base}/still`);
      await expect(async () => {
        await page.locator(".more").click();
        await expect(page.locator(".more")).not.toHaveText("clicked 0", { timeout: 200 });
      }).toPass();
      const before = await drawn(page);
      await page.locator(".more").click();
      await expect(page.locator(".more")).toHaveText(/clicked [2-9]/);
      expect(await since(page, before, "Item")).toBe(0);
      await page.locator(".picker li button").nth(1).click();
      await expect(page.locator(".picker p")).toHaveText("picked two");
      await expect(page.locator(".board em")).toHaveText("from the server");
      // under react-dom/server a page that is not hydrated ships its islands and no other component
      if (name === "engine") {
        await expect(async () => {
          await page.locator(".board button").click();
          await expect(page.locator(".board button")).not.toHaveText("board 0", { timeout: 200 });
        }).toPass();
        const cards = await drawn(page);
        await page.locator(".board button").click();
        await expect(page.locator(".board button")).toHaveText(/board [2-9]/);
        expect(await since(page, cards, "Card")).toBe(0);
        await expect(page.locator(".board em")).toHaveText("from the server");
        await page.locator(".cleanup").click();
        await expect(page.locator(".cleanup")).toHaveText("added 1");
      }
      expect(errors).toEqual([]);
    });
  });
}

test.describe("borgo dev", () => {
  let dev: DevSession;
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    dev = await startDev("react-compiler", {}, packages);
  });
  test.afterAll(() => dev?.stop());

  test("an edit is on the page with the state it had, whatever the compiler kept of the old one", async ({ page }) => {
    test.setTimeout(180_000);
    const errors = watchErrors(page);
    await openMarked(page, `${dev.base}/`);
    await page.locator(".note").fill("kept");
    await page.locator("tr[data-row='7']").click();
    const before = await drawn(page);
    await page.locator(".note").fill("kept!");
    await expect(page.locator(".said")).toContainText("5 letters");
    expect(await since(page, before, "Row"), "compiled in dev too").toBe(0);

    const state = async () => {
      await expect(page.locator(".note")).toHaveValue("kept!");
      await expect(page.locator("tr[data-row='7']")).toHaveAttribute("data-chosen", "yes");
      await expectStayed(page);
    };
    // the compiled parent
    dev.edit("lib/table.tsx", "TABLE-0", "TABLE-1");
    await expect(page.locator(".said")).toContainText("TABLE-1", { timeout: 30_000 });
    await state();
    // a row in memo, whose props are the ones it had: drawn again all the same
    dev.edit("lib/table.tsx", "ROW-0", "ROW-1");
    await expect(page.locator("tr[data-row='7'] td")).toContainText("ROW-1", { timeout: 30_000 });
    await expect(page.locator("tr[data-row]", { hasText: "ROW-1" })).toHaveCount(200);
    await state();
    // the page, which marks itself
    dev.edit("pages/index.tsx", "HOME-0", "HOME-1");
    await expect(page.locator("h1")).toHaveText("HOME-1", { timeout: 30_000 });
    await state();
    expect(errors.filter((line) => !/React DevTools/.test(line))).toEqual([]);
  });

  test("a save of react-compiler.json builds again, and a name that is gone is said and stops nothing", async ({ page }) => {
    test.setTimeout(180_000);
    const file = join(dev.dir, "react-compiler.json");
    const before = readFileSync(file, "utf8");
    writeFileSync(file, before.replace('["Table"]', '["Tabel"]'));
    await expect.poll(() => dev.said(), { timeout: 30_000 }).toMatch(/the file has no function Tabel at its top.*BORGO_E4171/s);
    await expect(async () => {
      await page.goto(`${dev.base}/`);
      await page.locator("main[data-ready=yes]").waitFor({ timeout: 3_000 });
      const count = await drawn(page);
      await page.locator(".note").fill("a");
      await expect(page.locator(".said")).toContainText("1 letters", { timeout: 1_000 });
      expect(await since(page, count, "Row")).toBeGreaterThan(0);
    }).toPass({ timeout: 40_000 });
    writeFileSync(file, before);
  });

  // there the client components are a bundle of their own
  test("a client component of a server page, under BORGO_ENGINE=2", async ({ page }) => {
    test.setTimeout(240_000);
    const engine = await startDev("react-compiler", { BORGO_ENGINE: "2" }, packages);
    try {
      const errors = watchErrors(page);
      await page.goto(`${engine.base}/still`);
      await expect(async () => {
        await page.locator(".board button").click();
        await expect(page.locator(".board button")).not.toHaveText("board 0", { timeout: 200 });
      }).toPass({ timeout: 30_000 });
      const before = await drawn(page);
      await page.locator(".board button").click();
      await expect(page.locator(".board button")).toHaveText(/board [2-9]/);
      expect(await since(page, before, "Card")).toBe(0);
      expect(errors.filter((line) => !/React DevTools/.test(line))).toEqual([]);
      engine.edit("components/Board.tsx", 'className="card">{text}', 'className="card">{text} CARD-1');
      await expect(page.locator(".card").first()).toHaveText("a CARD-1", { timeout: 30_000 });
    } finally {
      engine.stop();
    }
  });
});
