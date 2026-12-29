import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, firefox, test, webkit, type Browser, type Page } from "@playwright/test";
import { startDev, type DevSession } from "./dev-session";

// Islands of Svelte, Vue and Solid (borgo-framework/adapters), in a browser:
// the same app rendered by react-dom/server and by borgo's own renderer
// (BORGO_ENGINE=2), each a build and a server of its own under the default
// Content-Security-Policy, then exported, then in borgo dev. The compilers and
// the frameworks are those of e2e/fixtures/client-entries, a member of the
// workspace: the copy of the fixture is given its node_modules.
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const fixture = join(repo, "e2e", "fixtures", "adapter-islands");
const frameworks = (dir: string) => symlinkSync(join(repo, "e2e", "fixtures", "client-entries", "node_modules"), join(dir, "node_modules"), "junction");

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

function app(name: string): string {
  const dir = mkdtempSync(join(repo, "examples", "tasks", `borgo-adapter-islands-${name}-`));
  dirs.push(dir);
  cpSync(fixture, dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  frameworks(dir);
  run(["go", "mod", "tidy"], dir, {});
  return dir;
}

type Served = { base: string; dir: string; log: () => string };
async function serve(name: string, env: Record<string, string>): Promise<Served> {
  const dir = app(name);
  run(["bun", cli, "build"], dir, env);
  // production has no compiler and no framework: what the server renders with is in the build
  rmSync(join(dir, "node_modules"), { recursive: true, force: true });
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
  return { base, dir, log: () => log };
}

// a refused script or style, a thrown error, a hydration mismatch: each is said here
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    // webkit's note on a header of every document of borgo's
    if ((m.type() === "error" || m.type() === "warning") && !m.text().includes("cross-origin isolated")) errors.push(m.text());
  });
  return errors;
};

const island = (page: Page, name: string, nth = 0) => page.locator(`[data-borgo-island="${name}"]`).nth(nth);
// the server's own element, marked before any script of the page runs: what hydrates keeps it
const markServerButtons = (page: Page) =>
  page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState === "interactive") for (const button of document.querySelectorAll("[data-borgo-island] button")) (button as HTMLElement & { fromServer?: boolean }).fromServer = true;
    });
  });
const fromServer = (page: Page, name: string, nth = 0) => island(page, name, nth).locator("button").evaluate((el) => (el as HTMLElement & { fromServer?: boolean }).fromServer === true);

async function clicks(page: Page, name: string, from: number, nth = 0) {
  const button = island(page, name, nth).locator("button");
  const word = name.toLowerCase();
  // the click that finds the island not taken over yet changes nothing
  await expect(async () => {
    await button.click();
    await expect(button).not.toHaveText(`${word} ${from}`, { timeout: 200 });
  }).toPass();
  await expect(button).toHaveText(new RegExp(`^${word} ${from + 1}$`));
}

async function hydratesAll(page: Page, base: string) {
  const errors = watchErrors(page);
  await markServerButtons(page);
  await page.goto(`${base}/static`);
  await clicks(page, "Svelte", 1);
  await clicks(page, "Svelte", 5, 1);
  await clicks(page, "Vue", 2);
  await clicks(page, "Solid", 3);
  await clicks(page, "Solid", 7, 1);
  for (const [name, nth] of [["Svelte", 0], ["Svelte", 1], ["Vue", 0], ["Solid", 0], ["Solid", 1]] as const) expect(await fromServer(page, name, nth), `${name} ${nth}`).toBe(true);
  await expect(island(page, "Away").locator(".away")).toHaveText(/^wide \d+$/);
  // text of a prop is text
  await expect(island(page, "Vue").locator("h2")).toHaveText("static (</script><b>)");
  // only once it is seen
  const far = island(page, "Vue", 1).locator("button");
  expect(await far.evaluate((el) => "_vei" in el || !!(el as { __vnode?: unknown }).__vnode)).toBe(false);
  await far.scrollIntoViewIfNeeded();
  await clicks(page, "Vue", 9, 1);
  // solid takes one page over once, and is done at the first event: this one comes after
  await clicks(page, "Solid", 8, 2);
  expect(await fromServer(page, "Solid", 2)).toBe(true);
  expect(errors).toEqual([]);
}

