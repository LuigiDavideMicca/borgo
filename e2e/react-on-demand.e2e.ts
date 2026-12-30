// React comes when the first island of a page wants it (docs/client-navigation.md): what a `hydrate = false` page
// asks for, and when. An app of its own, with islands of React and of Vue, rendered by react-dom/server and by
// borgo's own engine, each built and served as it is deployed.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, firefox, test, webkit, type Page } from "@playwright/test";

const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const uses = 'import { Island } from "borgo-framework";\nexport const hydrate = false;\n';
const page = (body: string) => `${uses}export default () => <main>${body}</main>;\n`;
const count = (text: string, client: string) => `<Island name="Count" props={{ text: "${text}" }} client="${client}" />`;
const gap = (vh: number) => `<div style={{ height: "${vh}vh" }} />`;
const FILES: Record<string, string> = {
  "islands/Count.tsx": 'import { useId, useState } from "react";\nexport default function Count({ text }: { text: string }) {\n  const [n, set] = useState(0);\n  return <p><button id={text} onClick={() => set(n + 1)}>{text} {n}</button><label htmlFor={useId()}>note</label><input name={text} defaultValue="" /></p>;\n}\n',
  "islands/InVue.vue": '<script setup>\nimport { ref } from "vue";\nconst props = defineProps(["text"]);\nconst n = ref(0);\nconst text = props.text;\n</script>\n<template><button class="vue" @click="n++">{{ text }} {{ n }}</button></template>\n',
  "client.config.ts": 'import { defineClient } from "borgo-framework";\nimport { vue } from "borgo-framework/adapters/vue";\nexport const client = defineClient({ adapters: [vue()] });\n',
  "pages/index.tsx": page("<h1>home</h1>"),
  "pages/far.tsx": page(`<h1>far</h1>${gap(400)}${count("one", "visible")}${gap(300)}${count("two", "visible")}`),
  "pages/seen.tsx": page(`<h1>seen</h1>${count("one", "visible")}`),
  "pages/now.tsx": page(`<h1>now</h1>${count("one", "load")}${gap(400)}${count("two", "visible")}`),
  "pages/idle.tsx": page(`<h1>idle</h1>${count("one", "idle").replace("<Island", "<Any")}`).replace(uses, `${uses}const Any = Island as any;\n`),
  "pages/vue.tsx": page('<h1>vue</h1><Island name="InVue" props={{ text: "vue" }} />'),
  "pages/both.tsx": page(`<h1>both</h1><Island name="InVue" props={{ text: "vue" }} />${gap(400)}${count("one", "visible")}`),
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const one = createServer();
    one.once("error", reject);
    one.listen({ port: 0, host: "127.0.0.1" }, () => {
      const { port } = one.address() as AddressInfo;
      one.close(() => resolve(port));
    });
  });

