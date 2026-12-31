// Islands of other frameworks on pages that are navigated by data (docs/design/navigation-format.md, 2.6): what an
// answer says of them, which stay, which go, and that nothing else in a page is taken for one. An app of its own, with
// the islands of e2e/fixtures/adapter-islands and pages written here, built and served as it is deployed.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, firefox, test, webkit, type Browser, type Page } from "@playwright/test";

const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const ENV = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", NO_COLOR: "1" };
let dir = "";
let base = "";
let log = "";
let server: ChildProcess | undefined;

// each says when it starts and when it ends
const live = (what: string) => `((self).live ??= []).${what}`;
const ISLANDS: Record<string, string> = {
  "InSvelte.svelte": `<script>\n  import { onMount } from "svelte";\n  let { text } = $props();\n  let n = $state(0);\n  onMount(() => { ${live('push("+svelte " + text)')}; return () => ${live('push("-svelte " + text)')}; });\n</script>\n<button class="svelte" onclick={() => n++}>{text} {n}</button>\n<style>button { color: rgb(10, 20, 30); }</style>\n`,
  "InVue.vue": `<script setup>\nimport { onMounted, onUnmounted, ref } from "vue";\nconst props = defineProps(["text"]);\nconst n = ref(0);\nconst text = props.text;\nonMounted(() => ${live('push("+vue " + text)')});\nonUnmounted(() => ${live('push("-vue " + text)')});\n</script>\n<template><button class="vue" @click="n++">{{ text }} {{ n }}</button></template>\n`,
  "InSolid.solid.tsx": `/** @jsxImportSource solid-js */\nimport { createSignal, onCleanup, onMount } from "solid-js";\nexport default function InSolid(props: { text: string }) {\n  const [n, set] = createSignal(0);\n  const text = props.text;\n  onMount(() => (${live('push("+solid " + text)').replace("(self)", "(self as any)")}));\n  onCleanup(() => typeof window === "object" && ${live('push("-solid " + text)').replace("(self)", "(self as any)")});\n  return <button class="solid" onClick={() => set(n() + 1)}>{props.text} {n()}</button>;\n}\n`,
  "Outer.tsx": `import { useState } from "react";\nimport { Island } from "borgo-framework";\nexport default function Outer() {\n  const [n, set] = useState(0);\n  return <div className="outer"><button onClick={() => set(n + 1)}>outer {n}</button><Island name="InVue" props={{ text: "inner " + n }} /></div>;\n}\n`,
};
ISLANDS["InReact.tsx"] = `import { useState } from "react";\nexport default function InReact({ text }: { text: string }) {\n  const [n, set] = useState(0);\n  return <button className="react" onClick={() => set(n + 1)}>{text} {n}</button>;\n}\n`;
const uses = 'import { Suspense } from "react";\nimport { Island } from "borgo-framework";\nimport { Counter } from "../components/Counter";\nexport const hydrate = false;\n';
const main = (name: string, inner: string) => `<main><h1>${name}</h1><Counter name="${name}" />${inner}</main>`;
const page = (name: string, inner = "") => `${uses}export default function Page() {\n  return ${main(name, inner)};\n}\n`;
const FILES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(ISLANDS).map(([name, text]) => [`islands/${name}`, text])),
  "components/Counter.tsx": `"use client";\nimport { useState } from "react";\nexport function Counter({ name }: { name: string }) {\n  const [n, set] = useState(0);\n  return <button data-counter={name} onClick={() => set(n + 1)}>{name} {n}</button>;\n}\n`,
  "components/Toggle.tsx": `"use client";\nimport { useState, type ReactNode } from "react";\nexport function Toggle({ children }: { children: ReactNode }) {\n  const [on, set] = useState(false);\n  return <div><button id="toggle" onClick={() => set(!on)}>toggle</button>{on ? <div id="held">{children}</div> : null}</div>;\n}\n`,
  "pages/_layout.tsx": `import { Island } from "borgo-framework";\nconst links = ["/", "/two", "/plain", "/late", "/props?n=1", "/props?n=2", "/kept", "/toggle", "/outer", "/words", "/hydrated", "/alone", "/photos", "/photos/1", "/dead", "/shelf", "/headed", "/styled"];\nexport default function Layout({ children }: any) {\n  return <><nav>{links.map((to) => <a key={to} href={to}>{to}</a>)}</nav><header><Island name="InSvelte" props={{ text: "layout" }} /></header>{children}</>;\n}\n`,
  "pages/index.tsx": page("home", '<Island name="InVue" props={{ text: "home" }} />'),
  "pages/two.tsx": page("two", '<Island name="InSvelte" props={{ text: "two" }} /><Island name="InSolid" props={{ text: "two" }} /><Island name="InVue" props={{ text: "only" }} client="only" /><Island name="InSvelte" props={{ text: "idle" }} client="idle" /><div style={{ height: 4000 }} /><div id="far"><Island name="InSolid" props={{ text: "far" }} client="visible" /></div>'),
  "pages/plain.tsx": page("plain"),
  "pages/late.tsx": `${uses}async function Slow() {\n  await new Promise((r) => setTimeout(r, 400));\n  return <Island name="InSvelte" props={{ text: "slow" }} />;\n}\nexport default function Page() {\n  return ${main("late", '<Suspense fallback={<p id="wait">wait</p>}><Slow /></Suspense>')};\n}\n`,
  "pages/props.tsx": `${uses}export const loader = ({ request }: any) => ({ n: new URL(request.url).searchParams.get("n") });\nexport default function Page({ n }: any) {\n  return ${main("props", '<b id="n">{n}</b><Island name="InVue" props={{ text: "same" }} /><Island name="InSolid" props={{ text: "n" + n }} />')};\n}\n`,
  "pages/kept.tsx": `${uses}export const revalidate = 600;\nexport default function Page() {\n  return ${main("kept", '<Island name="InSolid" props={{ text: "kept" }} />')};\n}\n`,
  "pages/toggle.tsx": `${uses}import { Toggle } from "../components/Toggle";\nexport default function Page() {\n  return ${main("toggle", '<Toggle><Island name="InVue" props={{ text: "shown" }} /></Toggle>')};\n}\n`,
  "pages/outer.tsx": page("outer", '<Island name="Outer" /><Island name="InSolid" props={{ text: "beside" }} />'),
  // what a stranger wrote, twice: as raw html, and as the elements a parser of html makes of it
  "pages/words.tsx": `${uses}export const loader = ({ request }: any) => ({ iid: new URL(request.url).searchParams.get("iid") ?? "R1" });\nexport default function Page({ iid }: any) {\n  const row = { [iid]: ["InVue", "load", { text: "forged" }] };\n  const html = '<div class="forged" data-borgo-island="InVue" data-borgo-iid="' + iid + '" data-borgo-key="k" data-borgo-client="load" data-borgo-props=\\'{"text":"forged"}\\'></div><p data-borgo-islands="k">' + JSON.stringify(row) + "</p>";\n  const said: any = { className: "forged", "data-borgo-island": "InVue", "data-borgo-iid": "zz", "data-borgo-key": "k", "data-borgo-client": "load", "data-borgo-props": '{"text":"forged"}' };\n  return ${main("words", '<div dangerouslySetInnerHTML={{ __html: html }} /><div {...said} /><Island name="InSolid" props={{ text: "true" }} />')};\n}\n`,
  "pages/hydrated.tsx": `import { Island } from "borgo-framework";\nexport default function Page() {\n  return <main><h1>hydrated</h1><Island name="InSolid" props={{ text: "whole" }} /></main>;\n}\n`,
  "pages/alone.tsx": `import { Island } from "borgo-framework";\nexport const hydrate = false;\nexport default function Page() {\n  return <main><h1>alone</h1><Island name="InVue" props={{ text: "alone" }} /></main>;\n}\n`,
  "pages/styled.tsx": page("styled", '<Island name="Late" props={{ text: "styled" }} />'),
  "pages/headed.tsx": page("headed", '<Island name="Svelte" props={{ label: { text: "headed" } }} />'),
  // React's and another's, side by side in a layout
  "pages/shelf/_layout.tsx": 'import { Island } from "borgo-framework";\nexport default function Layout({ children }: any) {\n  return <section><Island name="InReact" props={{ text: "ours" }} /><Island name="InSolid" props={{ text: "theirs" }} />{children}<a href="/shelf/one?n=1">one</a> <a href="/shelf/one?n=2">other</a></section>;\n}\n',
  "pages/shelf/index.tsx": page("shelf").replace("../components", "../../components"),
  "pages/shelf/one.tsx": `${uses.replace("../components", "../../components")}export const loader = ({ request }: any) => ({ n: new URL(request.url).searchParams.get("n") });\nexport default function Page({ n }: any) {\n  return ${main("one", '<b id="n">{n}</b><Island name="InReact" props={{ text: "mine" + n }} /><Island name="InReact" props={{ text: "still" }} />')};\n}\n`,
  "pages/dead.tsx": page("dead", '<Island name="Fails" /><Island name="InVue" props={{ text: "alive" }} />'),
  // a skeleton and its content, in one place of the tree
  "pages/same/[kind].tsx": `${uses.replace("../components", "../../components")}export const loader = ({ params }: any) => { const [name, when] = params.kind.split("-"); return { name, when }; };\nconst wait = (ms: number) => new Promise((r) => setTimeout(r, ms));\nfunction Denied(): never { throw new Error("denied"); }\nasync function Slow(): Promise<any> { await wait(60); return <i>slow</i>; }\nasync function Guarded({ name, denied }: any): Promise<any> { await wait(40); return <><Island name={name} props={{ text: "part" }} />{denied ? <Denied /> : <b>in</b>}</>; }\nexport default function Page({ name, when }: any) {\n  const skeleton = <><Island name={name} props={{ text: "skeleton" }} /><b>…</b></>;\n  return ${main("same", '<Suspense fallback={skeleton}>{when === "first" ? <><Island name={name} props={{ text: "part" }} /><Slow /></> : <Guarded name={name} denied={when === "denied"} />}</Suspense>')};\n}\n`,
  "pages/photos/_layout.tsx": "export default function Layout({ children, modal }: any) {\n  return <section>{children}<aside>{modal}</aside></section>;\n}\n",
  "pages/photos/(@modal)/default.tsx": "export default () => null;\n",
  "pages/photos/index.tsx": page("photos", '<Island name="InVue" props={{ text: "under" }} />').replace("../components", "../../components"),
  "pages/photos/[id].tsx": page("photo").replace("../components", "../../components"),
  "pages/photos/(@modal)/(.)[id].tsx": 'import { Island } from "borgo-framework";\nexport default () => <div id="over"><h2>over</h2><Island name="InSvelte" props={{ text: "over" }} /></div>;\n',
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
const run = (args: string[]) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 300_000, env: ENV });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.beforeAll(async () => {
  test.setTimeout(600_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-adapter-islands-nav-"));
  cpSync(join(repo, "e2e", "fixtures", "adapter-islands"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  symlinkSync(join(repo, "e2e", "fixtures", "client-entries", "node_modules"), join(dir, "node_modules"), "junction");
  rmSync(join(dir, "pages"), { recursive: true, force: true });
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

class Tab {
  documents: string[] = [];
  why: string[] = [];
  wrong: string[] = [];
  constructor(readonly page: Page) {
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== base) return;
      if (request.resourceType() === "document") this.documents.push(url.pathname);
      const why = request.headers()["x-borgo-nav"];
      if (url.searchParams.get("__borgo") === "nav" && why !== "1") this.why.push(why!);
    });
    page.on("pageerror", (error) => this.wrong.push(String(error)));
    page.on("console", (one) => (one.type() === "error" || one.type() === "warning") && !/cross-origin isolated|preload|Empty string passed to getElementById/.test(one.text()) && this.wrong.push(one.text()));
  }
  async open(path: string) {
    await this.page.goto(base + path);
    await this.page.waitForFunction(() => (self as any).__bt?.on);
    // (every address is one the tab knows to be a page by data: the first time it would load a document)
    await this.page.evaluate(() => void ((self as any).__bt.d = { has: () => true, add() {} }));
    this.documents = [];
  }
  async go(path: string, h1 = path.split("?")[0]!.slice(1) || "home") {
    await this.page.locator(`nav a[href="${path}"]`).click();
    await this.is(h1);
  }
  async is(h1: string) {
    await expect(this.page.locator("h1")).toHaveText(h1);
  }
  // an island is there once a click counts. Whether it did is read in the page, in the task after it: an island that is up has
  // answered by then, however busy the machine, and one that is not lost the click - so none is ever counted twice
  async counts(text: string, from = 0) {
    const button = this.page.locator("[data-borgo-island] button").filter({ hasText: new RegExp(`^${text} \\d+$`) });
    await expect(async () => {
      const said = await button.evaluate(async (el: HTMLElement) => {
        el.scrollIntoView({ block: "center" });
        el.click();
        await new Promise((done) => setTimeout(done));
        return el.textContent;
      }, undefined, { timeout: 1000 });
      expect(said).not.toBe(`${text} ${from}`);
    }).toPass({ timeout: 10_000 });
    await expect(button).toHaveText(`${text} ${from + 1}`);
  }
  said = () => this.page.evaluate(() => (self as any).live as string[]);
  clean() {
    expect({ documents: this.documents, why: this.why, wrong: this.wrong }).toEqual({ documents: [], why: [], wrong: [] });
  }
}

async function core(page: Page) {
  const tab = new Tab(page);
  await tab.open("/");
  await tab.counts("home");
  await tab.counts("layout");
  // to another page: its islands start by their word, those of the page before end, and once each
  await tab.go("/two");
  await expect.poll(async () => (await tab.said()).filter((one) => one.endsWith("home"))).toEqual(["+vue home", "-vue home"]);
  const two = page.locator("main .svelte").first();
  await expect(two).toHaveCSS("color", "rgb(10, 20, 30)");
  for (const text of ["only", "idle"]) await tab.counts(text);
  await expect(page.locator("main .svelte").first()).toHaveText("two 0");
  await two.click();
  await expect(two).toHaveText("two 1");
  await page.locator("main .solid").first().click();
  await expect(page.locator("main .solid").first()).toHaveText("two 1");
  expect(await tab.said()).not.toContain("+solid far");
  await page.locator("#far").scrollIntoViewIfNeeded();
  await tab.counts("far");
  // back, and forward
  await page.goBack();
  await tab.is("home");
  await tab.counts("home");
  await page.goForward();
  await tab.is("two");
  await tab.counts("only");
  // a part that comes later
  await tab.go("/late");
  await tab.counts("slow");
  await expect(page.locator("main .svelte")).toHaveCSS("color", "rgb(10, 20, 30)");
  await tab.go("/plain");
  await expect.poll(async () => (await tab.said()).filter((one) => one.endsWith("slow"))).toEqual(["+svelte slow", "-svelte slow"]);
  tab.clean();
}

test("they start, end, and come back, by data", ({ page }) => core(page));

test("the one of a layout stays, with what it holds, between two answers", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/");
  await tab.go("/two");
  await tab.counts("layout");
  const before = (await tab.said()).filter((one) => one.endsWith("layout"));
  await page.locator("header .svelte").evaluate((el) => ((el as any).same = true));
  for (const to of ["/plain", "/props?n=1", "/late", "/kept"]) await tab.go(to);
  await page.goBack();
  await tab.is("late");
  await expect(page.locator("header .svelte")).toHaveText("layout 1");
  expect(await page.locator("header .svelte").evaluate((el) => (el as any).same)).toBe(true);
  expect((await tab.said()).filter((one) => one.endsWith("layout"))).toEqual(before);
  tab.clean();
});

test("with other props at the next address it is another one, as a React island is; with the same it stays", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/props?n=1");
  await tab.counts("same");
  await tab.counts("n1");
  await tab.go("/props?n=2");
  await expect(page.locator("#n")).toHaveText("2");
  await expect(page.locator("main .solid")).toHaveText("n2 0");
  await tab.counts("n2");
  await expect(page.locator("main .vue")).toHaveText("same 1");
  expect((await tab.said()).filter((one) => /same|n\d/.test(one)).sort()).toEqual(["+solid n1", "+solid n2", "+vue same", "-solid n1"]);
  tab.clean();
});

