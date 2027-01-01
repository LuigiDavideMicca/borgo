import { writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectStayed, openMarked, startDev, type DevSession } from "./dev-session";

// borgo dev --intarsio in a browser, on e2e/fixtures/intarsio-dev: Intarsio draws the pages, as borgo start will,
// and react-dom draws each once more behind them for its warnings and to be compared (second-drawing.ts)
let dev: DevSession;
// (they count what one session said, and edit its files)
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  test.setTimeout(200_000);
  dev = await startDev("intarsio-dev", {}, () => {}, ["--intarsio"]);
});
test.afterAll(() => dev?.stop());

const heard = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && errors.push(m.text()));
  return errors;
};
const text = async (path: string) => (await fetch(dev.base + path)).text();
const counts = async () => (await (await fetch(`${dev.base}/api/counts`)).json()) as [read: number, written: number, asked: number];
// the answer of a page's second drawing is given when it is over
const compared = (page: Page) => page.waitForResponse((res) => res.url().includes("/__borgo/dev/compare.json"), { timeout: 20_000 });

test("a server page is Intarsio's, its client component and its island answer, and what borgo start does and dev does not is said once", async ({ page }) => {
  const errors = heard(page);
  const [before] = await counts();
  const over = compared(page);
  await page.goto(`${dev.base}/server`);
  expect((await over).status()).toBe(204);
  const html = await text("/server");
  // hydrated where it stands (b): a page of react-dom's says c
  expect(html).toMatch(/<!--~b\d+\./);
  expect(html).not.toMatch(/<!--~c\d/);
  await expect(page.locator("em")).toHaveText("a server child");
  await expect(async () => {
    await page.getByTestId("clicks").click();
    await expect(page.getByTestId("clicks")).not.toHaveText("clicks 0", { timeout: 200 });
  }).toPass();
  await expect(async () => {
    await page.getByTestId("tick").click();
    await expect(page.getByTestId("tick")).not.toHaveText("tick 3", { timeout: 200 });
  }).toPass();
  expect(errors).toEqual([]);
  // drawn at every request and never kept: once to see what it reads and once in its place, and not a third time
  const [now] = await counts();
  expect(now - before).toBe(4);
  await expect(page.getByTestId("read")).toHaveText(`read ${before + 2}`);
  await expect.poll(() => dev.said().match(/keep\(\): borgo dev keeps nothing/g)?.length).toBe(1);
  expect(dev.said()).not.toMatch(/BORGO_E4220|BORGO_E4154|BORGO_E4201/);
});

test("a server page that streams is react-dom's, as borgo start has it, and says so", async ({ page }) => {
  const over = compared(page);
  await page.goto(`${dev.base}/late`);
  expect((await over).status()).toBe(204);
  await expect(page.getByTestId("late")).toHaveText("late");
  await expect(async () => {
    await page.getByTestId("clicks").click();
    await expect(page.getByTestId("clicks")).not.toHaveText("clicks 0", { timeout: 200 });
  }).toPass();
  await expect.poll(() => dev.said().match(/BORGO_E4154/g)?.length).toBe(1);
});

test("a page with live parts is drawn in its place by both, for who asks, and is no difference", async ({ page }) => {
  const errors = heard(page);
  const [before, , asked] = await counts();
  const over = compared(page);
  await page.goto(`${dev.base}/live`);
  expect((await over).status()).toBe(204);
  const html = await text("/live");
  expect(html).not.toMatch(/nobody yet|not yet|<!--l[0-9a-f]{32}/);
  await expect(page.getByTestId("hello")).toHaveText([/^for nobody /, /^again nobody /]);
  // (the kept component beside it is looked at once more; the part is drawn once for each request)
  await expect(page.getByTestId("late-part")).toContainText(/^late \d+ true/);
  await expect(async () => {
    await page.getByTestId("tick").click();
    await expect(page.getByTestId("tick")).not.toHaveText("tick 5", { timeout: 200 });
  }).toPass();
  expect(errors).toEqual([]);
  // react-dom has drawn the part to its end, in the process that compares: it has said what it had to
  await expect.poll(() => dev.said()).toMatch(/    at lib\/kept\.tsx:\d+:\d+/);
  const now = await counts();
  expect([now[0] - before, now[2] - asked]).toEqual([6, 2]);
  expect(dev.said()).not.toMatch(/BORGO_E4220|BORGO_E421|pages\/live\.tsx (?:has|is rendered by)|pages\/(?:live|server)\.tsx is not drawn a second time/);
});

test("what a page writes is written once, and its answer has the cookie it had", async ({ page }) => {
  const [, before] = await counts();
  const over = compared(page);
  const res = await page.goto(`${dev.base}/writes`);
  expect((await over).status()).toBe(204);
  await expect(page.getByTestId("write")).toHaveText(`write ${before + 1}`);
  expect((await counts())[1]).toBe(before + 1);
  expect((await res!.headersArray()).filter((h) => h.name.toLowerCase() === "set-cookie").length).toBeLessThan(2);
  // (the loader gave it a function, which cannot be handed to another process)
  await expect.poll(() => dev.said().match(/pages\/writes\.tsx is not drawn a second time by react-dom[^\n]*a function \(loaded\.api\)/g)?.length).toBe(1);
});

