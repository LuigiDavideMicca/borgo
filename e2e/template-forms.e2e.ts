import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remove } from "./page";

// The full and the base template of create-borgo, scaffolded, built and started: what whoever does not see the page
// hears of a form that was refused, where the keyboard is after it, and that a value published by Go is shown as it is.
// In the project of site-template.e2e.ts, on ports of its own. `full` and `base` are the apps of who answers no to
// `use intarsio`; the other two are what create-borgo suggests.

const repo = process.cwd();
let work = "";
const servers: ChildProcess[] = [];
const bases: Record<string, string> = {};

const run = (cmd: string[], cwd: string) => {
  const proc = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", shell: process.platform === "win32", windowsHide: true, timeout: 600_000 });
  if (proc.status !== 0) throw new Error(`${cmd.join(" ")} in ${cwd} exited ${proc.status}:\n${proc.stdout}\n${proc.stderr}`);
};

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(900_000);
  work = mkdtempSync(join(tmpdir(), "borgo-forms-e2e-"));
  run(["bun", "pm", "pack", "--destination", work], join(repo, "packages", "borgo"));
  const tgz = readdirSync(work).find((f) => f.endsWith(".tgz"))!;
  // (three ports each, and no other spec's: this project runs beside the others)
  for (const [name, port] of [["full", 3560], ["base", 3563], ["full-intarsio", 3566], ["base-intarsio", 3569]] as const) {
    const [template, intarsio] = name.split("-");
    run(["bun", join(repo, "packages", "create-borgo", "src", "cli.ts"), name, "--template", template!, intarsio ? "--intarsio" : "--no-intarsio", "--no-git", "--no-install"], work);
    const app = join(work, name);
    appendFileSync(join(app, "go.mod"), `\nreplace github.com/LuigiDavideMicca/borgo/v2 => ${repo.replaceAll("\\", "/")}\n`);
    const pkgPath = join(app, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    pkg.dependencies["borgo-framework"] = `file:${join(work, tgz).replaceAll("\\", "/")}`;
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    run(["bun", "install"], app);
    run(["go", "mod", "tidy"], app);
    run(["bun", "run", "build"], app);
    const log = openSync(join(work, `${name}.log`), "a");
    bases[name] = `http://127.0.0.1:${port}`;
    servers.push(
      spawn("bun", ["run", "start"], {
        cwd: app,
        shell: process.platform === "win32",
        windowsHide: true,
        stdio: ["ignore", log, log],
        env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(port + 1), BORGO_RENDER_PORT: String(port + 2), SESSION_SECRET: "a-secret-of-this-test-and-of-nothing-else-0123", DATABASE_URL: "" },
      }),
    );
    const deadline = Date.now() + 120_000;
    while (!(await fetch(`${bases[name]}/readyz`).then((r) => r.ok, () => false))) {
      if (Date.now() > deadline) throw new Error(`the app ${name} never became ready:\n${readFileSync(join(work, `${name}.log`), "utf8")}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
});

test.afterAll(async () => {
  for (const server of servers) {
    if (!server.pid) continue;
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 1_000));
  await remove(work);
});

for (const [app, javaScriptEnabled] of [["full", true], ["full", false], ["full-intarsio", true], ["full-intarsio", false]] as const) {
  test.describe(`${app}, ${javaScriptEnabled ? "enhanced" : "with no javascript"}`, () => {
    test.use({ javaScriptEnabled });
    test("a refused form is an alert, and the keyboard is brought to it, each time", async ({ page }) => {
      for (const [path, button, words] of [["/login", "Log in", "wrong username or password"], ["/register", "Create account", "username and password required"], ["/", "Add", "give the note a title"]] as const) {
        // (the bundle has run)
        await page.goto(bases[app] + path, { waitUntil: "networkidle" }).catch(() => {});
        const send = page.locator("main").getByRole("button", { name: button });
        for (let time = 0; time < 2; time++) {
          await send.click();
          await expect(page.getByRole("alert")).toHaveText(words);
          if (javaScriptEnabled) await expect(page.getByRole("alert")).toBeFocused();
        }
        // and every field has a name
        for (const field of await page.locator("main input:not([type=hidden])").all()) expect(await field.getAttribute("aria-label")).toBeTruthy();
      }
    });
  });
}

test("an accepted form is empty again with the keyboard where it was, and a refused one keeps what was typed", async ({ page }) => {
  const send = page.getByRole("button", { name: "Add" });
  const [title, details] = [page.getByRole("textbox", { name: "Title" }), page.getByRole("textbox", { name: "Details" })];
  await page.goto(`${bases.full}/`);
  // the page is alive: before that a press is a document, and a refused one comes back empty
  await expect(page.locator('input[name="in-place"]')).toHaveCount(1);
  await expect(async () => {
    await details.fill("kept");
    await send.click();
    await expect(page.getByRole("alert")).toBeFocused({ timeout: 1_000 });
  }).toPass();
  await expect(details).toHaveValue("kept");
  await title.fill("a note");
  await send.click();
  await expect(page.locator(".notes li")).toHaveText(["a note✕"]);
  await expect(title).toHaveValue("");
  await expect(details).toHaveValue("");
  await expect(send).toBeFocused();
});

test("text is taken from the notes form by its own success alone: not by a note that is deleted, one of another tab, or a slow answer", async ({ page, context }) => {
  const [title, details] = [page.getByRole("textbox", { name: "Title" }), page.getByRole("textbox", { name: "Details" })];
  const send = page.getByRole("button", { name: "Add" });
  const items = page.locator(".notes li span");
  const refused = async (kept: string) => {
    await send.click();
    await expect(page.getByRole("alert")).toBeFocused();
    await expect(details).toHaveValue(kept);
  };
  await page.goto(`${bases.full}/`, { waitUntil: "load" });
  await expect(page.locator('input[name="in-place"]')).toHaveCount(1);
  // Enter in a field: it is emptied, and the next note is written where the keyboard is
  for (const name of ["by enter", "and another"]) {
    await title.focus();
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(items.first()).toHaveText(name);
    await expect(title).toHaveValue("");
    await expect(title).toBeFocused();
  }
  // the newest note goes, and then a post is refused
  await page.locator(".notes li").first().getByRole("button").click();
  await expect(items.first()).toHaveText("by enter");
  await details.fill("a long text typed by hand");
  await refused("a long text typed by hand");
  // another tab adds one, and then a post is refused
  const other = await context.newPage();
  await other.goto(`${bases.full}/`);
  await expect(other.locator('input[name="in-place"]')).toHaveCount(1);
  await other.getByRole("textbox", { name: "Title" }).fill("of the other tab");
  await other.getByRole("button", { name: "Add" }).click();
  await expect(items.first()).toHaveText("of the other tab");
  await other.close();
  await refused("a long text typed by hand");
  // what is typed while the answer is on its way is not what was sent
  let answer = () => {};
  const held = new Promise<void>((go) => void (answer = go));
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await title.fill("slow");
  await send.click();
  await title.fill("the next one");
  answer();
  await expect(items.first()).toHaveText("slow");
  await expect(details).toHaveValue("");
  await expect(title).toHaveValue("the next one");
  // a field with a text of its own goes back to that
  await details.evaluate((field: HTMLTextAreaElement) => void (field.defaultValue = "a first line"));
  await details.fill("mine");
  await title.fill("with a default");
  await send.click();
  await expect(items.first()).toHaveText("with a default");
  await expect(details).toHaveValue("a first line");
  await title.fill("the next one");
  // no answer at all: nothing was accepted
  await page.unroute("**/*");
  await page.route("**/*", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await send.click();
  await expect(page.getByText("no answer from the server")).toBeVisible();
  await expect(title).toHaveValue("the next one");
});

for (const [app, javaScriptEnabled] of [["full", false], ["full-intarsio", false], ["full-intarsio", true]] as const) test.describe(`${app}, an accepted note ${javaScriptEnabled ? "of a server page" : "with no javascript"}`, () => {
  test.use({ javaScriptEnabled });
  test("is a redirect: the form is empty, and a reload adds nothing", async ({ page }) => {
    await page.goto(`${bases[app]}/`);
    // refused first: what was typed is still there
    const details = page.getByRole("textbox", { name: "Details" });
    if (app === "full-intarsio") {
      await details.fill("kept");
      await page.getByRole("button", { name: "Add" }).click();
      await expect(page.getByRole("alert")).toHaveText("give the note a title");
      await expect(details).toHaveValue("kept");
    }
    await page.getByRole("textbox", { name: "Title" }).fill("plain");
    await page.getByRole("button", { name: "Add" }).click();
    const plain = page.locator(".notes li span", { hasText: "plain" });
    await expect(plain).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("");
    await page.reload();
    await expect(plain).toHaveCount(1);
    await expect(details).toHaveValue("");
    // (the other page takes a note away with its code)
    if (app === "full-intarsio") {
      await page.getByRole("button", { name: "Remove plain" }).click();
      await expect(plain).toHaveCount(0);
    }
  });
});

for (const app of ["base", "base-intarsio"]) test(`the ${app} app shows what Go publishes as it was written, and its greeting is read out`, async ({ page }) => {
  await page.goto(`${bases[app]}/live`);
  await expect(page.locator(".hint")).toHaveText(/^Go api up for (\d+m)?\d+s$/);
  await page.goto(`${bases[app]}/hello/you`);
  await page.getByRole("textbox", { name: "Your name" }).fill("Ada");
  await page.getByRole("button", { name: "Greet" }).click();
  await expect(page.getByRole("status")).toContainText("Ada");
});