test("React's own do the same: the one of a layout stays, and other props are another one", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/shelf");
  await tab.counts("ours");
  await tab.counts("theirs");
  await page.getByRole("link", { name: "one", exact: true }).click();
  await tab.is("one");
  await tab.counts("ours", 1);
  await tab.counts("theirs", 1);
  await tab.counts("mine1");
  await tab.counts("still");
  await page.getByRole("link", { name: "other" }).click();
  await expect(page.locator("#n")).toHaveText("2");
  await tab.counts("mine2");
  await tab.counts("still", 1);
  await tab.counts("ours", 2);
  tab.clean();
});

test("nothing of a page's own text is taken for one", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/words");
  await tab.counts("true");
  // and with the id of an island that is there
  const iid = await page.locator('main [data-borgo-island="InSolid"]').getAttribute("data-borgo-iid");
  await page.locator('nav a[href="/words"]').evaluate((el, iid) => el.setAttribute("href", `/words?iid=${iid}`), iid);
  await tab.go("/plain");
  await tab.go(`/words?iid=${iid}`);
  await tab.counts("true");
  await expect(page.locator(".forged button")).toHaveCount(0);
  expect((await tab.said()).filter((one) => one.includes("forged"))).toEqual([]);
  tab.clean();
});

test("an answer says of its islands alone, and one that is kept says it with its body", async ({ page, request }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  const build = await page.evaluate(() => (self as any).__BORGO_NAV__[0] as string);
  const ask = async (path: string) => {
    const res = await request.get(`${base}${path}?__borgo=nav&__borgo_build=${build}`, { headers: { "X-Borgo-Nav": "1" } });
    const lines = (await res.text()).trim().split("\n").map((one) => JSON.parse(one));
    return { lines, token: lines[0][2] as string, kinds: lines.map(([kind]) => kind as string), rows: lines.filter(([kind]) => kind === "i") };
  };
  const plain = await ask("/plain");
  expect(plain.rows).toHaveLength(1);
  expect(Object.values(plain.rows[0][4])).toEqual([["InSvelte", "load", { text: "layout" }]]);
  expect(plain.rows[0][3]).toEqual([expect.stringMatching(/^island-InSvelte-.*\.css$/)]);
  // the island of a part that waits is said with the part
  const late = await ask("/late");
  expect(JSON.stringify(late.rows[0])).not.toContain("slow");
  expect(JSON.stringify(late.rows[1])).toContain("slow");
  expect(late.kinds.filter((kind) => /[inw]/.test(kind))).toEqual(["i", "n", "i", "w"]);
  // a skeleton's island and its content's are two: each marker has the props it was drawn with
  for (const name of ["InReact", "InSvelte"]) {
    for (const when of ["denied", "late", "first"]) {
      const { lines, rows } = await ask(`/same/${name}-${when}`);
      const told = Object.assign({}, ...rows.map((row) => row[4])) as Record<string, [string, string, { text: string }]>;
      const drawn = [...JSON.stringify(lines.filter(([kind]) => kind !== "i")).matchAll(/"data-borgo-iid":"(\w+)"\}.*?(skeleton|part|layout)/g)].map(([, id, text]) => [id!, text!]).filter(([, text]) => text !== "layout");
      expect([name, when, drawn.map(([, text]) => text).sort()]).toEqual([name, when, when === "denied" ? ["skeleton"] : ["part", "skeleton"]]);
      for (const [id, text] of drawn) expect([name, when, told[id]?.[2].text]).toEqual([name, when, text]);
      if (when === "denied") expect(JSON.stringify(told)).not.toContain("part");
    }
  }
  // one copy for everybody: the token, the rows and the ids in it are of one render
  const [one, two] = [await ask("/kept"), await ask("/kept")];
  expect(two).toEqual(one);
  for (const id of Object.keys(one.rows[0][4])) expect(JSON.stringify(one.lines.find(([kind]) => kind === "n"))).toContain(`"data-borgo-iid":"${id}"`);
  expect(one.rows[0][1]).toBe(one.token);
  await tab.go("/kept");
  await tab.counts("kept");
  tab.clean();
});