test("a write a component sends by itself is sent once, and both drawings have its answer", async ({ page }) => {
  const [, before] = await counts();
  const over = compared(page);
  await page.goto(`${dev.base}/sends`);
  expect((await over).status()).toBe(204);
  await expect(page.getByTestId("sends")).toHaveText(`${before + 1}200`);
  // react-dom has drawn it to its end: it has said what it had to
  await expect.poll(() => dev.said()).toMatch(/    at pages\/sends\.tsx:\d+:\d+/);
  expect((await counts())[1]).toBe(before + 1);
  expect(dev.said()).not.toMatch(/BORGO_E4220|pages\/sends\.tsx is not drawn a second time/);
});

test("react-dom's warnings are in the terminal with the line, a component's own words once, and one that counts is no difference", async ({ page }) => {
  const over = compared(page);
  await page.goto(`${dev.base}/faults`);
  expect((await over).status()).toBe(204);
  await expect.poll(() => dev.said()).toContain('should have a unique "key" prop');
  await expect.poll(() => dev.said()).toMatch(/    at pages\/faults\.tsx:[89]:\d+/);
  await expect.poll(() => dev.said().match(/Says is drawn/g)?.length).toBe(1);
  expect(dev.said()).not.toContain("BORGO_E4220");
});

test("a permission is asked once for the two drawings", async ({ page }) => {
  const [, , before] = await counts();
  const over = compared(page);
  await page.goto(`${dev.base}/may`);
  expect((await over).status()).toBe(204);
  await expect(page.locator("ol")).toHaveText("truefalse");
  // react-dom has drawn it to its end: it has said what it had to
  await expect.poll(() => dev.said()).toMatch(/    at pages\/may\.tsx:\d+:\d+/);
  expect((await counts())[2]).toBe(before + 2);
});

test("a page react-dom draws otherwise: the terminal and the overlay say where, the answer of an action is not looked at", async ({ page }) => {
  const posted = await fetch(`${dev.base}/who`, { method: "POST", headers: { Origin: dev.base, "Content-Type": "application/x-www-form-urlencoded" }, body: "" });
  expect(await posted.text()).toContain("<h1>posted</h1>");
  await new Promise((r) => setTimeout(r, 1_000));
  expect(dev.said()).not.toContain("BORGO_E4220");
  await page.goto(`${dev.base}/who`);
  const panel = page.locator("#borgo-overlay .borgo-ov");
  await expect(panel.locator("h1")).toContainText("pages/who.tsx: Intarsio does not draw main > p as react-dom does");
  await expect(panel.locator(".where")).toContainText("+ Intarsio, - react-dom");
  await expect(panel.locator(".diff .add")).toHaveText('+ "Intarsio"');
  await expect(panel.locator(".diff .del")).toHaveText('- "react-dom"');
  await expect(panel.locator(".mark")).toHaveCSS("color", "rgb(217, 130, 95)");
  await expect(page.locator(".who")).toHaveText("Intarsio");
  await panel.locator("[data-borgo-dismiss]").click();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => dev.said()).toMatch(/pages\/who\.tsx: Intarsio does not draw main > p[^\n]*BORGO_E4220[^\n]*\n\s+\+ Intarsio +"Intarsio"\n\s+- react-dom +"react-dom"/);
  // once
  const over = compared(page);
  await page.reload();
  expect((await over).status()).toBe(204);
  await expect.poll(() => dev.said().match(/BORGO_E4220/g)?.length).toBe(1);
});

test("what was compared is told to a page of the session and to nobody else", async () => {
  const ask = (headers: Record<string, string>) => fetch(`${dev.base}/__borgo/dev/compare.json?page=%2Fwho`, { headers }).then((res) => res.status);
  expect(await ask({})).toBe(403);
  expect(await ask({ "X-Borgo-Dev": "0".repeat(64) })).toBe(403);
  const token = /__BORGO_DEV__="([0-9a-f]+)"/.exec(await text("/who"))![1]!;
  expect(await ask({ "X-Borgo-Dev": token })).toBe(204);
  expect(await ask({ "X-Borgo-Dev": token, "X-Forwarded-For": "10.0.0.1" })).toBe(403);
});

test("a part that throws says its message to the page, and a page that throws shows the overlay with the file and the line", async ({ page }) => {
  const html = await text("/broken");
  expect(html).toContain('data-msg="Switched to client rendering because the server rendering errored:');
  expect(html).toContain("the part broke");
  expect(html).toMatch(/data-cstck="[^"]*Fails\.tsx/);
  await page.goto(`${dev.base}/throws`);
  const panel = page.locator(".borgo-ov");
  await expect(panel.locator("h1")).toContainText("the part broke");
  await expect(panel.locator(".where").first()).toContainText("components/Fails.tsx:2:");
});

