import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { extname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, remove } from "./page";

// client/'s entries in a browser: a Vue component written as a render
// function and one compiled from a single-file component, a Solid one, a
// Svelte 5 one and plain dom code, each bundled by borgo with the plugins of
// the fixture's client.config.ts, on a server of its own under the default
// Content-Security-Policy - then the same app exported, and in borgo dev.
// The frameworks are the fixture's devDependencies, never borgo's.

const appDir = join(process.cwd(), "e2e", "fixtures", "client-entries");
const cli = join(process.cwd(), "packages", "borgo", "src", "cli.ts");

const stop = (proc: ChildProcess | undefined) => {
  if (!proc?.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true });
  else proc.kill("SIGINT");
};

// the page itself, not /healthz: in dev the front answers that while the
// render service is still building
const ready = async (base: string, what: string, ms = 120_000) => {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      if ((await fetch(base + "/", { signal: AbortSignal.timeout(2_000) })).ok) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`${what} never became ready`);
    await new Promise((r) => setTimeout(r, 500));
  }
};

// a refused script, an error thrown by a widget, a hydration mismatch: any of
// them is a failure here, and the console is where the browser says so
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
};

test.describe.configure({ mode: "serial" });

test.describe("a production server", () => {
  let server: ChildProcess | undefined;
  let base = "";

  test.beforeAll(async () => {
    test.setTimeout(420_000);
    const build = spawnSync("bun", [cli, "build"], {
      cwd: appDir,
      shell: process.platform === "win32",
      encoding: "utf8",
      windowsHide: true,
      timeout: 360_000,
      env: { ...process.env, NO_COLOR: "1" },
    });
    expect(build.status, build.stdout + build.stderr).toBe(0);
    expect(build.stdout).toMatch(/public\/assets\/vue-[a-z0-9]+\.js .*client entry/);
    const port = await freePort();
    const apiPort = await freePort();
    base = `http://127.0.0.1:${port}`;
    server = spawn("bun", [cli, "start"], {
      cwd: appDir,
      shell: process.platform === "win32",
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort) },
    });
    await ready(base, "the client entries server");
  });

  test.afterAll(() => stop(server));

  test("a page without react mounts a vue, a solid, a svelte and a plain widget", async ({ page }) => {
    const errors = watchErrors(page);
    const res = await page.goto(base + "/");
    const csp = res!.headers()["content-security-policy"]!;
    // the default policy, unloosened: no eval, nonces on scripts
    expect(csp).toContain("script-src 'self' 'nonce-");
    expect(csp).not.toContain("unsafe-eval");

    const nonce = /'nonce-([^']+)'/.exec(csp)![1];
    const entries = await page.$$eval("script[data-borgo-entry]", (els) =>
      els.map((e) => ({ name: e.getAttribute("data-borgo-entry"), src: e.getAttribute("src"), nonce: (e as HTMLScriptElement).nonce })),
    );
    expect(entries.map((e) => e.name)).toEqual(["vue", "solid", "svelte", "vanilla"]);
    for (const entry of entries) {
      expect(entry.src).toMatch(new RegExp(`^/assets/${entry.name}-[a-z0-9]+\\.js$`));
      expect(entry.nonce).toBe(nonce);
    }
    // no react on this page: the pages' bundle is not loaded at all
    const srcs = await page.$$eval("script[src]", (els) => els.map((e) => e.getAttribute("src")));
    expect(srcs.filter((s) => /\/assets\/(islands-)?client/.test(s ?? ""))).toEqual([]);

    await page.getByTestId("vue-button").click();
    await expect(page.getByTestId("vue-button")).toHaveText("vue 1");
    await page.getByTestId("vue-sfc").click();
    await expect(page.getByTestId("vue-sfc")).toHaveText("hello sfc 1");
    await page.getByTestId("solid-button").click();
    await page.getByTestId("solid-button").click();
    await expect(page.getByTestId("solid-button")).toHaveText("solid 2");
    await page.getByTestId("svelte-button").click();
    await expect(page.getByTestId("svelte-button")).toHaveText("svelte 1");
    // svelte's scoped style, injected at run time under style-src
    await expect(page.getByTestId("svelte-button")).toHaveCSS("font-weight", "700");
    await page.getByTestId("vanilla-button").click();
    await expect(page.getByTestId("vanilla-button")).toHaveText("vanilla 1");
    // the stylesheet the entry imported, linked by the document
    await expect(page.getByTestId("vanilla-button")).toHaveCSS("color", "rgb(200, 0, 0)");
    expect(errors).toEqual([]);
  });

  test("an entry is a hashed file under /assets/, cached as one", async ({ request }) => {
    const html = await (await request.get(base + "/")).text();
    const src = /src="(\/assets\/vue-[a-z0-9]+\.js)"/.exec(html)![1]!;
    const res = await request.get(base + src);
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toContain("immutable");
    expect(res.headers()["content-type"]).toContain("javascript");
  });

  test("beside a page react hydrates, both run", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(base + "/hydrated");
    await hydrated(page.getByTestId("react-button"));
    await page.getByTestId("vanilla-button").click();
    await page.getByTestId("react-button").click();
    await expect(page.getByTestId("react-button")).toHaveText("react 1");
    // react's render left the widget where it was
    await expect(page.getByTestId("vanilla-button")).toHaveText("vanilla 1");
    expect(errors).toEqual([]);
  });

  // docs/recipe-web-component.md: defined by an entry, it renders on a
  // page react hydrates, stays through react's renders and through the page
  // rendered again in place, and is defined anew by the page load that a
  // navigation to its page is
  test("a custom element an entry defines renders, and stays where the docs say it does", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(base + "/element");
    const button = page.locator("x-counter").locator("button");
    await expect(button).toHaveText("clicks 0");
    // borgo-framework/client ran in the entry's bundle, with no react in it
    await expect(page.locator("x-counter")).toHaveAttribute("data-token", "held");
    await button.click();
    await expect(button).toHaveText("clicks 1");

    // a render of react's
    await hydrated(page.getByTestId("react-button"));
    await page.getByTestId("react-button").click();
    await expect(page.getByTestId("react-button")).toHaveText("react 1");
    await expect(button).toHaveText("clicks 1");

    // the page rendered again in place: the loader ran, the document stayed
    const before = await page.getByTestId("at").textContent();
    await page.getByTestId("again").click();
    await expect(page.getByTestId("at")).not.toHaveText(before!);
    await expect(button).toHaveText("clicks 1");
    await expect(page.getByTestId("react-button")).toHaveText("react 1");

    // away and back: two page loads, and the entry defines the element again
    await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
    await page.getByRole("link", { name: "plain" }).click();
    await expect(page.locator("h1")).toHaveText("plain");
    expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBeUndefined();
    expect(await page.evaluate(() => customElements.get("x-counter"))).toBeUndefined();
    await page.goBack();
    await expect(button).toHaveText("clicks 0");

    // navigate() from the entry's copy of borgo goes as a link from this page would
    await page.evaluate(() => ((window as unknown as { kept: number }).kept = 2));
    await page.evaluate(() => void (document.querySelector("x-counter") as unknown as { go(to: string): void }).go("/plain"));
    await expect(page.locator("h1")).toHaveText("plain");
    expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test("a client navigation to or from a page with entries is a page load", async ({ page }) => {
    await page.goto(base + "/plain");
    await hydrated(page);
    await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
    // between two pages without entries the runtime navigates
    await page.getByRole("link", { name: "other" }).click();
    await expect(page.locator("h1")).toHaveText("other");
    expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBe(1);
    await page.getByRole("link", { name: "plain" }).click();
    await expect(page.locator("h1")).toHaveText("plain");

    // to a page with an entry: loaded whole, so the entry runs against it
    await page.getByRole("link", { name: "hydrated" }).click();
    await expect(page.getByTestId("vanilla-button")).toHaveText("vanilla 0");
    expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBeUndefined();
    expect(await page.evaluate(() => document.documentElement.dataset.vanillaRuns)).toBe("1");

    // and away from it: nothing is left running under another page
    await page.evaluate(() => ((window as unknown as { kept: number }).kept = 2));
    await page.getByRole("link", { name: "plain" }).click();
    await expect(page.locator("h1")).toHaveText("plain");
    expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBeUndefined();
    expect(await page.$("script[data-borgo-entry]")).toBeNull();
  });
});