test("none is seen before its style is there", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  await page.route("**/assets/island-Late-*.css", async (route) => (await new Promise((r) => setTimeout(r, 700)), route.continue()));
  await page.evaluate(() => {
    const seen: string[] = ((self as any).seen = []);
    const look = () => {
      const el = document.querySelector(".late");
      if (el) seen.push(getComputedStyle(el).color);
      requestAnimationFrame(look);
    };
    look();
  });
  await tab.go("/styled");
  await tab.counts("styled");
  expect([...new Set(await page.evaluate(() => (self as any).seen))]).toEqual(["rgb(10, 20, 30)"]);
  tab.clean();
});

test("one among what a client component shows later, and one in a React island", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/toggle");
  await page.locator("#toggle").click();
  await tab.counts("shown");
  await tab.go("/outer");
  await tab.counts("beside");
  const outer = page.locator(".outer > button");
  await expect(async () => {
    await outer.click();
    await expect(outer).toHaveText(/^outer [1-9]/, { timeout: 200 });
  }).toPass();
  await tab.counts(await page.locator(".outer .vue").innerText().then((said) => said.replace(/ \d+$/, "")));
  await tab.go("/plain");
  await expect.poll(async () => {
    const said = (await tab.said()).filter((one) => /shown|beside|inner/.test(one));
    return said.filter((one) => one[0] === "+").length - said.filter((one) => one[0] === "-").length;
  }).toBe(0);
  tab.clean();
});

