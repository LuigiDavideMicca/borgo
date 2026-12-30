// `export const hydrate = "visible"` in the "use client" components of a server page (docs/client-navigation.md): what a
// page whose components all say so asks for, and when; what a visitor may do before; and that the page is then the one
// tree it is without. An app of its own, built and served as it is deployed, its documents by borgo's renderer and
// by react-dom/server.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";

import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { chromium, expect, firefox, test, webkit, type Browser, type Page } from "@playwright/test";

const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const client = (body: string, says = 'export const hydrate = "visible";') => `"use client";\nimport { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";\n${says}\n${body}\n`;
const page = (body: string, more = "") =>
  `import { Island } from "borgo-framework";\nimport { keep, live } from "borgo-framework/keep";\nimport { Count } from "../components/Count";\nimport { Fields } from "../components/Fields";\nexport const hydrate = false;\n${more}\nexport default () => <main>${body}</main>;\n`;
const gap = (vh = 400) => `<div style={{ height: "${vh}vh" }} />`;
const FILES: Record<string, string> = {
  "client.config.ts": 'import { defineClient } from "borgo-framework";\nimport { vue } from "borgo-framework/adapters/vue";\nexport const client = defineClient({ adapters: [vue()] });\n',
  "islands/InVue.vue": '<script setup>\nimport { ref } from "vue";\nconst n = ref(0);\n</script>\n<template><button id="vue" @click="n++">vue {{ n }}</button></template>\n',
  "islands/Isle.tsx": 'import { useState } from "react";\nexport default function Isle() { const [n, set] = useState(0); return <button id="isle" onClick={() => set(n + 1)}>isle {n}</button>; }\n',
  "components/Count.tsx": client(
    "export function Count({ text }: { text: string }) { const [n, set] = useState(0); const id = useId(); return <p><button id={text} data-id={id} onClick={() => set(n + 1)}>{text} {n}</button></p>; }",
  ),
  "components/Always.tsx": client("export function Always() { const [n, set] = useState(0); return <button id=\"always\" onClick={() => set(n + 1)}>always {n}</button>; }", ""),
  "components/Fields.tsx": client(`export function Fields() {
  const [text, setText] = useState("");
  const [area, setArea] = useState("");
  const [pick, setPick] = useState("a");
  const [on, setOn] = useState(false);
  const [n, again] = useState(0);
  return <form action="/sent">
    <input id="controlled" name="controlled" value={text} onChange={(e) => setText(e.target.value)} />
    <textarea id="area" value={area} onChange={(e) => setArea(e.target.value)} />
    <select id="pick" value={pick} onChange={(e) => setPick(e.target.value)}><option>a</option><option>b</option></select>
    <input id="tick" type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
    <input id="free" name="free" defaultValue="" />
    <output>{JSON.stringify([text, area, pick, on])}</output>
    <button id="again" type="button" onClick={() => again(n + 1)}>again {n}</button>
  </form>;
}`),
  "components/Theme.tsx": client(`const Theme = createContext("none");
export function Provide({ children }: { children?: ReactNode }) { const [t, set] = useState("light"); return <section><button id="theme" onClick={() => set("dark")}>{t}</button>{children}</section>; }
export function Read() { return <i id="read">{useContext(Theme)}{useContext(Theme) && ""}</i>; }
export function Under() { const [n, set] = useState(0); return <b id="under" onClick={() => set(n + 1)}>{n}</b>; }`).replace("return <section>", "return <Theme.Provider value={t}><section>").replace("</section>; }", "</section></Theme.Provider>; }"),
  "components/Bare.tsx": client('export function Bare() { useEffect(() => void (document.title = "bare is here"), []); return null; }'),
  "lib/kept.tsx": 'import { keep } from "borgo-framework/keep";\nimport { Count } from "../components/Count";\nexport const Card = keep("card", { revalidate: 3600 }, () => <div className="card"><Count text="card" /></div>);\n',
  "pages/index.tsx": page(`<h1>home</h1><a id="to-far" href="/far">far</a>`),
  "pages/far.tsx": page(`<h1>far</h1><a id="to-plain" href="/plain">plain</a> <a id="to-near" href="/near">near</a><form action="/plain"><input name="q" id="q" /><button id="send">send</button></form>${gap()}<Count text="one" />${gap(300)}<Count text="two" />`),
  "pages/near.tsx": page(`<h1>near</h1><a id="to-far" href="/far">far</a><Count text="one" />${gap()}<Count text="two" />`),
  "pages/plain.tsx": page(`<h1>plain</h1><a id="to-far" href="/far">far</a>`),
  "pages/some.tsx": page(`<h1>some</h1>${gap()}<Count text="one" /><Always />`).replace("\nimport { Fields", '\nimport { Always } from "../components/Always";\nimport { Fields'),
  "pages/fields.tsx": page(`<h1>fields</h1><Fields />`),
  "pages/tree.tsx": page(`<h1>tree</h1>${gap()}<Provide><Read /><Under /><Count text="in" /></Provide>`).replace("\nimport { Fields", '\nimport { Provide, Read, Under } from "../components/Theme";\nimport { Fields'),
  "pages/bare.tsx": page(`<h1>bare</h1>${gap()}<div id="holds"><Bare /></div>`).replace("\nimport { Fields", '\nimport { Bare } from "../components/Bare";\nimport { Fields'),
  "pages/isles.tsx": page(`<h1>isles</h1><Island name="InVue" client="visible" />${gap()}<Island name="Isle" client="visible" />${gap()}<Count text="one" />`),
  "pages/kept.tsx": page(`<h1>kept</h1>${gap()}<Card /><Count text="one" />`, 'export const revalidate = "manual";').replace("\nimport { Fields", '\nimport { Card } from "../lib/kept";\nimport { Fields'),
  "pages/in/_layout.tsx": 'import type { ReactNode } from "react";\nimport { Count } from "../../components/Count";\nexport default ({ children }: { children?: ReactNode }) => <div>{children}<footer><Count text="foot" /></footer></div>;\n',
  "pages/in/index.tsx": `export const hydrate = false;\nexport default () => <main><h1>in</h1>${gap()}</main>;\n`,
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

type App = { dir: string; run: (...args: string[]) => string; serve: (env?: Record<string, string>, command?: string) => Promise<string>; end: () => Promise<void> };
function makeApp(name: string, more: Record<string, string>): App {
  const env = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_ENGINE: "2", NO_COLOR: "1", ...more };
  const dir = mkdtempSync(join(repo, "examples", "tasks", `borgo-near-${name}-`));
  const servers: ChildProcess[] = [];
  cpSync(join(repo, "e2e", "fixtures", "adapter-islands"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  symlinkSync(join(repo, "e2e", "fixtures", "client-entries", "node_modules"), join(dir, "node_modules"), "junction");
  for (const one of ["pages", "islands", "components", "lib"]) rmSync(join(dir, one), { recursive: true, force: true });
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const run = (...args: string[]) => {
    const done = spawnSync(args[0]!, args.slice(1), { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 300_000, env });
    if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
    return done.stdout + done.stderr;
  };
  run("go", "mod", "tidy");
  return {
    dir,
    run,
    async serve(own = {}, command = "start") {
      const [port, api] = [await freePort(), await freePort()];
      const base = `http://127.0.0.1:${port}`;
      const server = spawn("bun", [cli, command], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...env, PORT: String(port), API_PORT: String(api), BORGO_ORIGIN: base, ...own } });
      servers.push(server);
      let log = "";
      for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => (log += chunk));
      await expect.poll(() => fetch(`${base}/far`).then((r) => r.status, () => 0), { timeout: 120_000, message: "the app answers" }).toBe(200).catch((error) => {
        throw new Error(`${error}\n${log}`);
      });
      // (the renderer is loaded behind the first page)
      await new Promise((done) => setTimeout(done, 1_500));
      return base;
    },
    async end() {
      for (const server of servers) {
        const gone = new Promise((done) => (server.exitCode === null ? server.once("exit", done) : done(0)));
        if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
        else server.kill("SIGINT");
        await gone;
      }
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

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
const isLive = (page: Page, id: string) => page.locator(`#${id}`).evaluate((el) => Object.keys(el).some((key) => key.startsWith("__react")));
const works = async (page: Page, id: string) => {
  await expect.poll(() => isLive(page, id), { timeout: 10_000 }).toBe(true);
  const button = page.locator(`#${id}`);
  const n = Number(/\d+$/.exec((await button.textContent())!)![0]);
  await button.click();
  await expect(button).toHaveText(`${id} ${n + 1}`);
};
// React's own file is held until it is let go
const hold = async (page: Page) => {
  let free = () => {};
  const held = new Promise<void>((done) => (free = done));
  await page.route(/\/assets\/b-(?!wait)/, (route) => held.then(() => route.continue().catch(() => {})));
  return () => free();
};

test.describe("a build", () => {
  let app: App;
  const bases: Record<string, string> = {};
  let said = "";
  test.beforeAll(async () => {
    test.setTimeout(600_000);
    app = makeApp("start", {});
    said = app.run("bun", cli, "build");
    for (const [name, env] of [["intarsio", { BORGO_SSR: "borgo" }], ["react-dom", { BORGO_SSR: "react" }]] as const) bases[name] = await app.serve({ ...env });
  });
  test.afterAll(() => app?.end());

  test("the build says which component keeps a page from waiting, and nothing of the others", () => {
    expect(said.match(/pages\/\S+: its client components do not wait.*/g)).toEqual([expect.stringMatching(/^pages\/some\.tsx: .*components\/Always\.tsx does not say/)]);
  });

  for (const engine of ["intarsio", "react-dom"]) test.describe(engine, () => {
    const at = (path: string) => bases[engine] + path;

    test("components far below the fold: the page downloads a script that waits, and React as the first comes near; then it is one tree", async ({ page }) => {
      const seen = await asks(page);
      await page.goto(at("/far"));
      await settle(page);
      expect(seen.react()).toBe(false);
      expect([seen.files.length, seen.files[0]!.name.startsWith("b-wait-")]).toEqual([1, true]);
      expect(seen.sum()).toBeLessThanOrEqual(1_800);
      // near is not seen
      await page.evaluate(() => scrollTo(0, innerHeight * 2.7));
      await expect.poll(() => isLive(page, "one")).toBe(true);
      // the page starts whole
      expect(await isLive(page, "two")).toBe(true);
      await works(page, "one");
      await works(page, "two");
      expect(seen.wrong).toEqual([]);
    });

    test("before that the page is the server's: a link, a form, what is typed; a click on a component is not kept", async ({ page }) => {
      await page.goto(at("/far"));
      await page.locator("#to-plain").click();
      await expect(page.locator("h1")).toHaveText("plain");
      const free = await hold(page);
      await page.goto(at("/far"));
      await page.locator("#q").fill("x");
      await page.locator("#send").click();
      await expect(page).toHaveURL(/\/plain\?q=x$/);
      await page.goto(at("/near"));
      await page.locator("#one").click();
      free();
      await expect.poll(() => isLive(page, "one")).toBe(true);
      await expect(page.locator("#one")).toHaveText("one 0");
      await works(page, "one");
    });

    test("a component on the screen, one in a layout, one that draws nothing; and with one that does not wait, the page of before", async ({ page, request }) => {
      const seen = await asks(page);
      await page.goto(at("/near"));
      await works(page, "one");
      await page.goto(at("/in"));
      await settle(page);
      expect(await isLive(page, "foot")).toBe(false);
      await page.locator("#foot").scrollIntoViewIfNeeded();
      await works(page, "foot");
      await page.goto(at("/bare"));
      await settle(page);
      expect(await page.title()).not.toContain("bare is here");
      await page.locator("#holds").evaluate((el) => el.scrollIntoView());
      await expect(page).toHaveTitle("bare is here");
      await page.goto(at("/some"));
      await expect.poll(() => isLive(page, "one")).toBe(true);
      const html = await (await request.get(at("/some"))).text();
      expect(html).not.toContain("__bw");
      expect(html).toMatch(/<script type="module" src="\/assets\/b-some-/);
      expect(seen.wrong).toEqual([]);
    });

    test("useId, context and server children are what they are on a page that does not wait", async ({ page }) => {
      const seen = await asks(page);
      await page.goto(at("/tree"));
      const before = await page.locator("#in").getAttribute("data-id");
      expect(before).toBeTruthy();
      await page.locator("#theme").scrollIntoViewIfNeeded();
      await works(page, "in");
      expect(await page.locator("#in").getAttribute("data-id")).toBe(before);
      await page.locator("#theme").click();
      await expect(page.locator("#read")).toHaveText("dark");
      await expect(page.locator("#in")).toHaveText("in 1");
      expect(seen.wrong).toEqual([]);
    });
  });

  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) test(`${name}: what is typed before React is here stays, and the component that holds it is told; a tick is not`, async () => {
    const there = await engine.launch().catch((error: unknown) => String(error).split("\n")[0]!);
    if (typeof there === "string") return test.skip(true, `${name} is not installed here: ${there}`);
    try {
      const page = await there.newPage();
      const seen = await asks(page);
      const free = await hold(page);
      await page.goto(`${bases.intarsio}/fields`);
      await page.locator("#controlled").pressSequentially("held");
      await page.locator("#area").pressSequentially("long");
      await page.locator("#pick").selectOption("b");
      await page.locator("#free").pressSequentially("free");
      await page.locator("#controlled").focus();
      await page.keyboard.press("ArrowLeft");
      free();
      await expect.poll(() => isLive(page, "again")).toBe(true);
      await page.waitForTimeout(300);
      console.log(name, await page.locator("output").textContent(), await page.evaluate(() => [document.activeElement!.id, (document.activeElement as HTMLInputElement).selectionStart]));
      await page.locator("#again").click();
      await expect(page.locator("#again")).toHaveText("again 1");
      expect(await page.locator("#controlled").inputValue()).toBe("held");
      expect(await page.locator("#area").inputValue()).toBe("long");
      expect(await page.locator("#pick").inputValue()).toBe("b");
      expect(await page.locator("#free").inputValue()).toBe("free");
      await expect(page.locator("output")).toHaveText('["held","long","b",false]');
      expect(seen.wrong).toEqual([]);
    } finally {
      await (there as Browser).close();
    }
  });
});
