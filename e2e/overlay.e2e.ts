import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

// borgo dev's error overlay in a browser, on e2e/fixtures/overlay: a render
// that throws shows the line that threw, "copy for an agent" puts the text on
// the clipboard, mending the file takes the overlay away, an error thrown in
// the browser is shown over its page - and all of it once more under a policy
// of the app's own that takes scripts and styles by their nonce alone.

const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

type Session = { said: () => string; dir: string; base: string; server: ChildProcess; broken: string; original: string };

async function start(env: Record<string, string>): Promise<Session> {
  // under examples/tasks, as the other fixtures are run: its node_modules is the nearest
  const dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-overlay-"));
  cpSync(join(repo, "e2e", "fixtures", "overlay"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  const tidy = spawnSync("go", ["mod", "tidy"], { cwd: dir, encoding: "utf8", timeout: 120_000 });
  if (tidy.status !== 0) throw new Error(`go mod tidy failed:\n${tidy.stdout}\n${tidy.stderr}`);
  const [port, apiPort, renderPort] = [await freePort(), await freePort(), await freePort()];
  const base = `http://127.0.0.1:${port}`;
  const server = spawn("bun", [cli, "dev"], {
    cwd: dir,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort), ...env },
  });
  let heard = "";
  for (const stream of [server.stdout!, server.stderr!]) stream.setEncoding("utf8").on("data", (some: string) => (heard += some));
  const said = () => heard.replace(/\x1b\[[0-9;]*m/g, "");
  const deadline = Date.now() + 180_000;
  for (;;) {
    try {
      if ((await fetch(base + "/", { signal: AbortSignal.timeout(2_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) {
      stop({ said, dir, base, server, broken: "", original: "" });
      throw new Error("borgo dev never answered on the overlay fixture");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const broken = join(dir, "pages", "broken.tsx");
  return { said, dir, base, server, broken, original: readFileSync(broken, "utf8") };
}

// the process first, its files after: a watcher still alive would rebuild what is being removed
function stop(session: Session | undefined) {
  if (!session) return;
  if (session.server.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(session.server.pid), "/T", "/F"]);
    else session.server.kill("SIGINT");
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      rmSync(session.dir, { recursive: true, force: true });
      return;
    } catch {
      spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"]);
    }
  }
}

// what the policy refused, and what the page itself threw at the console
const watch = async (page: Page) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __refused: string[] };
    w.__refused = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__refused.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
};
const refused = (page: Page) => page.evaluate(() => (window as unknown as { __refused: string[] }).__refused);

test.describe.configure({ mode: "serial" });
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

// the panel as its stylesheet paints it: the colour of the mark is the stylesheet's alone
const MARK = "rgb(217, 130, 95)";

async function renderError(page: Page, base: string) {
  await watch(page);
  const res = await page.goto(base + "/broken");
  expect(res!.status()).toBe(500);
  const panel = page.locator(".borgo-ov");
  await expect(panel.locator("h1")).toContainText("the render broke");
  await expect(panel.locator(".cause")).toContainText("the cause below it");
  await expect(panel.locator(".meta")).toContainText("GET /broken");
  // the frame: the app's own file, and the line that threw marked among its neighbours
  await expect(panel.locator(".where").first()).toContainText("pages/broken.tsx:6:");
  const hit = panel.locator("tr.hit");
  await expect(hit).toHaveCount(1);
  await expect(hit.locator(".n")).toHaveText("6");
  await expect(hit).toContainText('throw new Error("the render broke", { cause });');
  await expect(panel.locator("tr")).toHaveCount(10);
  await expect(panel.locator(".mark")).toHaveCSS("color", MARK);
  return panel;
}

async function copied(page: Page) {
  await page.locator("[data-borgo-copy]").click();
  await expect(page.locator("[data-borgo-copy]")).toHaveText("copied");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain("the render broke");
  expect(text).toContain("pages/broken.tsx:6");
  expect(text).toContain("GET /broken");
  expect(text).toMatch(/borgo \d+\.\d+\.\d+/);
  expect(text).toContain("docs/");
}

async function clientError(page: Page, base: string) {
  await watch(page);
  await page.goto(base + "/click");
  await expect(page.getByTestId("break")).toHaveAttribute("data-hydrated", "yes");
  await page.getByTestId("break").click();
  const panel = page.locator("#borgo-overlay .borgo-ov");
  await expect(panel.locator("h1")).toContainText("the click broke");
  await expect(panel.locator(".where").first()).toContainText("pages/click.tsx:13:");
  await expect(panel.locator("tr.hit")).toContainText('throw new Error("the click broke");');
  await expect(panel.locator(".mark")).toHaveCSS("color", MARK);
  return panel;
}

test.describe("under borgo dev's own policy", () => {
  let session: Session | undefined;
  test.beforeAll(async () => {
    test.setTimeout(360_000);
    session = await start({});
  });
  test.afterAll(() => stop(session));

  test("a render that throws shows its frame, is copied whole, and goes when the file is mended", async ({ page }) => {
    test.setTimeout(180_000);
    await renderError(page, session!.base);
    await copied(page);
    expect(await refused(page)).toEqual([]);

    // the record an agent reads is the one the page shows
    // with the secret borgo dev wrote in .borgo/dev.json, as a tool reads it
    const file = JSON.parse(readFileSync(join(session!.dir, ".borgo", "dev.json"), "utf8")) as { secret: string; errors: string };
    expect(file.secret).toMatch(/^[0-9a-f]{64}$/);
    if (process.platform !== "win32") expect(statSync(join(session!.dir, ".borgo", "dev.json")).mode & 0o777).toBe(0o600);
    const errors = session!.base + "/__borgo/dev/errors.json";
    const said = (await (await fetch(errors, { headers: { "X-Borgo-Dev": file.secret } })).json()) as {
      errors: Array<{ message: string; reportedBy: string; source?: { file: string; line: number } }>;
    };
    expect(said.errors[0]!.message).toBe("the render broke");
    expect(said.errors[0]!.reportedBy).toBe("server");
    expect(said.errors[0]!.source).toMatchObject({ file: "pages/broken.tsx", line: 6 });

    // the attacks, on the running server. No secret; the old header; through a proxy
    const token = await page.evaluate(() => JSON.parse(document.getElementById("borgo-error")!.textContent!).token as string);
    // the session's token, made from the secret and not the secret
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token).not.toBe(file.secret);
    for (const headers of [{}, { "X-Borgo-Dev": "1" }, { "X-Borgo-Dev": file.secret, "X-Forwarded-For": "203.0.113.9" }, { "X-Borgo-Dev": file.secret, "X-Real-IP": "203.0.113.9" }] as Record<string, string>[]) {
      const refused = await fetch(errors, { headers });
      expect(refused.status, JSON.stringify(headers)).toBe(403);
      expect(await refused.text()).not.toContain("the render broke");
    }
    // a report that names files of the app to have them read back
    const report = (headers: Record<string, string>, stack: string) =>
      fetch(session!.base + "/__borgo/dev/error", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ message: "x", stack }) });
    const guessed = await report({ "X-Borgo-Dev": "1" }, "at a (main.go:1:1)");
    expect(guessed.status).toBe(403);
    expect(await guessed.text()).not.toContain(token);
    for (const named of ["main.go", "go.mod", "package.json", ".borgo/dev.json", "pages/broken.tsx", join(session!.dir, "pages", "broken.tsx")]) {
      const answered = await report({ "X-Borgo-Dev": token }, `Error: x\n    at a (${named}:1:1)`);
      expect(answered.status).toBe(200);
      const text = await answered.text();
      expect(text).not.toContain(token);
      expect(text).not.toContain(file.secret);
      expect(text).not.toContain("package main");
      expect(text).not.toContain("the render broke");
      expect((JSON.parse(text) as { error: { source?: unknown; reportedBy: string } }).error).toMatchObject({ reportedBy: "browser" });
      expect((JSON.parse(text) as { error: { source?: unknown } }).error.source).toBeUndefined();
    }
    // the page of the error, asked through a proxy: what failed, and nothing of the source or the token
    const proxied = await fetch(session!.base + "/broken", { headers: { "X-Forwarded-For": "203.0.113.9" } });
    expect(proxied.status).toBe(500);
    const bare = await proxied.text();
    expect(bare).toContain("the render broke");
    for (const kept of [token, "borgo-error", "throw new Error", "pages/broken.tsx", "the cause below it"]) expect(bare).not.toContain(kept);
    // and a page that works carries the token for the developer alone
    const mine = await (await fetch(session!.base + "/click")).text();
    expect(mine).toContain(`window.__BORGO_DEV__="${token}"`);
    const theirs = await (await fetch(session!.base + "/click", { headers: { "X-Forwarded-Host": "app.example" } })).text();
    expect(theirs).not.toContain(token);
    expect(theirs).toContain("window.__BORGO_DEV__=1");

    // mended: the page comes by itself, with nobody reloading it
    writeFileSync(session!.broken, session!.original.replace("const state: { mended?: boolean } = {};", "const state: { mended?: boolean } = { mended: true };"));
    await expect(page.locator("h1")).toHaveText("mended", { timeout: 90_000 });
    await expect(page.locator(".borgo-ov")).toHaveCount(0);
  });

  test("an error thrown in the browser is shown over its page, and dismissed", async ({ page }) => {
    test.setTimeout(120_000);
    const panel = await clientError(page, session!.base);
    expect(await refused(page)).toEqual([]);
    await panel.locator("[data-borgo-dismiss]").click();
    await expect(page.locator("#borgo-overlay")).toHaveCount(0);
    await expect(page.locator("h1")).toHaveText("click");
    expect(session!.said()).toContain("in the browser: Error: the click broke (pages/click.tsx:13) GET /click");
  });

  test("a page that works on the server and breaks in the browser says so over the page and in the terminal", async ({ page }) => {
    await page.goto(`${session!.base}/browser-only`);
    const panel = page.locator("#borgo-overlay .borgo-ov");
    await expect(panel.locator("h1")).toContainText("only the browser broke");
    await expect(panel.locator(".where").first()).toContainText("pages/browser-only.tsx:3:");
    await expect.poll(() => session!.said()).toContain("in the browser: Error: only the browser broke (pages/browser-only.tsx:3) GET /browser-only");
    await panel.locator("[data-borgo-dismiss]").click();
    await expect(page.getByRole("alert")).toContainText("This page stopped working");
  });

  test("a hook and a handler no browser is sent are named in the terminal, and once in a tab over the page", async ({ page }) => {
    const { base, said } = session!;
    expect(said()).toMatch(/pages\/still\.tsx:6:21 Still calls useState\(\), and it never runs: this page says hydrate = false.*\[BORGO_E4180\]/);
    expect(said()).toContain("pages/still.tsx:10:15 Still has onClick on <button>");
    const answered = () => page.waitForResponse((res) => res.url().includes("/__borgo/dev/unsent.json"));
    let answer = answered();
    await page.goto(`${base}/still`);
    expect((await answer).status()).toBe(200);
    const panel = page.locator("#borgo-overlay");
    await expect(panel.locator("h1")).toContainText("islands/");
    await expect(panel.locator(".where").first()).toContainText("pages/still.tsx:6:21");
    await panel.locator("[data-borgo-dismiss]").click();
    await expect(panel).toHaveCount(0);
    answer = answered();
    await page.reload();
    await answer;
    // another page says its own, and neither says it again
    await page.goto(`${base}/still-too`);
    await expect(panel.locator("h1")).toContainText("StillToo calls useEffect()");
    for (const path of ["/still", "/still-too"]) {
      answer = answered();
      await page.goto(base + path);
      expect((await answer).status()).toBe(200);
      await page.waitForTimeout(200);
      await expect(panel).toHaveCount(0);
    }
    // a page beside it is asked nothing of
    answer = answered();
    await page.goto(`${base}/click`);
    expect((await answer).status()).toBe(204);
    await expect(panel).toHaveCount(0);
    // and it is the developer's alone
    for (const headers of [{}, { "X-Borgo-Dev": "1" }] as Record<string, string>[]) expect((await fetch(`${base}/__borgo/dev/unsent.json?page=/still`, { headers })).status).toBe(403);
  });
});