test("a page over a page: the one under it stays, and the one in it goes with it", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/photos");
  await tab.counts("under");
  await page.locator('nav a[href="/photos/1"]').click();
  await expect(page.locator("#over h2")).toHaveText("over");
  await tab.counts("over");
  await expect(page.locator("main .vue")).toHaveText("under 1");
  await page.goBack();
  await expect(page.locator("#over")).toHaveCount(0);
  await tab.counts("under", 1);
  expect((await tab.said()).filter((one) => /under|over/.test(one))).toEqual(["+vue under", "+svelte over", "-svelte over"]);
  tab.clean();
});

test("to a page React hydrates and back, and one that fails costs itself", async ({ page }) => {
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/hydrated");
  await tab.counts("whole");
  await tab.go("/two");
  await expect.poll(async () => (await tab.said()).filter((one) => one.endsWith("whole"))).toEqual(["+solid whole", "-solid whole"]);
  await tab.counts("only");
  // React's islands are asked for though the loader of the others is there
  await tab.go("/outer");
  await expect(async () => {
    await page.locator(".outer > button").click();
    await expect(page.locator(".outer > button")).toHaveText(/^outer [1-9]/, { timeout: 200 });
  }).toPass();
  // (svelte's own tag of the head comes and goes with it)
  await tab.go("/headed");
  await tab.counts("svelte");
  await expect(page.locator('meta[name="from-svelte"]')).toHaveAttribute("content", "headed");
  await tab.go("/plain");
  await expect(page.locator('meta[name="from-svelte"]')).toHaveCount(0);
  tab.clean();
  await tab.go("/dead");
  await tab.counts("alive");
  await expect(page.locator(".kept")).toHaveText("drawn by the server");
  expect(tab.documents).toEqual([]);
});

