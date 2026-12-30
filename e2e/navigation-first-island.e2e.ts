// The first island a tab ever has, React's or another framework's, where it comes after its page: in a late part, and in
// a live part of a page that is kept. The document the tab was opened with asked for no islands' entry, so what brings the
// island brings that too. An app of its own, with no island in its layout.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const ENV = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", NO_COLOR: "1" };
let dir = "";
let base = "";
let log = "";
let server: ChildProcess | undefined;

const KINDS = { react: "InReact", svelte: "InSvelte" } as const;
const pages = ["late", "live", "slow"].flatMap((how) => Object.keys(KINDS).map((kind) => `${how}-${kind}`));
const uses = 'import { Suspense } from "react";\nimport { Island } from "borgo-framework";\nimport { Mine } from "../lib/parts";\nexport const hydrate = false;\n';
const FILES: Record<string, string> = {
  "islands/InReact.tsx": 'import { useState } from "react";\nexport default function InReact({ text }: { text: string }) {\n  const [n, set] = useState(0);\n  return <button className="react" onClick={() => set(n + 1)}>{text} {n}</button>;\n}\n',
  "islands/InSvelte.svelte": '<script>\n  let { text } = $props();\n  let n = $state(0);\n</script>\n<button class="svelte" onclick={() => n++}>{text} {n}</button>\n<style>.svelte { color: rgb(10, 20, 30); }</style>\n',
  "client.config.ts": 'import { defineClient } from "borgo-framework";\nimport { svelte } from "borgo-framework/adapters/svelte";\nexport const client = defineClient({ adapters: [svelte()] });\n',
  "lib/parts.tsx": 'import { Island } from "borgo-framework";\nimport { live } from "borgo-framework/keep";\nexport const Mine = live("mine", { fallback: <em>wait</em> }, async ({ name, ms }: { name: string; ms: number }) => {\n  await new Promise((r) => setTimeout(r, ms));\n  return <Island name={name} props={{ text: "mine" }} />;\n});\n',
  "pages/_layout.tsx": `const links = ${JSON.stringify(["/", ...pages.map((one) => `/${one}`)])};\nexport default function Layout({ children }: any) {\n  return <><nav>{links.map((to) => <a key={to} href={to}>{to}</a>)}</nav>{children}</>;\n}\n`,
  // (a page that has something of the browser's, or nothing of borgo's is there to go on by data)
  "components/Counter.tsx": '"use client";\nimport { useState } from "react";\nexport function Counter() {\n  const [n, set] = useState(0);\n  return <button onClick={() => set(n + 1)}>{n}</button>;\n}\n',
  "pages/index.tsx": `${uses}import { Counter } from "../components/Counter";\nexport default () => <main><h1>home</h1><Counter /></main>;\n`,
  ...Object.fromEntries(Object.entries(KINDS).flatMap(([kind, name]) => [
    [`pages/late-${kind}.tsx`, `${uses}async function Slow() {\n  await new Promise((r) => setTimeout(r, 400));\n  return <Island name="${name}" props={{ text: "mine" }} />;\n}\nexport default () => <main><h1>late-${kind}</h1><Suspense fallback={<em>wait</em>}><Slow /></Suspense></main>;\n`],
    // there with its page, and after it
    ...([["live", 0], ["slow", 700]] as const).map(([how, ms]) => [`pages/${how}-${kind}.tsx`, `${uses}export const revalidate = 600;\nexport default () => <main><h1>${how}-${kind}</h1><Mine name="${name}" ms={${ms}} /></main>;\n`]),
  ])),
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
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-adapter-islands-first-"));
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

async function counts(page: Page, kind: string) {
  const button = page.locator(`main [data-borgo-island] .${kind}`);
  await expect(button).toHaveText("mine 0");
  await expect(async () => {
    await button.click({ timeout: 1000 });
    await expect(button).not.toHaveText("mine 0", { timeout: 200 });
  }).toPass({ timeout: 10_000 });
  await expect(button).toHaveText("mine 1");
  if (kind === "svelte") await expect(button).toHaveCSS("color", "rgb(10, 20, 30)");
}

for (const first of pages) {
  test(`/${first}: it works, and so does the first of the other kind after it`, async ({ page, request }) => {
    const [how, kind] = first.split("-") as [string, string];
    const other = `${how}-${kind === "react" ? "svelte" : "react"}`;
    const documents: string[] = [];
    const wrong: string[] = [];
    const answers: string[] = [];
    page.on("request", (one) => one.resourceType() === "document" && documents.push(new URL(one.url()).pathname));
    page.on("pageerror", (error) => wrong.push(String(error)));
    page.on("console", (one) => /error|warning/.test(one.type()) && !/cross-origin isolated|preload|Empty string passed to getElementById/.test(one.text()) && wrong.push(one.text()));
    page.on("response", (one) => new URL(one.url()).searchParams.get("__borgo") === "nav" && answers.push(one.headers()["x-borgo-cache"] ?? ""));
    await page.goto(`${base}/`);
    await page.waitForFunction(() => (self as any).__bt?.on);
    await page.evaluate(() => void ((self as any).__bt.d = { has: () => true, add() {} }));
    if (how !== "late") {
      const build = await page.evaluate(() => (self as any).__BORGO_NAV__?.[0] ?? (self as any).__bt.build);
      for (const one of [first, other]) await expect.poll(async () => (await request.get(`${base}/${one}?__borgo=nav&__borgo_build=${build}`, { headers: { "X-Borgo-Nav": "1" } })).headers()["x-borgo-cache"], { timeout: 20_000 }).toBe("hit");
    }
    expect(await page.locator("script[src*=islands-]").count()).toBe(0);
    for (const to of [first, other]) {
      await page.locator(`nav a[href="/${to}"]`).click();
      await expect(page.locator("h1")).toHaveText(to);
      if (how !== "live") await expect(page.locator("main em")).toHaveText("wait");
      await counts(page, to.split("-")[1]!);
    }
    expect({ documents, wrong, kept: how === "late" || answers.every((one) => one === "hit") }).toEqual({ documents: ["/"], wrong: [], kept: true });
  });
}

test("the server said nothing", () => expect(log).not.toMatch(/BORGO_E|error:/i));