test.describe("borgo export", () => {
  let statik: http.Server | undefined;
  let base = "";
  const site = join(appDir, "dist", "site");

  test.beforeAll(async () => {
    test.setTimeout(420_000);
    const result = spawnSync("bun", [cli, "export"], {
      cwd: appDir,
      shell: process.platform === "win32",
      encoding: "utf8",
      windowsHide: true,
      timeout: 360_000,
      env: { ...process.env, NO_COLOR: "1" },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    // a page that ships only client entries is not zero js
    expect(result.stdout).not.toMatch(/ \/ .*zero js/);
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
    statik = http.createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url!, base).pathname);
      let file = join(site, path);
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
      else if (!extname(file)) file += ".html";
      if (!existsSync(file)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
      createReadStream(file).pipe(res);
    });
    await new Promise<void>((resolve) => statik!.listen(port, "127.0.0.1", resolve));
  });

  test.afterAll(async () => {
    statik?.close();
    // the next run of the production server must not be handed an export build
    await remove(site);
  });

  test("the exported page carries its entries, without a nonce, and they mount", async ({ page }) => {
    const html = readFileSync(join(site, "index.html"), "utf8");
    expect(html).toMatch(/<script type="module" src="\/assets\/svelte-[a-z0-9]+\.js" data-borgo-entry="svelte"><\/script>/);
    expect(html).not.toContain("nonce=");
    const errors = watchErrors(page);
    await page.goto(base + "/");
    await page.getByTestId("svelte-button").click();
    await expect(page.getByTestId("svelte-button")).toHaveText("svelte 1");
    await page.getByTestId("solid-button").click();
    await expect(page.getByTestId("solid-button")).toHaveText("solid 1");
    await expect(page.getByTestId("vue-sfc")).toHaveText("hello sfc 0");
    expect(errors).toEqual([]);
  });
});

