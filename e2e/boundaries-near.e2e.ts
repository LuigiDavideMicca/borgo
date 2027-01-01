import { aheadOn, freePort } from "./page";
// `export const hydrate = "visible"` in the "use client" components of a server page (docs/client-navigation.md): what a
// page whose components all say so asks for, and when; what a visitor may do before; and that the page is then the one
// tree it is without. An app of its own, built and served as it is deployed, its documents by borgo's renderer and
// by react-dom/server.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";

import { createServer as createFiles } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join } from "node:path";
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
  // what visitors wrote, shown as they wrote it; and a client component that does not wait, on a page that is kept
  "islands/Chat.tsx": 'import { useEffect, useState } from "react";\nexport default function Chat() { const [html, set] = useState(""); useEffect(() => void fetch("/chat.html").then((r) => r.text()).then(set), []); return <div id="chat" dangerouslySetInnerHTML={{ __html: html }} />; }\n',
  "islands/Isle.tsx": 'import { useState } from "react";\nexport default function Isle() { const [n, set] = useState(0); return <button id="isle" onClick={() => set(n + 1)}>isle {n}</button>; }\n',
  "islands/Typed.tsx": 'import { useState } from "react";\nexport default function Typed() { const [n, set] = useState(0); return <><input id="typed" onInput={() => set((n) => n + 1)} /><b id="times">{n}</b></>; }\n',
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
  // drawn again before the browser has a moment: what was typed is out of the field by then
  "components/Soon.tsx": client('import { useLayoutEffect } from "react";\nexport function Soon() { const [text, set] = useState(""); const [n, again] = useState(0); useLayoutEffect(() => again(1), []); return <><input id="soon" data-n={n} value={text} onChange={(e) => set(e.target.value)} /><u>{text}</u></>; }'),
  // fields that show something else than what is written in them, and nobody touched
  "components/Untouched.tsx": client(`export function Untouched() {
  const [heard, hear] = useState<string[]>([]);
  const on = (e: { currentTarget: { id: string } }) => { const { id } = e.currentTarget; hear((all) => [...all, id]); };
  return <div id="untouched">
    <input id="range" type="range" onInput={on} /><input id="color" type="color" onInput={on} /><input id="most" type="range" max="10" defaultValue="99" onInput={on} />
    <input id="mail" type="email" defaultValue=" a@b.test " onInput={on} /><textarea id="lines" defaultValue={"\\n a\\n b"} onInput={on} /><select id="none" onInput={on} onChange={on} /><select id="off" onChange={on}><option disabled>x</option><option>y</option></select>
    <input id="mails" type="email" multiple defaultValue=" a@b.test , c@d.test " onInput={on} /><input id="moved" type="range" onInput={on} /><s>{heard.join()}</s>
  </div>;
}`),
  // server children that nobody has seen yet, with a client component among them
  "components/Fold.tsx": client('export function Fold({ children, id = "fold" }: { children?: ReactNode; id?: string }) { const [open, set] = useState(false); return <div style={{ display: "contents" }}><button id={id} onClick={() => set(true)}>open</button>{open && children}</div>; }'),
  // a page that takes a while to be taken over, and is drawn again as soon as it is
  "components/Slow.tsx": client('import { useLayoutEffect } from "react";\nconst busy = (ms: number) => { for (const end = performance.now() + ms; typeof window !== "undefined" && performance.now() < end; ); };\nconst One = () => (busy(30), <i />);\nexport function Slow() { const [text, set] = useState(""); const [n, again] = useState(0); useLayoutEffect(() => again(1), []); return <><input id="slow" data-n={n} value={text} onChange={(e) => set(e.target.value)} />{Array.from({ length: 12 }, (_, k) => <One key={k} />)}<u>{text}</u></>; }'),
  // without a box: nothing the window could be near to
  "components/Banner.tsx": client('export function Banner() { const [on, set] = useState(false); useEffect(() => set(true), []); return <div id="banner" style={{ display: on ? "block" : "none" }}>banner</div>; }'),
  "components/Styled.tsx": client('export function Styled() { useEffect(() => void (document.title = "styled is here"), []); return <style>{"h1{color:navy}"}</style>; }'),
  "components/Many.tsx": client('import { useLayoutEffect } from "react";\nexport function Many() { const [all, set] = useState(["a"]); const [n, again] = useState(0); const [m, soon] = useState(0); useLayoutEffect(() => soon(1), []); return <><select id="many" data-n={m} multiple value={all} onChange={(e) => set([...e.target.selectedOptions].map((one) => one.value))}><option>a</option><option>b</option><option>c</option></select><button id="more" onClick={() => again(n + 1)}>more {n}</button><u>{all.join()}</u></>; }'),
  "components/Bare.tsx": client('export function Bare() { useEffect(() => void (document.title = "bare is here"), []); return null; }'),
  "components/Wrong.tsx": client('export function Wrong() { useEffect(() => console.error("wrong once it is live"), []); return <b>wrong</b>; }'),
  "lib/kept.tsx": 'import { keep } from "borgo-framework/keep";\nimport { Count } from "../components/Count";\nexport const Card = keep("card", { revalidate: 3600 }, () => <div className="card"><Count text="card" /></div>);\n',
  "lib/mine.tsx": 'import { live } from "borgo-framework/keep";\nexport const Mine = live("mine", { fallback: <em>wait</em> }, async ({ ms }: { ms: number }) => { await new Promise((r) => setTimeout(r, ms)); return <b className="mine">mine {ms}</b>; });\n',
  "pages/live.tsx": page(`<h1>live</h1>${gap()}<Mine ms={0} /><Mine ms={600} /><Count text="one" />`, "export const revalidate = 600;").replace("\nimport { Fields", '\nimport { Mine } from "../lib/mine";\nimport { Fields'),
  "pages/index.tsx": page(`<h1>home</h1><a id="to-far" href="/far">far</a> <a href="/wrong">wrong</a>`),
  "pages/far.tsx": page(`<h1>far</h1><a id="to-plain" href="/plain">plain</a> <a id="to-near" href="/near">near</a><form action="/plain"><input name="q" id="q" /><button id="send">send</button></form>${gap()}<Count text="one" />${gap(300)}<Count text="two" />`),
  "pages/near.tsx": page(`<h1>near</h1><a id="to-far" href="/far">far</a><Count text="one" />${gap()}<Count text="two" />`),
  "pages/plain.tsx": page(`<h1>plain</h1><a id="to-far" href="/far">far</a>`),
  "pages/some.tsx": page(`<h1>some</h1>${gap()}<Count text="one" /><Always />`).replace("\nimport { Fields", '\nimport { Always } from "../components/Always";\nimport { Fields'),
  "pages/chat.tsx": page(`<h1>chat</h1><Island name="Chat" /><Always /><Fold><section><p dangerouslySetInnerHTML={{ __html: "<i>raw</i>" }} /><Count text="inner" /></section></Fold>`, "export const revalidate = 600;").replace("\nimport { Fields", '\nimport { Always } from "../components/Always";\nimport { Fold } from "../components/Fold";\nimport { Fields'),
  "pages/talk.tsx": page(`<h1>talk</h1><Island name="Chat" /><Always />`).replace("\nimport { Fields", '\nimport { Always } from "../components/Always";\nimport { Fields'),
  "pages/fields.tsx": page(`<h1>fields</h1><Fields /><Soon />`).replace("\nimport { Fields", '\nimport { Soon } from "../components/Soon";\nimport { Fields'),
  "pages/untouched.tsx": page(`<h1>untouched</h1><Untouched />`).replace("\nimport { Fields", '\nimport { Untouched } from "../components/Untouched";\nimport { Fields'),
  "pages/fold.tsx": page(`<h1>fold</h1>${gap()}<Fold><section><p dangerouslySetInnerHTML={{ __html: "<i>raw</i>" }} /><Count text="inner" /></section><Fold id="deep"><p>text</p><Count text="deepest" /><Fold id="last"><Count text="end" /></Fold></Fold></Fold>`).replace("\nimport { Fields", '\nimport { Fold } from "../components/Fold";\nimport { Fields'),
  "pages/tree.tsx": page(`<h1>tree</h1>${gap()}<Provide><Read /><Under /><Count text="in" /></Provide>`).replace("\nimport { Fields", '\nimport { Provide, Read, Under } from "../components/Theme";\nimport { Fields'),
  "pages/bare.tsx": page(`<h1>bare</h1>${gap()}<div id="holds"><Bare /></div>`).replace("\nimport { Fields", '\nimport { Bare } from "../components/Bare";\nimport { Fields'),
  "pages/slow.tsx": page(`<h1>slow</h1><Island name="Typed" />${gap()}<Slow />`).replace("\nimport { Fields", '\nimport { Slow } from "../components/Slow";\nimport { Fields'),
  "pages/banner.tsx": page(`<h1>banner</h1>${gap()}<div><Banner /></div>`).replace("\nimport { Fields", '\nimport { Banner } from "../components/Banner";\nimport { Fields'),
  "pages/styled.tsx": page(`<h1>styled</h1>${gap()}<div><div style={{ display: "contents" }}><Styled /></div>.</div>`).replace("\nimport { Fields", '\nimport { Styled } from "../components/Styled";\nimport { Fields'),
  "pages/many.tsx": page(`<h1>many</h1><Many />`).replace("\nimport { Fields", '\nimport { Many } from "../components/Many";\nimport { Fields'),
  "pages/wrong.tsx": page(`<h1>wrong</h1>${gap()}<Wrong />`).replace("\nimport { Fields", '\nimport { Wrong } from "../components/Wrong";\nimport { Fields'),
  "pages/isles.tsx": page(`<h1>isles</h1><Island name="InVue" client="visible" />${gap()}<Island name="Isle" client="visible" />${gap()}<Count text="one" />`),
  "pages/kept.tsx": page(`<h1>kept</h1><img name="createTreeWalker" alt="" /><img name="querySelectorAll" alt="" /><img name="head" alt="" />${gap()}<Card /><Count text="one" />`, 'export const revalidate = "manual";').replace("\nimport { Fields", '\nimport { Card } from "../lib/kept";\nimport { Fields'),
  "pages/in/_layout.tsx": 'import type { ReactNode } from "react";\nimport { Count } from "../../components/Count";\nexport default ({ children }: { children?: ReactNode }) => <div>{children}<footer><Count text="foot" /></footer></div>;\n',
  "pages/in/index.tsx": `export const hydrate = false;\nexport default () => <main><h1>in</h1>${gap()}</main>;\n`,
};