let react: Served;
let engine: Served;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  test.setTimeout(600_000);
  react = await serve("react", {});
  engine = await serve("engine", { BORGO_ENGINE: "2" });
});

for (const [renderer, served] of [["react-dom/server", () => react], ["borgo's renderer", () => engine]] as const) {
  test.describe(renderer, () => {
    test("a page that does not hydrate: each island is the server's, taken over", async ({ page, request }) => {
      const { base } = served();
      const res = await request.get(`${base}/static`);
      const html = await res.text();
      const csp = res.headers()["content-security-policy"]!;
      expect(csp).toContain("script-src 'self' 'nonce-");
      const srcs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
      // the loader alone: no react, no client.js
      expect(srcs).toHaveLength(1);
      expect(srcs[0]).toMatch(/^\/assets\/islands-adapters-[a-z0-9]+\.js$/);
      const head = html.slice(0, html.indexOf("</head>"));
      expect([...head.matchAll(/<link rel="stylesheet" href="\/assets\/(island-\w+)-/g)].map((m) => m[1]).sort()).toEqual(["island-Solid", "island-Svelte", "island-Vue"]);
      expect(head).toContain('<meta name="from-svelte" content="static"');
      expect(html).not.toContain("<b>");
      await hydratesAll(page, base);
    });

    test("a page react hydrates: props go in without mounting again", async ({ page }) => {
      const errors = watchErrors(page);
      await markServerButtons(page);
      await page.goto(`${served().base}/hydrated`);
      await clicks(page, "Svelte", 1);
      await clicks(page, "Vue", 2);
      await clicks(page, "Solid", 3);
      await page.locator("#more").click();
      for (const name of ["Svelte", "Vue", "Solid"]) {
        await expect(island(page, name).locator("h2")).toHaveText(`n1 (<b>&"', é)`);
        expect(await fromServer(page, name), name).toBe(true);
      }
      // the state each one held
      await expect(island(page, "Svelte").locator("button")).toHaveText("svelte 2");
      await expect(island(page, "Vue").locator("button")).toHaveText("vue 3");
      await expect(island(page, "Solid").locator("button")).toHaveText("solid 4");
      await expect(island(page, "Svelte").locator("button")).toHaveCSS("color", "rgb(200, 40, 0)");
      await expect(island(page, "Svelte").locator(".badge")).toHaveCSS("color", "rgb(0, 90, 200)");
      await expect(island(page, "Vue").locator("button")).toHaveCSS("color", "rgb(0, 128, 64)");
      await expect(island(page, "Solid").locator("button")).toHaveCSS("color", "rgb(120, 0, 160)");
      expect(errors).toEqual([]);
    });

    test("a client navigation mounts them, and takes them away", async ({ page }) => {
      const errors = watchErrors(page);
      await page.goto(`${served().base}/`);
      await page.evaluate(() => ((window as { same?: boolean }).same = true));
      await page.getByRole("link", { name: "hydrated" }).click();
      await clicks(page, "Svelte", 1);
      await clicks(page, "Vue", 2);
      await clicks(page, "Solid", 3);
      await expect(island(page, "Vue").locator("button")).toHaveCSS("color", "rgb(0, 128, 64)");
      await expect(island(page, "Away").locator(".away")).toBeVisible();
      await page.getByRole("link", { name: "home" }).click();
      await expect(page.getByRole("heading", { name: "home" })).toBeVisible();
      // solid's own cleanup ran, and svelte's tag left <head>
      await expect(page.locator("body")).toHaveAttribute("data-cleaned", "solid");
      await expect(page.locator('meta[name="from-svelte"]')).toHaveCount(0);
      expect(await page.evaluate(() => (window as { same?: boolean }).same)).toBe(true);
      expect(errors).toEqual([]);
    });

    test("a part that comes later brings its stylesheet, and is never shown without", async ({ page }) => {
      const errors = watchErrors(page);
      // the sheet takes its time: the button may not be seen before it
      await page.route("**/assets/island-Late-*.css", async (route) => (await new Promise((r) => setTimeout(r, 700)), route.continue()));
      await page.addInitScript(() => {
        const colors: string[] = ((window as { seen?: string[] }).seen = []);
        const look = () => {
          const el = document.querySelector<HTMLElement>("main .late");
          if (el?.offsetParent) colors.push(getComputedStyle(el).color);
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await page.goto(`${served().base}/stream`);
      const button = page.locator("main .late");
      await expect(async () => {
        await button.click();
        await expect(button).toHaveText(/^late [1-9]/, { timeout: 200 });
      }).toPass();
      const seen = await page.evaluate(() => (window as { seen?: string[] }).seen!);
      expect([...new Set(seen)]).toEqual(["rgb(10, 20, 30)"]);
      expect(errors).toEqual([]);
    });

    test("one inside a react island is that island's, and moves with it", async ({ page }) => {
      const errors = watchErrors(page);
      await markServerButtons(page);
      await page.goto(`${served().base}/mixed`);
      const own = page.locator(".react > button");
      await expect(async () => {
        await own.click();
        await expect(own).toHaveText(/^react [1-9]/, { timeout: 200 });
      }).toPass();
      const n = /\d+/.exec(await own.innerText())![0];
      await expect(island(page, "Vue").locator("h2")).toHaveText(`inside ${n} ()`);
      await clicks(page, "Vue", 0);
      // mounted by it alone: the loader left it, and the server's element is still there
      expect(await fromServer(page, "Vue")).toBe(true);
      expect(errors).toEqual([]);
    });

    test("one that fails costs itself: on the server the browser draws it, in the browser the server's stays", async ({ page }) => {
      const res = await page.goto(`${served().base}/broken`);
      expect(res!.status()).toBe(200);
      await expect(page.locator(".mended")).toHaveText("drawn by the browser");
      await expect(page.locator(".kept")).toHaveText("drawn by the server");
      const fine = page.locator(".late");
      await expect(async () => {
        await fine.click();
        await expect(fine).toHaveText(/^fine [1-9]/, { timeout: 200 });
      }).toPass();
      expect(served().log()).toContain("the island Broken failed on the server, and is left to the browser [BORGO_E4162]");
    });

    test("a marker the app's own html holds is not one", async ({ page }) => {
      await page.goto(`${served().base}/posed`);
      const real = page.locator(".late");
      await expect(async () => {
        await real.click();
        await expect(real).toHaveText(/^real [1-9]/, { timeout: 200 });
      }).toPass();
      await expect(page.locator("#posed")).toHaveText("");
    });

    test("a prop that is not data stops the page, and says which", async ({ request }) => {
      expect((await request.get(`${served().base}/function`)).status()).toBe(500);
      expect(served().log()).toContain("props.text is a function");
    });
  });
}

test("among the server children of a client component, shown at once or later", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${engine.base}/toggle`);
  const first = page.locator(".late");
  await expect(async () => {
    await first.click();
    await expect(first).toHaveText(/^first [1-9]/, { timeout: 200 });
  }).toPass();
  await expect(page.locator("#second")).toHaveCount(0);
  await page.locator("#toggle").click();
  await clicks(page, "Solid", 4);
  await expect(page.locator("#second button")).toHaveCSS("color", "rgb(120, 0, 160)");
  // react's render of the component around it left the first where it was
  await expect(first).toHaveText(/^first [1-9]/);
  expect(errors).toEqual([]);
});

test("a module named in shared is one for a react island and one of svelte, and env.ts is its client half on both sides", async ({ page, request }) => {
  const errors = watchErrors(page);
  const html = await (await request.get(`${react.base}/shared`)).text();
  expect(html).toContain('<i id="env">public-name</i>');
  await page.goto(`${react.base}/shared`);
  await expect(async () => {
    await page.locator("#ours").click();
    await expect(page.locator("#theirs")).toHaveText(/^theirs [1-9]/, { timeout: 200 });
  }).toPass();
  await page.locator("#theirs").click();
  const n = /\d+/.exec(await page.locator("#theirs").innerText())![0];
  await expect(page.locator("#ours")).toHaveText(`ours ${n}`);
  await expect(page.locator("#env")).toHaveText("public-name");
  // the server's variables, their names included, are in no file of theirs
  const files = [join(react.dir, ".borgo", "adapter-islands.server.js"), ...readdirSync(join(react.dir, "public", "assets")).filter((name) => name.endsWith(".js")).map((name) => join(react.dir, "public", "assets", name))];
  for (const file of files) expect(readFileSync(file, "utf8"), file).not.toMatch(/VAULT_WORD|vault-default-word/);
  expect(errors).toEqual([]);
});

test("a page with no island of theirs has nothing of them", async ({ request }) => {
  for (const path of ["/", "/plain"]) expect(await (await request.get(react.base + path)).text(), path).not.toMatch(/islands-adapters|island-\w+-[a-z0-9]+\.css|data-borgo-key/);
});

for (const [name, engineOf] of [["firefox", firefox], ["webkit", webkit]] as const) {
  test(`${name} hydrates them`, async () => {
    test.setTimeout(90_000);
    let browser: Browser;
    try {
      browser = await engineOf.launch();
    } catch (error) {
      test.skip(true, `${name} is not installed here: ${String(error).split("\n")[0]}`);
      return;
    }
    try {
      await hydratesAll(await browser.newPage(), react.base);
      const page = await browser.newPage();
      const errors = watchErrors(page);
      await page.goto(`${react.base}/hydrated`);
      for (const [island, from] of [["Svelte", 1], ["Vue", 2], ["Solid", 3]] as const) await clicks(page, island, from);
      await page.goto(`${react.base}/stream`);
      await expect(page.locator("main .late")).toHaveCSS("color", "rgb(10, 20, 30)");
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}

test("exported, on another origin for the files", async () => {
  test.setTimeout(200_000);
  const dir = app("export");
  rmSync(join(dir, "pages", "function.tsx"));
  run(["bun", cli, "export"], dir, { BORGO_ASSET_ORIGIN: "https://cdn.example.test" });
  const html = readFileSync(join(dir, "dist", "site", "static", "index.html"), "utf8");
  expect(html).toMatch(/<script type="module" src="https:\/\/cdn\.example\.test\/assets\/islands-adapters-[a-z0-9]+\.js" data-borgo-islands="[0-9a-f]{32}"/);
  expect(html).toMatch(/<link rel="stylesheet" href="https:\/\/cdn\.example\.test\/assets\/island-Svelte-/);
  const assets = readdirSync(join(dir, "dist", "site", "assets"));
  for (const m of html.matchAll(/\/assets\/([\w.-]+)/g)) expect(assets, m[1]).toContain(m[1]);
});

test.describe("borgo dev", () => {
  let dev: DevSession;
  test.beforeAll(async () => {
    test.setTimeout(200_000);
    dev = await startDev("adapter-islands", {}, frameworks);
  });
  test.afterAll(() => dev?.stop());

  test("they hydrate, and a save of one is on the screen", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    await markServerButtons(page);
    await page.goto(`${dev.base}/static`);
    await clicks(page, "Svelte", 1);
    await clicks(page, "Vue", 2);
    await clicks(page, "Solid", 3);
    expect(errors).toEqual([]);
    dev.edit("islands/Svelte.svelte", "svelte {count}", "edited {count}");
    await expect(island(page, "Svelte").locator("button")).toHaveText("edited 1", { timeout: 30_000 });
    dev.edit("islands/Solid.solid.tsx", "solid {count()}", "again {count()}");
    await expect(island(page, "Solid").locator("button")).toHaveText("again 3", { timeout: 30_000 });
    dev.edit("islands/solid.css", "rgb(120, 0, 160)", "rgb(1, 2, 3)");
    await expect(island(page, "Solid").locator("button")).toHaveCSS("color", "rgb(1, 2, 3)", { timeout: 30_000 });
  });

  test("on a page react hydrates too", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${dev.base}/hydrated`);
    await clicks(page, "Vue", 2);
    await page.locator("#more").click();
    await expect(island(page, "Vue").locator("h2")).toHaveText(`n1 (<b>&"', é)`);
    expect(errors).toEqual([]);
  });
});