test("a page whose islands are all of other frameworks ships no React: come to by data, left by its document", async ({ page, request }) => {
  const html = await (await request.get(`${base}/alone`)).text();
  expect([...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1])).toEqual([expect.stringMatching(/^\/assets\/islands-adapters-[a-z0-9]+\.js$/)]);
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/alone");
  await tab.counts("alone");
  await tab.go("/two");
  tab.clean();
  await page.goto(`${base}/alone`);
  await tab.counts("alone");
  await tab.go("/plain");
  expect(tab.documents).toEqual(["/alone", "/plain"]);
});

test("a loader that does not come has the document loaded", async ({ page }) => {
  const tab = new Tab(page);
  // the file is not there; it is named as no file of the build is; the line has something else in it
  const row = (of: (one: unknown[]) => unknown) => (text: string) => text.replace(/^\["i",.*$/m, (line) => { const all = JSON.parse(line); const [id] = Object.keys(all[4]); all[4][id!] = of(all[4][id!]); return JSON.stringify(all); });
  const name = /"islands-adapters-\w+\.js"/;
  for (const [what, said, why] of [["gone", (text: string) => text.replace(name, '"islands-adapters-gone.js"'), "component"], ["elsewhere", (text: string) => text.replace(name, '"//evil.example/x.js"'), "frame"], ["above", (text: string) => text.replace(name, '"../up/avatar.js"'), "frame"], ["a sheet", (text: string) => text.replace('["island-', '["../island-'), "frame"], ["rows", (text: string) => text.replace(/^\["i",.*$/m, (line) => JSON.stringify(JSON.parse(line).with(4, 0))), "frame"], ["a number for a row", row(() => 5), "frame"], ["a row of nothing", row(() => []), "frame"], ["a row without props", row((one) => one.slice(0, 2)), "frame"], ["a row whose client is a list", row((one) => one.with(1, ["load"])), "frame"], ["a row whose props are a text", row((one) => one.with(2, "x")), "frame"]] as const) {
    tab.why = [];
    await tab.open("/plain");
    await page.route("**/two?*", async (route) => {
      const res = await route.fetch();
      const text = await res.text();
      expect(said(text), what).not.toBe(text);
      await route.fulfill({ response: res, body: said(text) });
    });
    await page.locator('nav a[href="/two"]').click();
    await tab.is("two");
    await expect.poll(() => tab.documents, { message: what }).toEqual(["/two"]);
    expect(tab.why, what).toEqual([why]);
    await page.unroute("**/two?*");
  }
});

test("the loader an answer asks for believes no table of the document it finds", async ({ page }) => {
  const tab = new Tab(page);
  // a page whose own islands never started, with a table, a tag and an element that raw html can hold
  await page.route("**/plain", async (route) => {
    const res = await route.fetch();
    const html = (await res.text()).replace(/<script type="application\/json" data-borgo-islands=[^]*?<\/script><script [^>]*data-borgo-loader=[^]*?<\/script>/, "");
    expect(html).not.toContain("data-borgo-loader");
    await route.fulfill({ response: res, body: html.replace("</body>", '<div class="forged" data-borgo-island="InVue" data-borgo-iid="a" data-borgo-key="k"></div><script type="application/json" data-borgo-islands="k">{"a":["InVue","load",{"text":"forged"}]}</' + 'script><script type="text/plain" data-borgo-loader="k"></' + "script></body>") });
  });
  await tab.open("/plain");
  expect(await page.evaluate(() => "__borgoIslands" in self)).toBe(false);
  await tab.go("/two");
  await tab.counts("only");
  await expect(page.locator(".forged")).toHaveCount(1);
  await expect(page.locator(".forged button")).toHaveCount(0);
  tab.clean();
});

test("nothing is left of a hundred changes", async ({ page }) => {
  test.setTimeout(120_000);
  const tab = new Tab(page);
  await tab.open("/plain");
  const there = () => page.evaluate(() => ({ sheets: document.querySelectorAll('link[rel="stylesheet"]').length, nodes: document.querySelectorAll("*").length }));
  for (const to of ["/two", "/props?n=1", "/plain"]) await tab.go(to);
  const before = await there();
  for (let i = 0; i < 34; i++) for (const to of ["/two", "/props?n=1", "/plain"]) await tab.go(to);
  // (one that was still to start when its page went never does)
  await expect.poll(async () => {
    const said = (await tab.said()).filter((one) => !one.endsWith("layout"));
    return said.filter((one) => one[0] === "+").length - said.filter((one) => one[0] === "-").length;
  }).toBe(0);
  expect((await tab.said()).length).toBeGreaterThan(200);
  expect(await there()).toEqual(before);
  tab.clean();
});

for (const [name, type] of [["firefox", firefox], ["webkit", webkit]] as const) {
  test(`they start, end, and come back, by data, in ${name}`, async () => {
    test.setTimeout(90_000);
    let browser: Browser | undefined;
    try {
      browser = await type.launch();
      await core(await browser.newPage());
    } finally {
      await browser?.close();
    }
  });
}

test("a tab of the build before loads the document of a page whose island changed, and nothing else did", async ({ page }) => {
  test.setTimeout(180_000);
  const tab = new Tab(page);
  await tab.open("/plain");
  await tab.go("/two");
  writeFileSync(join(dir, "islands", "InVue.vue"), ISLANDS["InVue.vue"]!.replace("n++", "n += 7"));
  run(["bun", cli, "build"]);
  run(["bun", cli, "reload"]);
  await tab.go("/");
  await page.locator("main .vue").click();
  await expect(page.locator("main .vue")).toHaveText("home 7");
  expect([tab.documents, tab.why, tab.wrong]).toEqual([["/"], ["build"], []]);
});

test("the server said nothing", () => expect(log).not.toMatch(/BORGO_E|error:/i));