type App = { dir: string; run: (...args: string[]) => string; stop: () => Promise<void>; serve: (env?: Record<string, string>, command?: string) => Promise<string>; end: () => Promise<void> };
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
  const stop = async () => {
    for (const server of servers.splice(0)) {
      const gone = new Promise((done) => (server.exitCode === null ? server.once("exit", done) : done(0)));
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
      else server.kill("SIGINT");
      await gone;
    }
  };
  return {
    dir,
    run,
    stop,
    async serve(own = {}, command = "start") {
      const [port, api] = [await freePort(), await freePort()];
      const base = `http://127.0.0.1:${port}`;
      const server = spawn("bun", [cli, command], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...env, PORT: String(port), API_PORT: String(api), BORGO_ORIGIN: base, ...own, ...(own.BORGO_ASSET_ORIGIN ? { BORGO_ASSET_ORIGIN: `${own.BORGO_ASSET_ORIGIN}:${port}` } : {}) } });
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
      await stop();
      // (windows holds the files of a process for a moment after its end)
      await expect.poll(() => { try { return rmSync(dir, { recursive: true, force: true }), true; } catch { return false; } }, { timeout: 30_000 }).toBe(true);
    },
  };
}

// the scripts a page asked for: each file's name, its bytes on the wire, and whether React is in it
const aheads = new WeakMap<Page, ReturnType<typeof aheadOn>>();
async function asks(page: Page) {
  aheads.set(page, aheadOn(page));
  const files: { name: string; bytes: number; react: boolean }[] = [];
  const wrong: string[] = [];
  page.on("pageerror", (error) => wrong.push(String(error)));
  page.on("console", (one) => one.type() === "error" && wrong.push(one.text()));
  page.on("requestfinished", async (request) => {
    if (!/\/assets\/.*\.js$/.test(new URL(request.url()).pathname)) return;
    // (of a page that was left meanwhile there is nothing to read any more)
    const [{ responseBodySize: bytes }, text] = await Promise.all([request.sizes(), request.response().then((r) => r!.text())]).catch(() => [{ responseBodySize: 0 }, ""] as const);
    files.push({ name: new URL(request.url()).pathname.slice(8), bytes, react: /Minified React error/.test(text) });
  });
  return { files, wrong, sum: () => files.reduce((all, one) => all + one.bytes, 0), react: () => files.some((one) => one.react) };
}
test.describe.configure({ timeout: 180_000 });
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