test.describe("borgo dev", () => {
  let server: ChildProcess | undefined;
  let base = "";
  const entry = join(appDir, "client", "vanilla.ts");
  let original = "";

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    original = readFileSync(entry, "utf8");
    const port = await freePort();
    const apiPort = await freePort();
    base = `http://127.0.0.1:${port}`;
    server = spawn("bun", [cli, "dev"], {
      cwd: appDir,
      shell: process.platform === "win32",
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort) },
    });
    await ready(base, "the client entries dev server", 180_000);
  });

  // stopped first: restoring the file under a live watcher rebuilds mid-teardown
  test.afterAll(() => {
    stop(server);
    writeFileSync(entry, original);
  });

  test("an edit to an entry rebuilds it and reloads the page that loads it", async ({ page }) => {
    test.setTimeout(120_000);
    // (the channel the word of an edit comes by: one made before it is open is lost)
    const channel = page.waitForResponse((res) => new URL(res.url()).pathname === "/__borgo/dev");
    await page.goto(base + "/");
    await channel;
    await expect(page.getByTestId("vanilla-button")).toHaveText("vanilla 0");
    // dev maps the entry inline: the browser's tools show client/vanilla.ts
    const src = await page.locator('script[data-borgo-entry="vanilla"]').getAttribute("src");
    expect(await (await page.request.get(base + src!)).text()).toContain("sourceMappingURL=data:");
    await page.waitForFunction(() => Boolean((window as unknown as { __BORGO_DEV__?: number | string }).__BORGO_DEV__));
    writeFileSync(entry, original.replace("`vanilla ${count}`", "`edited ${count}`"));
    await expect(page.getByTestId("vanilla-button")).toHaveText("edited 0", { timeout: 60_000 });
  });
});