test.describe("under a policy of the app's own that takes a nonce", () => {
  let session: Session | undefined;
  const policy = "default-src 'self'; script-src {nonce} 'strict-dynamic'; style-src {nonce}; connect-src 'self'; base-uri 'none'; object-src 'none'";
  test.beforeAll(async () => {
    test.setTimeout(360_000);
    session = await start({ BORGO_CSP: policy });
  });
  test.afterAll(() => stop(session));

  test("the error page carries the nonce its answer names: styled, wired, nothing refused", async ({ page }) => {
    test.setTimeout(180_000);
    const answer = await fetch(session!.base + "/broken");
    const header = answer.headers.get("content-security-policy") ?? "";
    const nonce = /script-src\s+'nonce-([0-9a-f]{32})' 'strict-dynamic'/.exec(header)?.[1];
    expect(nonce, header).toBeTruthy();
    expect(header).not.toContain("unsafe-inline");
    const html = await answer.text();
    expect(html.match(/<style nonce="/g)?.length).toBe(2);
    expect(html).toContain(`<script nonce="${nonce}">`);
    // a fresh one for each answer
    expect((await fetch(session!.base + "/broken")).headers.get("content-security-policy")).not.toContain(nonce!);

    await renderError(page, session!.base);
    await copied(page);
    expect(await refused(page)).toEqual([]);
  });

  test("the panel of a browser error is styled by the page's nonce", async ({ page }) => {
    test.setTimeout(120_000);
    await clientError(page, session!.base);
    expect(await refused(page)).toEqual([]);
  });
});