test("Fast Refresh keeps the state of a page that hydrates", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = heard(page);
  await openMarked(page, dev.base + "/");
  await page.getByTestId("home").click();
  await page.getByTestId("home").click();
  dev.edit("pages/index.tsx", "<h1>hydrated</h1>", "<h1>edited</h1>");
  await expect(page.locator("h1")).toHaveText("edited", { timeout: 30_000 });
  await expect(page.getByTestId("home")).toHaveText("home 2");
  await expectStayed(page);
  expect(errors).toEqual([]);
});

test("a server component that is saved is on the screen", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`${dev.base}/server`);
  await expect(page.locator("h1")).toHaveText("server");
  dev.edit("pages/server.tsx", "<h1>server</h1>", "<h1>saved</h1>");
  await expect(page.locator("h1")).toHaveText("saved", { timeout: 30_000 });
  dev.edit("components/Clicks.tsx", "{label} {n}", "{label}: {n}");
  await expect(page.getByTestId("clicks")).toHaveText("clicks: 0", { timeout: 30_000 });
  // (the session's render service was started again, and has said nothing twice)
  await expect.poll(() => dev.said().match(/keep\(\): borgo dev keeps nothing/g)?.length).toBe(1);
});

test("package.json alone chooses the engine, BORGO_DEV_COMPARE=0 turns the second drawing off", async ({ page }) => {
  test.setTimeout(120_000);
  const other = await startDev("intarsio-dev", { BORGO_DEV_COMPARE: "0" }, (dir) => writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", private: true, type: "module", borgo: { engine: "intarsio" } })));
  try {
    expect(await (await fetch(`${other.base}/server`)).text()).toMatch(/<!--~b\d+\./);
    const asked: string[] = [];
    page.on("request", (req) => asked.push(new URL(req.url()).pathname));
    for (const path of ["/who", "/faults"]) await page.goto(other.base + path);
    await page.waitForTimeout(1_000);
    expect(asked).toContain("/__borgo/dev/panels.js");
    expect(asked).not.toContain("/__borgo/dev/compare.json");
    expect(other.said()).not.toMatch(/BORGO_E4220|unique "key"/);
  } finally {
    other.stop();
  }
});

test("under a policy of the app's own that takes scripts and styles by their nonce, the difference is shown as it is without", async ({ page }) => {
  test.setTimeout(120_000);
  const strict = await startDev("intarsio-dev", { BORGO_CSP: "default-src 'self'; script-src {nonce} 'strict-dynamic'; style-src {nonce}; connect-src 'self'" }, () => {}, ["--intarsio"]);
  try {
    await page.goto(`${strict.base}/who`);
    await expect(page.locator("#borgo-overlay .borgo-ov .mark")).toHaveCSS("color", "rgb(217, 130, 95)");
  } finally {
    strict.stop();
  }
});

// apps of other specs, whose pages are held to react-dom's by the second drawing itself
const status = (base: string, path: string, headers: Record<string, string>) =>
  new Promise<number>((resolve, reject) => {
    const req = request(base + path, { headers, timeout: 20_000 }, (res) => (res.resume(), res.on("end", () => resolve(res.statusCode!))));
    req.on("error", reject).on("timeout", () => req.destroy(new Error(`${path} did not answer`)));
    req.end();
  });
// `without`: the pages that have no second drawing, and why: any other has been compared
for (const [fixture, paths, headers, env, without = []] of [
  ["theme", ["/"], { Cookie: "borgo_theme=dark" }, {}],
  ["i18n-detect", ["/it", "/en"], {}, {}],
  ["server-pages", ["/", "/plain", "/hydrated", "/kept", "/raw"], {}, {}],
  ["boundaries-pages", ["/s-count", "/s-clone", "/s-twice", "/s-values", "/s-deep", "/s-nested", "/s-heavy", "/r-count", "/r-deep", "/r-nested"], {}, {}],
  ["i18n-never", ["/news", "/inbox"], { "Accept-Language": "it" }, {}],
  ["sites", ["/", "/docs/start"], { Host: "react-smart-state.test" }, { SESSION_SECRET: "sites-e2e-secret-0123456789abcdef" }],
  ["tenants", ["/", "/account", "/static", "/photos", "/photos/1"], { Host: "acme.localhost" }, { SESSION_SECRET: "tenants-e2e-secret-0123456789abcdef" }],
] as [string, string[], Record<string, string>, Record<string, string>, string[]?][]) {
  test(`${fixture}: every page is Intarsio's, and none is drawn otherwise by react-dom`, async () => {
    test.setTimeout(200_000);
    const app = await startDev(fixture, env, () => {}, ["--intarsio"]);
    try {
      // (startDev asked without the host of `headers`, and an app of tenants refuses that one before it has any page)
      await expect.poll(() => status(app.base, paths[0]!, headers), { timeout: 60_000 }).not.toBe(503);
      for (const path of paths) expect([path, await status(app.base, path, headers)]).toEqual([path, 200]);
      await new Promise((r) => setTimeout(r, 1_500));
      expect(app.said()).not.toMatch(/BORGO_E4220|BORGO_E4154|BORGO_E4201/);
      expect([...app.said().matchAll(/(\S+) is not drawn a second time by react-dom, so its warnings are not said: (.*)/g)].map((m) => `${m[1]}: ${m[2]}`)).toEqual(without);
    } finally {
      app.stop();
    }
  });
}
