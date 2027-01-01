import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SECRET } from "../packages/borgo/test/fixtures/doors-app";
import { permissionAppFiles } from "../packages/borgo/test/fixtures/permission-app";

// What a browser keeps of a page somebody was allowed to see, once they have
// signed out in it: the back button, a client navigation, props asked ahead
// before and after. packages/borgo/test/authz-doors.test.ts asks every door of
// the same app; this asks what only a browser has.
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_PERMISSIONS_PORT ?? "3507";
const apiPort = process.env.BORGO_E2E_PERMISSIONS_API_PORT ?? "4007";
const base = `http://127.0.0.1:${port}`;
let dir = "";
let server: ChildProcess | null = null;

const NAV = `import type { ActionContext } from "borgo-framework";
export async function action({ api }: ActionContext) {
  await api("POST /api/logout");
  return { out: true };
}
export default ({ actionData }: { actionData?: { out: boolean } }) => (
  <main>
    <h1>nav</h1>
    <a href="/loader">loader</a>
    <a href="/server">server</a>
    <a href="/props">props</a>
    <form method="post"><button>sign out</button></form>
    <output>{actionData?.out ? "signed out" : ""}</output>
  </main>
);
`;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-permissions-"));
  copyFileSync(join(repo, "examples", "tasks", "index.html"), join(dir, "index.html"));
  for (const file of ["go.mod", "main.go"]) cpSync(join(repo, "e2e", "fixtures", "authz-doors", file), join(dir, file));
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  for (const [file, text] of Object.entries({ ...permissionAppFiles(), "pages/nav.tsx": NAV })) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const env = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: apiPort, BORGO_CSRF: "0", SESSION_SECRET: "permissions-e2e-secret-0123456789abcdef", DOORS_LOG: join(dir, "doors.log") };
  for (const args of [["go", "mod", "tidy"], ["bun", cli, "build"]]) {
    const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd: dir, encoding: "utf8", env });
    if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  }
  const out = openSync(join(tmpdir(), "borgo-permissions-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], { windowsHide: true, cwd: dir, stdio: ["ignore", out, out], env });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/readyz")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the permissions app never answered");
    await new Promise((r) => setTimeout(r, 300));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
  // windows lets go of a file a moment after its process ends
  for (let i = 0; dir && existsSync(dir) && i < 40; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
});

const signIn = async (page: Page) => expect((await page.request.post(`${base}/api/login/ada`)).status()).toBe(200);
const signOut = async (page: Page) => {
  await page.getByRole("button", { name: "sign out" }).click();
  await expect(page.locator("output")).toHaveText("signed out");
  expect((await page.context().cookies()).some((c) => c.name === "borgo_session")).toBe(false);
};
const holdsNothing = async (page: Page) => expect(await page.content()).not.toContain(SECRET);

for (const target of ["loader", "server", "props"]) {
  test(`/${target}: signed out, then back to it, by the browser and by a link`, async ({ page }) => {
    await signIn(page);
    await page.goto(`${base}/${target}`);
    await expect(page.locator("body")).toContainText(`${SECRET} of ${target}`);
    await page.goto(`${base}/nav`);
    await signOut(page);

    // the document was no-store: the browser has to ask for it again
    await page.goBack();
    await expect(page).toHaveURL(`${base}/${target}`);
    await page.waitForLoadState("networkidle");
    await holdsNothing(page);

    await page.goto(`${base}/nav`);
    await page.getByRole("link", { name: target }).hover();
    await page.waitForTimeout(400);
    await holdsNothing(page);
    await page.getByRole("link", { name: target }).click();
    await page.waitForLoadState("networkidle");
    await holdsNothing(page);
  });

  test(`/${target}: seen by a client navigation and asked ahead, then signed out in the same document`, async ({ page }) => {
    await signIn(page);
    await page.goto(`${base}/nav`);
    await page.getByRole("link", { name: target }).click();
    await expect(page.locator("body")).toContainText(`${SECRET} of ${target}`);
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("nav");
    // its props are asked ahead by somebody who may
    // (a page with hydrate = false is a document, and nothing of it is; the
    // body is read when the link is followed)
    const ahead = target === "server" ? null : page.waitForResponse((res) => res.url().includes(`/${target}?__borgo=props`));
    await page.mouse.move(700, 600);
    await page.getByRole("link", { name: target }).hover();
    if (ahead) expect((await ahead).status()).toBe(200);
    await signOut(page);

    await page.getByRole("link", { name: target }).click();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(200);
    await holdsNothing(page);
    await page.goBack();
    await page.waitForLoadState("networkidle");
    await holdsNothing(page);
    await page.goForward();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(200);
    await holdsNothing(page);
  });
}
