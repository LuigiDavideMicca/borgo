import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

type Session = { dir: string; base: string; server: ChildProcess; broken: string; original: string };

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
    stdio: "ignore",
    env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort), ...env },
  });
  const deadline = Date.now() + 180_000;
  for (;;) {
    try {
      if ((await fetch(base + "/", { signal: AbortSignal.timeout(2_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) {
      stop({ dir, base, server, broken: "", original: "" });
      throw new Error("borgo dev never answered on the overlay fixture");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const broken = join(dir, "pages", "broken.tsx");
  return { dir, base, server, broken, original: readFileSync(broken, "utf8") };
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
    const said = (await (await fetch(session!.base + "/__borgo/dev/errors.json")).json()) as { errors: Array<{ message: string; source?: { file: string; line: number } }> };
    expect(said.errors[0]!.message).toBe("the render broke");
    expect(said.errors[0]!.source).toMatchObject({ file: "pages/broken.tsx", line: 6 });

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