for (const engine of ["react-dom", "intarsio"]) test.describe(engine, () => {
  const ENV: Record<string, string | undefined> = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_ENGINE: engine === "intarsio" ? "2" : "", NO_COLOR: "1" };
  let dir = "";
  let base = "";
  let log = "";
  let server: ChildProcess | undefined;
  const run = (args: string[]) => {
    const done = spawnSync(args[0]!, args.slice(1), { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 300_000, env: ENV });
    if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  };

  test.beforeAll(async () => {
    test.setTimeout(600_000);
    dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-adapter-islands-demand-"));
    cpSync(join(repo, "e2e", "fixtures", "adapter-islands"), dir, { recursive: true });
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    symlinkSync(join(repo, "e2e", "fixtures", "client-entries", "node_modules"), join(dir, "node_modules"), "junction");
    for (const one of ["pages", "islands", "components", "lib"]) rmSync(join(dir, one), { recursive: true, force: true });
    for (const [name, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    run(["go", "mod", "tidy"]);
    run(["bun", cli, "build"]);
    const [port, api] = [await freePort(), await freePort()];
    base = `http://127.0.0.1:${port}`;
    server = spawn("bun", [cli, "start"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...ENV, PORT: String(port), API_PORT: String(api), BORGO_ORIGIN: base } });
    for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => (log += chunk));
    await expect.poll(() => fetch(`${base}/readyz`).then((r) => r.status, () => 0), { timeout: 120_000 }).toBe(200);
  });
  test.afterAll(async () => {
    if (server?.pid) {
      const gone = new Promise((done) => server!.once("exit", done));
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
      else server.kill("SIGINT");
      await gone;
    }
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  // the scripts a page asked for: each file's name, its bytes on the wire, and whether React is in it
  async function asks(page: Page) {
    const files: { name: string; bytes: number; react: boolean }[] = [];
    const wrong: string[] = [];
    page.on("pageerror", (error) => wrong.push(String(error)));
    page.on("console", (one) => one.type() === "error" && wrong.push(one.text()));
    page.on("requestfinished", async (request) => {
      if (!/\/assets\/.*\.js$/.test(new URL(request.url()).pathname)) return;
      const [{ responseBodySize: bytes }, text] = await Promise.all([request.sizes(), request.response().then((r) => r!.text())]);
      files.push({ name: new URL(request.url()).pathname.slice(8), bytes, react: /Minified React error/.test(text) });
    });
    return { files, wrong, sum: () => files.reduce((all, one) => all + one.bytes, 0), react: () => files.some((one) => one.react) };
  }
  const settle = (page: Page) => page.waitForLoadState("networkidle").then(() => page.waitForTimeout(300));
  const works = async (page: Page, text: string) => {
    const button = page.locator(`#${text}`);
    await expect(async () => {
      await button.click({ timeout: 1000 });
      await expect(button).not.toHaveText(`${text} 0`, { timeout: 200 });
    }).toPass({ timeout: 10_000 });
    await expect(button).toHaveText(`${text} 1`);
  };

  test("islands far below the fold: the page downloads a loader, and React as the first comes near", async ({ page }) => {
    const seen = await asks(page);
    await page.goto(`${base}/far`);
    await settle(page);
    expect(seen.react()).toBe(false);
    // (the entry, and what the bundler's import() is made of)
    expect(seen.files.length).toBeLessThanOrEqual(2);
    expect(seen.sum()).toBeLessThanOrEqual(1_600);
    // near is not seen: it is there, and not taken over yet
    await page.evaluate(() => scrollTo(0, innerHeight * 2.7));
    await expect.poll(() => seen.react()).toBe(true);
    const taken = () => page.locator("#one").evaluate((el) => Object.keys(el).some((key) => key.startsWith("__react")));
    expect(await taken()).toBe(false);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await expect.poll(taken).toBe(true);
    await works(page, "one");
    await settle(page);
    const all = seen.files.length;
    await page.locator("#two").scrollIntoViewIfNeeded();
    await works(page, "two");
    expect([seen.files.length, seen.wrong]).toEqual([all, []]);
  });

  test("one that is on the screen, or to live at once, has React asked for with the page", async ({ page, request }) => {
    for (const path of ["/now", "/seen", "/idle"]) {
      const seen = await asks(page);
      await page.goto(base + path);
      await works(page, "one");
      await settle(page);
      expect([path, seen.react(), seen.wrong]).toEqual([path, true, []]);
      // the document names every file only where React is wanted whatever the visitor does
      const html = await (await request.get(base + path)).text();
      const named = [...html.matchAll(/\/assets\/([\w.-]+\.js)"/g)].map((one) => one[1]!);
      if (path === "/now") expect(seen.files.filter((one) => !named.includes(one.name))).toEqual([]);
      else expect(seen.files.filter((one) => one.react && named.includes(one.name))).toEqual([]);
      page.removeAllListeners();
    }
  });

  test("a download that fails is said, what the server drew stays, and the next island that wants it has all of them live", async ({ page }) => {
    const seen = await asks(page);
    let down = true;
    await page.route(/\/assets\/islands-react-/, (route) => (down ? route.abort() : route.continue()));
    await page.goto(`${base}/far`);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await expect.poll(() => seen.wrong.join()).toContain("the islands of this page could not be loaded");
    await expect(page.locator("#one")).toHaveText("one 0");
    await page.locator("[name=one]").fill("typed");
    down = false;
    await page.locator("#two").scrollIntoViewIfNeeded();
    await works(page, "two");
    await works(page, "one");
    await expect(page.locator("[name=one]")).toHaveValue("typed");
  });

  for (const [name, browser] of Object.entries({ firefox, webkit })) test(`${name}: React as the first comes near, and after a download that failed`, async () => {
    const there = await browser.launch().catch((error: unknown) => String(error).split("\n")[0]!);
    if (typeof there === "string") return test.skip(true, `${name} is not installed here: ${there}`);
    try {
      const page = await there.newPage();
      const asked: string[] = [];
      let down = true;
      await page.route(/\/assets\/islands-react-/, (route) => (asked.push(route.request().url()), down ? route.abort() : route.continue()));
      await page.goto(`${base}/far`);
      await settle(page);
      expect(asked).toEqual([]);
      const failed = page.waitForEvent("pageerror", (one) => one.message.includes("the islands of this page could not be loaded"));
      await page.locator("#one").scrollIntoViewIfNeeded();
      await failed;
      down = false;
      await page.locator("#two").scrollIntoViewIfNeeded();
      await works(page, "two");
      await works(page, "one");
      // React's own file, which the one asked for imports. A browser may keep that it failed (Safari does): the page
      // is the server's until it is loaded again, and the failure is said once
      const second = await there.newPage();
      const wrong: string[] = [];
      second.on("pageerror", (one) => wrong.push(one.message));
      down = true;
      await second.route(/\/assets\/.*\.js$/, async (route) => {
        const answer = await route.fetch();
        return down && /Minified React error/.test(await answer.text()) ? route.abort() : route.fulfill({ response: answer });
      });
      await second.goto(`${base}/now`);
      await expect.poll(() => wrong.length).toBe(1);
      down = false;
      for (let i = 0; i < 3; i++) await second.evaluate(() => dispatchEvent(new Event("online")));
      await settle(second);
      await second.locator("#one").click();
      // (docs/client-navigation.md says so)
      await expect(second.locator("#one")).toHaveText(name === "webkit" ? "one 0" : "one 1");
      expect(wrong.length).toBe(1);
      await second.reload();
      await works(second, "one");
    } finally {
      await there.close();
    }
  });

  test("one that is taken out of the page while React comes, and put back later, is live", async ({ page }) => {
    const seen = await asks(page);
    let free = () => {};
    const held = new Promise<void>((done) => (free = done));
    await page.route(/\/assets\/islands-react-/, (route) => held.then(() => route.continue()));
    await page.goto(`${base}/now`);
    await page.evaluate(() => {
      const el = document.querySelector("[data-borgo-iid]")!;
      Object.assign(self, { gone: el });
      el.remove();
    });
    free();
    await page.locator("#two").scrollIntoViewIfNeeded();
    await works(page, "two");
    await page.evaluate(() => document.querySelector("h1")!.after((self as unknown as { gone: Element }).gone));
    await works(page, "one");
    expect(seen.wrong).toEqual([]);
  });

  // (a file of the build before, put beside this one's: docs/deploy.md)
  test("a script the build did not record is served all the same, and not for a year", async ({ request }) => {
    writeFileSync(join(dir, "public", "assets", "islands-react-before00.js"), "export {};\n");
    const answer = await request.get(`${base}/assets/islands-react-before00.js`);
    expect([answer.status(), answer.headers()["cache-control"]]).toEqual([200, "no-cache"]);
  });

  test("the files are asked for under the policy of the page: its nonce is on every link", async ({ request }) => {
    const answer = await request.get(`${base}/now`);
    const nonce = /'nonce-([^']+)'/.exec(answer.headers()["content-security-policy"] ?? "")?.[1];
    expect(nonce).toBeTruthy();
    const links = (await answer.text()).match(/<link rel="modulepreload"[^>]*>/g)!;
    expect(links.length).toBeGreaterThan(1);
    for (const link of links) expect(link).toContain(`nonce="${nonce}"`);
  });

  test("a page of another framework's island alone never asks for React, and one with both asks for it when React's is near", async ({ page }) => {
    const seen = await asks(page);
    await page.goto(`${base}/vue`);
    await page.locator(".vue").click();
    await expect(page.locator(".vue")).toHaveText("vue 1");
    await settle(page);
    expect([seen.react(), seen.files.filter((one) => one.name.startsWith("islands-client")).length]).toEqual([false, 0]);
    await page.goto(`${base}/both`);
    await page.locator(".vue").click();
    await expect(page.locator(".vue")).toHaveText("vue 1");
    await settle(page);
    expect(seen.react()).toBe(false);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    expect([seen.react(), seen.wrong]).toEqual([true, []]);
  });
});