// React waits for its turn, as in a browser that is busy: what is done meanwhile is done between its download and its start
const busy = (page: Page) =>
  page.addInitScript(() => {
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...said: unknown[]) {
      setTimeout(() => post.apply(this, said as [unknown]), 300);
    };
  });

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
    expect(said.match(/pages\/\S+: its client components do not wait.*/g)).toEqual(["chat", "some", "talk"].map((one) => expect.stringMatching(new RegExp(`^pages/${one}\\.tsx: .*components/Always\\.tsx does not say`))));
  });

  for (const engine of ["intarsio", "react-dom"]) test.describe(engine, () => {
    const at = (path: string) => bases[engine] + path;

    test("components far below the fold: the page downloads a script that waits, and React as the first comes near; then it is one tree", async ({ page }) => {
      const seen = await asks(page);
      await page.goto(at("/far"));
      await settle(page);
      expect(seen.react()).toBe(false);
      expect([seen.files.length, seen.files[0]!.name.startsWith("b-wait-")]).toEqual([1, true]);
      expect(seen.sum()).toBeLessThanOrEqual(2_000);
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
      await page.locator("#soon").pressSequentially("soon");
      await page.locator("#controlled").focus();
      await page.keyboard.press("ArrowLeft");
      free();
      await expect.poll(() => isLive(page, "again")).toBe(true);
      await page.waitForTimeout(300);
      expect(await page.locator("#soon").inputValue()).toBe("soon");
      await expect(page.locator("u")).toHaveText("soon");
      // told before anything was drawn again, and the cursor is where it was
      await expect(page.locator("output")).toHaveText('["held","long","b",false]');
      expect(await page.evaluate(() => [document.activeElement!.id, (document.activeElement as HTMLInputElement).selectionStart])).toEqual(["controlled", 3]);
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

  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) test(`${name}: every letter typed while React arrives and takes the page over is there, and heard; and every choice of a list of many`, async () => {
    const there = await engine.launch().catch((error: unknown) => String(error).split("\n")[0]!);
    if (typeof there === "string") return test.skip(true, `${name} is not installed here: ${there}`);
    test.setTimeout(240_000);
    try {
      const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
      for (const wait of [0, 100, 200, 300, 400]) {
        const page = await there.newPage();
        if (wait > 200) await busy(page);
        await page.route(/\/assets\/b-(?!wait)/, async (route) => (await new Promise((done) => setTimeout(done, 250 + wait)), route.continue()));
        await page.goto(`${bases.intarsio}/slow`);
        await page.locator("#slow").focus();
        await page.keyboard.type(letters, { delay: 30 });
        await expect.poll(() => isLive(page, "slow")).toBe(true);
        await expect(page.locator("u")).toHaveText(letters);
        expect(await page.locator("#slow").inputValue()).toBe(letters);
        await page.close();
      }
      const page = await there.newPage();
      const free = await hold(page);
      await page.goto(`${bases.intarsio}/many`);
      await page.locator("#many").selectOption(["a", "c"]);
      free();
      await expect(page.locator("u")).toHaveText("a,c");
      await page.locator("#more").click();
      await expect(page.locator("#more")).toHaveText("more 1");
      expect(await page.locator("#many").evaluate((el) => [...(el as HTMLSelectElement).selectedOptions].map((one) => one.value))).toEqual(["a", "c"]);
    } finally {
      await (there as Browser).close();
    }
  });

  for (const [name, engine] of Object.entries({ firefox, webkit, chromium })) test(`${name}: nothing is reported when the visitor leaves while React is on its way`, async () => {
    const there = await engine.launch().catch((error: unknown) => String(error).split("\n")[0]!);
    if (typeof there === "string") return test.skip(true, `${name} is not installed here: ${there}`);
    try {
      const wrong: string[] = [];
      for (const path of ["/far", "/isles"]) for (let i = 0; i < 3; i++) {
        const page = await there.newPage();
        page.on("pageerror", (error) => wrong.push(error.message));
        let asked = 0;
        // (the next document takes a moment, as one does: the page is there until its first byte)
        await page.route(/\/plain$/, async (route) => (await new Promise((done) => setTimeout(done, 300)), route.continue().catch(() => {})));
        await page.goto(`${bases.intarsio}${path}`);
        await settle(page);
        await page.route(/\/assets\/.*\.js$/, async (route) => (asked++, await new Promise((done) => setTimeout(done, 5_000)), route.continue().catch(() => {})));
        await page.locator(path === "/far" ? "#one" : "#isle").scrollIntoViewIfNeeded();
        await expect.poll(() => asked).toBeGreaterThan(0);
        await page.evaluate(() => void location.assign("/plain"));
        await expect(page.locator("h1")).toHaveText("plain");
        await page.close();
      }
      expect(wrong).toEqual([]);
    } finally {
      await (there as Browser).close();
    }
  });

  test("a letter typed in an island that is live, while the page around it is taken over, is heard once", async ({ page }) => {
    await busy(page);
    await page.route(/\/assets\/b-slow-/, async (route) => (await new Promise((done) => setTimeout(done, 700)), route.continue()));
    await page.goto(`${bases.intarsio}/slow`);
    await expect.poll(() => isLive(page, "typed")).toBe(true);
    await page.locator("#typed").focus();
    await page.keyboard.type("abcdefghijklmnopqrstuvwxyz0123456789", { delay: 30 });
    await expect.poll(() => isLive(page, "slow")).toBe(true);
    await page.waitForTimeout(200);
    await expect(page.locator("#times")).toHaveText("36");
  });

  test("a component without a box - hidden until its effect, a <style>, one in an element that has none - is near where what holds it is", async ({ page }) => {
    const seen = await asks(page);
    for (const [path, here] of [["/banner", () => expect(page.locator("#banner")).toBeVisible()], ["/styled", () => expect(page).toHaveTitle("styled is here")]] as const) {
      await page.goto(bases.intarsio + path);
      await settle(page);
      expect([path, seen.react()]).toEqual([path, false]);
      await page.evaluate(() => scrollTo(0, innerHeight * 3.7));
      await here();
      // (what a file holds is read once it has come: this page's are told of before the next one's are)
      await expect.poll(() => seen.react()).toBe(true);
      await settle(page);
      seen.files.length = 0;
    }
    expect(seen.wrong).toEqual([]);
  });

  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) test(`${name}: a field that nobody touched is not told of, whatever the browser makes of its value`, async () => {
    const there = await engine.launch().catch((error: unknown) => String(error).split("\n")[0]!);
    if (typeof there === "string") return test.skip(true, `${name} is not installed here: ${there}`);
    try {
      const page = await there.newPage();
      const free = await hold(page);
      await page.goto(`${bases.intarsio}/untouched`);
      await page.locator("#moved").focus();
      await page.keyboard.press("ArrowRight");
      free();
      await expect.poll(() => isLive(page, "moved")).toBe(true);
      await expect(page.locator("s")).toHaveText("moved");
      await page.waitForTimeout(300);
      await expect(page.locator("s")).toHaveText("moved");
    } finally {
      await (there as Browser).close();
    }
  });

  test("a box that is ticked before React is here: its component is not told, and shows its own when it is drawn again", async ({ page }) => {
    const free = await hold(page);
    await page.goto(`${bases.intarsio}/fields`);
    await page.locator("#tick").click();
    expect(await page.locator("#tick").isChecked()).toBe(true);
    free();
    await expect.poll(() => isLive(page, "again")).toBe(true);
    await page.waitForTimeout(300);
    await page.locator("#again").click();
    await expect(page.locator("#again")).toHaveText("again 1");
    // (docs/client-navigation.md says so: the component is right, and the visitor ticks it again)
    expect(await page.locator("#tick").isChecked()).toBe(false);
    await expect(page.locator("output")).toHaveText('["","","a",false]');
  });

  test("HTML that a visitor put in the page in the gap is not read as the server's, though it has the word that a kept page shows everybody", async ({ page, request }) => {
    const words = [];
    for (let i = 0; i < 2; i++) words.push(/self\.__b=\["([^"]+)"/.exec(await (await request.get(`${bases.intarsio}/kept`)).text())![1]);
    // (kept: the same for all)
    expect(words[0]).toBe(words[1]);
    const seen = await asks(page);
    await page.goto(`${bases.intarsio}/kept`);
    await settle(page);
    await page.evaluate((word) => {
      const box = document.createElement("div");
      const own = (n: number) => `<!--~b${n}.${word}--><p><button id="evil${n}" data-id="x">evil 0</button></p><!--~/b${n}.${word}--><!--~l${n}.${word}--><template data-b="~l${n}.${word}"><b class="evil">x</b></template><!--~/l${n}.${word}-->`;
      box.id = "chat";
      box.innerHTML = [1, 2, 3, 4].map(own).join("");
      document.querySelector("h1")!.before(box);
    }, words[0]);
    const chat = await page.locator("#chat").innerHTML();
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    await works(page, "card");
    expect(await page.locator("#chat").innerHTML()).toBe(chat);
    for (let n = 1; n < 5; n++) expect(await isLive(page, `evil${n}`)).toBe(false);
    expect(seen.wrong).toEqual([]);
  });

  const wordOf = (html: string) => /self\.__b=\["([^"]+)"/.exec(html)![1]!;
  const forged = (word: string) => [1, 2, 3, 4].map((n) => `<!--~b${n}.${word}--><button class="evil">evil 0</button><!--~/b${n}.${word}--><!--~l${n}.${word}--><template data-b="~l${n}.${word}"><b class="evil">x</b></template><!--~/l${n}.${word}-->`).join("");
  // (each: stored HTML is in the page before the page's entry reads it)
  const INSERTED = {
    "an island, before the entry is here": (page: Page) => page.route(/assets\/b-(?:chat|talk)/, async (route) => (await new Promise((done) => setTimeout(done, 700)), route.continue())),
    "a script of the app's own, deferred": async (page: Page) => {
      await page.route(/own\.js/, (route) => route.fulfill({ contentType: "text/javascript", body: `const http = new XMLHttpRequest(); http.open("GET", "/chat.html", false); http.send(); const box = document.createElement("div"); box.innerHTML = http.responseText; document.querySelector("h1").before(box);` }));
      await page.route(/\/chat$/, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace("</head>", '<script defer src="/own.js"></script></head>') });
      });
    },
    "an island, while the start waits for a view transition": (page: Page) =>
      page.addInitScript(() => {
        const over = new Promise((done) => setTimeout(done, 900));
        Object.assign(document, { __reactViewTransition: { updateCallbackDone: over, finished: over, ready: over, skipTransition() {} } });
      }),
  };
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) test(`${name}: stored HTML with the word of a kept page, put in before the page's entry reads it, is not taken for the server's`, async ({ request }) => {
    const there = await engine.launch().catch((error: unknown) => String(error).split("\n")[0]!);
    if (typeof there === "string") return test.skip(true, `${name} is not installed here: ${there}`);
    try {
      for (const base of [bases.intarsio!, bases["react-dom"]!]) {
        await expect.poll(async () => (await request.get(`${base}/chat`)).headers()["x-borgo-cache"], { timeout: 20_000 }).toBe("hit");
        const word = wordOf(await (await request.get(`${base}/chat`)).text());
        for (const [how, set] of Object.entries(INSERTED)) {
          const page = await there.newPage();
          const seen = await asks(page);
          await page.route(/chat\.html/, (route) => route.fulfill({ contentType: "text/html", body: forged(word) }));
          await set(page);
          await page.goto(`${base}/chat`);
          await expect.poll(() => page.locator(".evil").count()).toBeGreaterThan(3);
          await works(page, "always");
          await page.locator("#fold").click();
          await works(page, "inner");
          const live = await page.locator(".evil").evaluateAll((all) => all.filter((el) => Object.keys(el).some((key) => key.startsWith("__react"))).length);
          // (the 404: WebKit's, for an icon)
          expect([how, live, seen.wrong.filter((one) => !/404/.test(one))]).toEqual([how, 0, []]);
          await page.close();
        }
      }
    } finally {
      await (there as Browser).close();
    }
  });

  test("the line that gives a kept page's markers another word runs under a CDN's hashes and under a strict policy with Trusted Types", async ({ page, request }) => {
    for (const [name, path, env, says] of [
      ["a CDN's copy", "/chat", { BORGO_CDN: "1" }, /script-src[^;]*'sha256-/],
      ["strict", "/kept", { BORGO_CSP: "default-src 'self'; script-src 'strict-dynamic'{nonce}; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; require-trusted-types-for 'script'" }, /'strict-dynamic' 'nonce-/],
    ] as const) {
      const base = await app.serve({ ...env });
      await expect.poll(async () => (await request.get(base + path)).headers()["x-borgo-cache"], { timeout: 20_000 }).toBe("hit");
      const seen = await asks(page);
      const answer = await page.goto(base + path);
      expect([name, answer!.headers()["content-security-policy"]]).toEqual([name, expect.stringMatching(says)]);
      const word = wordOf(await answer!.text());
      const [now, comments] = await page.evaluate(() => {
        const all = Document.prototype.createTreeWalker.call(document, document, 128);
        const found: string[] = [];
        while (all.nextNode()) found.push((all.currentNode as Comment).data);
        return [(self as unknown as { __b: string[] }).__b[0]!, found.filter((one) => one.startsWith("~"))];
      });
      expect([name, now === word, comments.length > 0, comments.filter((one) => !one.endsWith(`.${now}`))]).toEqual([name, false, true, []]);
      if (path === "/kept") await page.locator("#one").scrollIntoViewIfNeeded();
      await works(page, path === "/kept" ? "card" : "always");
      // (the 404: nobody answers the chat)
      expect([name, seen.wrong.filter((one) => !/404/.test(one))]).toEqual([name, []]);
      page.removeAllListeners();
    }
  });

  test("a page that is not kept has no line for it: its word is its visitor's alone", async ({ request }) => {
    const [one, two] = [await (await request.get(`${bases.intarsio}/talk`)).text(), await (await request.get(`${bases.intarsio}/talk`)).text()];
    expect(wordOf(one)).not.toBe(wordOf(two));
    expect(one).toMatch(/<script nonce="[^"]+">self\.__b=\[[^<]*\]<\/script>/);
  });

  test("a page kept for all with parts of each visitor's waits, and its parts stay when it is live", async ({ page, request }) => {
    await expect.poll(async () => (await request.get(`${bases.intarsio}/live`)).headers()["x-borgo-cache"], { timeout: 20_000 }).toBe("hit");
    const seen = await asks(page);
    const answer = await page.goto(`${bases.intarsio}/live`);
    expect(answer!.headers()["x-borgo-cache"]).toBe("hit");
    await settle(page);
    await expect(page.locator(".mine")).toHaveText(["mine 0", "mine 600"]);
    expect([seen.react(), await isLive(page, "one")]).toEqual([false, false]);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    await expect(page.locator(".mine")).toHaveText(["mine 0", "mine 600"]);
    expect(seen.wrong).toEqual([]);
  });

  test("the files are asked for with the page's nonce, from the origin of the build's files, and nothing is refused", async ({ page }) => {
    // (the same server, by its other name)
    const base = await app.serve({ BORGO_ASSET_ORIGIN: "http://localhost" });
    const seen = await asks(page);
    await page.goto(`${base}/far`);
    await settle(page);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    const links = await page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map((one) => [new URL(one.href).origin, one.nonce !== "" && one.nonce === document.scripts[0]!.nonce]));
    expect(links.length).toBeGreaterThan(0);
    expect(await page.evaluate(() => new Set([...document.querySelectorAll("link[rel=modulepreload]")].map((one) => (one as HTMLLinkElement).href)).size)).toBe(links.length);
    for (const link of links) expect(link).toEqual([base.replace("127.0.0.1", "localhost"), true]);
    expect(seen.wrong).toEqual([]);
  });

  test("islands of React's and of another framework on the same page: each asks for its own, and React's file is one", async ({ page }) => {
    const seen = await asks(page);
    await page.goto(`${bases.intarsio}/isles`);
    await expect.poll(async () => (await page.locator("#vue").click(), await page.locator("#vue").textContent())).not.toBe("vue 0");
    await settle(page);
    await page.locator("#isle").scrollIntoViewIfNeeded();
    await works(page, "isle");
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    await works(page, "isle");
    expect(seen.files.filter((one) => one.react).length).toBe(1);
    expect(seen.wrong).toEqual([]);
  });

  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) test(`${name}: a download that fails is said once, the page stays the server's, and it is asked for again`, async () => {
    const there = await engine.launch().catch((error: unknown) => String(error).split("\n")[0]!);
    if (typeof there === "string") return test.skip(true, `${name} is not installed here: ${there}`);
    try {
      for (const how of ["near", "online", "react"]) {
        const page = await there.newPage();
        const wrong: string[] = [];
        page.on("pageerror", (error) => wrong.push(error.message));
        let down = true;
        if (how === "react")
          await page.route(/\/assets\/.*\.js$/, async (route) => {
            const answer = await route.fetch();
            return down && /Minified React error/.test(await answer.text()) ? route.abort() : route.fulfill({ response: answer });
          });
        else await page.route(/\/assets\/b-far-/, (route) => (down ? route.abort() : route.continue()));
        await page.goto(`${bases.intarsio}/far`);
        await page.locator("#one").scrollIntoViewIfNeeded();
        await expect.poll(() => wrong.length).toBe(1);
        expect(wrong[0]).toContain("the client components of this page could not be loaded: no network, or a deploy took their files (docs/deploy.md)");
        await page.locator("#one").click();
        await page.waitForTimeout(300);
        await expect(page.locator("#one")).toHaveText("one 0");
        await page.locator("#q").fill("typed");
        down = false;
        if (how === "near") await page.locator("#two").scrollIntoViewIfNeeded();
        else for (let i = 0; i < 3; i++) await page.evaluate(() => dispatchEvent(new Event("online")));
        if (how === "react" && name === "webkit") {
          await settle(page);
          expect(await isLive(page, "one")).toBe(false);
          await page.reload();
          await page.locator("#one").scrollIntoViewIfNeeded();
        } else expect(await page.locator("#q").inputValue()).toBe("typed");
        await works(page, "one");
        await works(page, "two");
        expect(wrong.length).toBe(1);
        await page.close();
      }
    } finally {
      await (there as Browser).close();
    }
  });

  test("one that has no box of its own is near where what it holds is, and what it has not shown yet is live when it does", async ({ page }) => {
    const seen = await asks(page);
    await page.goto(`${bases.intarsio}/fold`);
    await settle(page);
    expect(await isLive(page, "fold")).toBe(false);
    await page.evaluate(() => scrollTo(0, innerHeight * 3));
    await expect.poll(() => isLive(page, "fold")).toBe(true);
    await page.locator("#fold").click();
    await works(page, "inner");
    await page.locator("#deep").click();
    await works(page, "deepest");
    await page.locator("#last").click();
    await works(page, "end");
    expect(seen.wrong).toEqual([]);
  });

  test("whatever a visitor does first on a page that waits wakes it: a press, a touch, a key, the focus", async ({ page }) => {
    const wakes: Record<string, () => Promise<unknown>> = {
      press: () => page.mouse.down(),
      key: () => page.keyboard.press("Shift"),
      focus: () => page.locator("#to-near").focus(),
      // (what a screen reader sends, or a script: nothing was pressed)
      click: () => page.locator("h1").evaluate((el) => (el as HTMLElement).click()),
      touch: () => page.locator("h1").dispatchEvent("touchstart"),
    };
    for (const [how, wake] of Object.entries(wakes)) {
      await page.goto(`${bases.intarsio}/far`);
      await settle(page);
      expect([how, await isLive(page, "one")]).toEqual([how, false]);
      await wake();
      await expect.poll(() => isLive(page, "one"), { message: how }).toBe(true);
    }
  });

  test("borgo check looks at a page that waits as it is once it is live", () => {
    const done = spawnSync("bun", [cli, "check", bases.intarsio!, "--browser", "--json"], { cwd: app.dir, encoding: "utf8", windowsHide: true, timeout: 120_000, env: { ...process.env, NO_COLOR: "1" } });
    expect(done.stdout).toContain("wrong once it is live");
  });

  test("a page that a mirror serves waits as the origin's does", async ({ page }) => {
    const key = "near-mirror-key-0123456789abcdefghijklmnop";
    const origin = await app.serve({ BORGO_MIRRORS: "one=http://127.0.0.1:1", BORGO_MIRROR_KEY_ONE: key });
    const base = await app.serve({ BORGO_MIRROR_OF: origin, BORGO_MIRROR_SITE: origin, BORGO_MIRROR_KEY: key }, "mirror");
    const seen = await asks(page);
    await page.goto(`${base}/far`);
    await settle(page);
    expect([seen.react(), seen.files.length]).toEqual([false, 1]);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    expect(seen.wrong).toEqual([]);
    // what the mirror keeps has the line that gives its markers another word
    await expect.poll(async () => await (await fetch(`${base}/chat`)).text(), { timeout: 20_000 }).toContain("b[0]=w");
  });

  test("a component that comes near while a download is failing has it asked for once more, and no more than that", async ({ page }) => {
    const wrong: string[] = [];
    page.on("pageerror", (error) => wrong.push(error.message));
    let asked = 0;
    let fail = () => {};
    let down = true;
    await page.route(/\/assets\/b-far-/, async (route) => {
      asked++;
      if (!down) return route.continue();
      await new Promise<void>((done) => (fail = done));
      await route.abort();
    });
    await page.goto(`${bases.intarsio}/far`);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await expect.poll(() => asked).toBe(1);
    await page.locator("#two").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    fail();
    await expect.poll(() => asked).toBe(2);
    const failed = Date.now();
    fail();
    // (said a second later: it may be that the visitor is leaving)
    await expect.poll(() => wrong.length, { intervals: [50] }).toBe(1);
    expect(Date.now() - failed).toBeGreaterThan(900);
    expect(asked).toBe(2);
    await page.locator("#two").hover();
    await page.mouse.down();
    await expect.poll(() => asked).toBe(3);
    await page.mouse.up();
    down = false;
    await page.locator("h1").scrollIntoViewIfNeeded();
    await page.locator("#two").scrollIntoViewIfNeeded();
    fail();
    await works(page, "two");
    expect(wrong.length).toBe(1);
  });

  test("an exported page waits as a served one does", async ({ page }) => {
    test.setTimeout(180_000);
    app.run("bun", cli, "export");
    const root = join(app.dir, "dist", "site");
    const files = createFiles((request, answer) => {
      let file = join(root, new URL(request.url!, "http://x").pathname);
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
      if (!existsSync(file)) return void answer.writeHead(404).end();
      answer.writeHead(200, { "content-type": ({ ".js": "text/javascript", ".html": "text/html; charset=utf-8" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
    });
    await new Promise<void>((done) => files.listen({ port: 0, host: "127.0.0.1" }, done));
    try {
      const seen = await asks(page);
      await page.goto(`http://127.0.0.1:${(files.address() as AddressInfo).port}/far/`);
      await settle(page);
      expect([seen.react(), seen.files.length]).toEqual([false, 1]);
      await page.locator("#one").scrollIntoViewIfNeeded();
      await works(page, "one");
      expect(seen.wrong.filter((one) => !/404/.test(one))).toEqual([]);
      // (a file is everybody's for as long as it is there)
      const at = `http://127.0.0.1:${(files.address() as AddressInfo).port}/talk/`;
      const word = wordOf(await (await fetch(at)).text());
      await page.route(/chat\.html/, (route) => route.fulfill({ contentType: "text/html", body: forged(word) }));
      await INSERTED["an island, before the entry is here"](page);
      await page.goto(at);
      await works(page, "always");
      expect(await page.locator(".evil").evaluateAll((all) => all.map((el) => Object.keys(el).some((key) => key.startsWith("__react"))))).toEqual([false, false, false, false, false, false, false, false].slice(0, await page.locator(".evil").count()));
    } finally {
      await new Promise((done) => (files.closeAllConnections(), files.close(done)));
    }
  });

  // (last: it is another build)
  test("a page that was open before a build in place and a reload asks for the files of its own", async ({ page }) => {
    test.setTimeout(240_000);
    // (borgo reload speaks to the one that serves this folder)
    await app.stop();
    const seen = await asks(page);
    const base = await app.serve();
    await page.goto(`${base}/far`);
    await settle(page);
    writeFileSync(join(app.dir, "components", "Count.tsx"), FILES["components/Count.tsx"]!.replace("{text} {n}</button>", "{text} new {n}</button>"));
    app.run("bun", cli, "build");
    expect(app.run("bun", cli, "reload")).toContain("serving build");
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    await page.reload();
    await page.locator("#one").scrollIntoViewIfNeeded();
    await expect.poll(() => isLive(page, "one")).toBe(true);
    await expect(page.locator("#one")).toHaveText("one new 0");
    expect(seen.wrong).toEqual([]);
  });
});

test.describe("navigation by data", () => {
  let app: App;
  let base = "";
  test.beforeAll(async () => {
    test.setTimeout(600_000);
    app = makeApp("nav", { BORGO_NAVIGATION: "1" });
    app.run("bun", cli, "build");
    base = await app.serve();
  });
  test.afterAll(() => app?.end());
  // the document this is, and whether it goes on being it
  const mark = (page: Page) => page.evaluate(() => void Object.assign(self, { kept: 1 }));
  const kept = (page: Page) => page.evaluate(() => (self as unknown as { kept?: number }).kept === 1);
  const routed = (page: Page) => page.waitForLoadState("networkidle").then(() => page.waitForTimeout(500));

  // (a link that is come to before it is clicked goes by data; one that is clicked at once loads its document:
  // docs/client-navigation.md)
  const follow = async (page: Page, id: string) => {
    await aheads.get(page)!(page.locator(`#${id}`));
    await page.locator(`#${id}`).click();
  };

  test("from a page that is live to one that waits, back and forward: each is live at once, in one document", async ({ page }) => {
    const seen = await asks(page);
    await page.goto(`${base}/near`);
    await works(page, "one");
    await routed(page);
    await mark(page);
    await follow(page, "to-far");
    await expect(page.locator("h1")).toHaveText("far");
    // (far below the window, and live: React is here)
    await expect.poll(() => isLive(page, "two")).toBe(true);
    await works(page, "one");
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("near");
    await works(page, "two");
    await page.goForward();
    await expect(page.locator("h1")).toHaveText("far");
    await works(page, "one");
    await follow(page, "to-plain");
    await expect(page.locator("h1")).toHaveText("plain");
    await follow(page, "to-far");
    await works(page, "two");
    expect(await kept(page)).toBe(true);
    expect(seen.wrong).toEqual([]);
  });

  test("before React is here a link loads its document, and so does the second of two; a step back is the page it says", async ({ page }) => {
    const seen = await asks(page);
    await page.goto(`${base}/near`);
    await works(page, "one");
    await routed(page);
    await mark(page);
    await follow(page, "to-far");
    await expect(page.locator("h1")).toHaveText("far");
    expect(await kept(page)).toBe(true);
    // this document now begins at the second entry, and waits
    await page.reload();
    await settle(page);
    expect(await isLive(page, "one")).toBe(false);
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("near");
    await works(page, "one");
    await page.goto(`${base}/far`);
    const free = await hold(page);
    await page.reload();
    await mark(page);
    await page.evaluate(() => (document.querySelector<HTMLElement>("#to-plain")!.click(), document.querySelector<HTMLElement>("#to-near")!.click()));
    await expect(page.locator("h1")).toHaveText("near");
    expect(await kept(page)).toBe(false);
    free();
    await works(page, "one");
    expect(seen.wrong).toEqual([]);
  });

  test("a page that waited goes on by data once it is live", async ({ page }) => {
    const seen = await asks(page);
    await page.goto(`${base}/far`);
    await settle(page);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    await routed(page);
    await mark(page);
    await follow(page, "to-near");
    await expect(page.locator("h1")).toHaveText("near");
    await works(page, "one");
    expect(await kept(page)).toBe(true);
    expect(seen.wrong).toEqual([]);
  });
});

test("under borgo dev a page waits too, and an edit shows", async ({ page }) => {
  test.setTimeout(240_000);
  const app = makeApp("dev", { NODE_ENV: "" });
  try {
    const base = await app.serve({}, "dev");
    const wrong: string[] = [];
    page.on("pageerror", (error) => wrong.push(error.message));
    await page.goto(`${base}/far`);
    await settle(page);
    expect(await isLive(page, "one")).toBe(false);
    await page.locator("#one").scrollIntoViewIfNeeded();
    await works(page, "one");
    writeFileSync(join(app.dir, "components", "Count.tsx"), FILES["components/Count.tsx"]!.replace("{text} {n}</button>", "{text} edited {n}</button>"));
    await expect(page.locator("#one")).toHaveText("one edited 0", { timeout: 30_000 });
    await page.locator("#one").scrollIntoViewIfNeeded();
    await expect.poll(() => isLive(page, "one")).toBe(true);
    expect(wrong).toEqual([]);
  } finally {
    await app.end();
  }
});
