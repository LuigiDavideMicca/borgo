import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { openRoots, startDev, type DevSession } from "./dev-session";

// the page inspector in borgo dev's bar, on e2e/fixtures/dev-frames with a few
// pages more: what it says of a page, that it is the developer's alone, that
// it moves nothing of the page, and that it is worked with the keyboard
let dev: DevSession;
const shots = process.env.BORGO_SHOTS;
// (a rebuild is waited for thirty seconds, and a session that begins again for longer)
test.describe.configure({ mode: "serial", timeout: 240_000 });
test.beforeAll(async () => {
  test.setTimeout(240_000);
  dev = await startDev("dev-frames", { BORGO_ENGINE: "2" });
  const write = (file: string, text: string) => {
    mkdirSync(join(dev.dir, file, ".."), { recursive: true });
    writeFileSync(join(dev.dir, file), text);
  };
  write(
    "pages/shop/[id].tsx",
    `export const revalidate = 60;
export const tags = ["shop", "<img src=x onerror=window.__ran=1>"];
export const loader = async () => {
  const at = process.env.API_URL || "http://127.0.0.1:" + process.env.API_PORT;
  await fetch(at + "/api/stock?key=SECRET-QUERY", { headers: { authorization: "SECRET-HEADER" } }).catch(() => {});
  return { hidden: "SECRET-PROP" };
};
export default function Shop() { return <h1>Shop</h1>; }
`,
  );
  write("pages/plain.tsx", `export const hydrate = false;\nexport default function Plain() { return <h1>Plain</h1>; }\n`);
  await expect.poll(async () => (await fetch(dev.base + "/shop/1").catch(() => null))?.status, { timeout: 60_000 }).toBe(200);
  await expect.poll(async () => (await fetch(dev.base + "/plain").catch(() => null))?.status, { timeout: 60_000 }).toBe(200);
});
test.afterAll(() => dev?.stop());
// one test sees the bar as an app's own tests do
test.beforeEach(async ({ page }, info) => {
  if (info.title !== CLOSED) await openRoots(page);
});
const CLOSED = "a test of the app does not find the bar's buttons among the page's";
test(CLOSED, async ({ page }) => {
  await page.goto(dev.base + "/plain");
  await expect(page.locator("borgo-dev-tools")).toHaveCount(1);
  // the layout's own, and no other
  await expect(page.locator("button")).toHaveCount(1);
  await expect(page.getByRole("button")).toHaveCount(1);
});

const bar = (page: Page) => page.locator("borgo-dev-tools");
const toggle = (page: Page) => bar(page).getByRole("button", { name: "borgo" });
const panel = (page: Page) => bar(page).getByRole("tabpanel", { name: "Page" });

test("a page's route, cache, time, calls and bytes, as text, and no secret", async ({ page }) => {
  await page.goto(dev.base + "/shop/42?color=red");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  await toggle(page).click();
  const said = panel(page);
  await expect(said).toContainText("/shop/:id");
  await expect(said).toContainText("pages/shop/[id].tsx");
  await expect(said).toContainText("in pages/_layout.tsx");
  await expect(said).toContainText("status 200");
  await expect(said).toContainText("Cached for 60 s");
  await expect(said).toContainText("Tags: shop, <img src=x onerror=window.__ran=1>");
  await expect(said).toContainText("Go front, all of it");
  await expect(said.getByRole("table", { name: "Calls of the render" })).toContainText("GET /api/stock ?key");
  await expect(said.getByRole("table", { name: "Bytes sent" })).toContainText("scripts");
  const text = (await bar(page).evaluate((host) => host.shadowRoot!.innerHTML)) as string;
  expect(text).not.toContain("SECRET");
  expect(await bar(page).evaluate((host) => host.shadowRoot!.querySelectorAll("img, script").length)).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __ran?: number }).__ran)).toBeUndefined();
});

test("a navigation is followed, and a page a build does not keep says why", async ({ page }) => {
  await page.goto(dev.base + "/");
  await page.locator("main[data-ready=yes]").waitFor();
  await toggle(page).click();
  await expect(panel(page)).toContainText("The page exports no revalidate");
  await page.click("nav a[href='/other']");
  await expect(panel(page)).toContainText("pages/other.tsx");
  await expect(panel(page)).toContainText("Data for a navigation");
});

test("a page with no script of its own has it too, under BORGO_ENGINE=2, and the page's markup is as it was", async ({ page }) => {
  await page.goto(dev.base + "/plain");
  await expect(page.locator("#root h1")).toHaveText("Plain");
  await toggle(page).click();
  await expect(panel(page)).toContainText("No script for the page");
  expect(await page.evaluate(() => document.querySelector("#root")!.contains(document.querySelector("borgo-dev-tools")))).toBe(false);
});

test("the page is laid out as if it were not there, open or closed", async ({ page }) => {
  await page.goto(dev.base + "/");
  await page.locator("main[data-ready=yes]").waitFor();
  const box = () => page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.scrollWidth, document.body.getBoundingClientRect().height, document.querySelector("footer")!.getBoundingClientRect().top]);
  await expect(toggle(page)).toBeVisible();
  const closed = await box();
  await toggle(page).click();
  await expect(panel(page)).toContainText("pages/index.tsx");
  expect(await box()).toEqual(closed);
  const shift = await page.evaluate(
    () =>
      new Promise<string[]>((done) => {
        const moved: string[] = [];
        new PerformanceObserver((list) =>
          list.getEntries().forEach((e) => (e as unknown as { sources: { node: Element | null }[] }).sources.forEach(({ node }) => moved.push(node?.nodeName ?? "gone"))),
        ).observe({ type: "layout-shift", buffered: true });
        setTimeout(() => done(moved), 300);
      }),
  );
  expect(shift).toEqual([]);
});

test("the keyboard opens it, walks its tabs and closes it, and Hide lasts as long as the tab", async ({ page }) => {
  await page.goto(dev.base + "/");
  await page.locator("main[data-ready=yes]").waitFor();
  await toggle(page).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(bar(page).getByRole("tab", { name: "Page" })).toBeFocused();
  await expect(bar(page).getByRole("tab", { name: "Page" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Tab");
  await expect(bar(page).getByRole("button", { name: "Hide" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toBeFocused();
  await toggle(page).click();
  await bar(page).getByRole("button", { name: "Hide" }).click();
  await expect(bar(page)).toHaveCount(0);
  await page.reload();
  await page.locator("main[data-ready=yes]").waitFor();
  await page.waitForTimeout(500);
  await expect(bar(page)).toHaveCount(0);
});

for (const scheme of ["dark", "light"] as const) {
  test(`readable on a ${scheme} desktop`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.goto(dev.base + "/shop/42");
    await toggle(page).click();
    await expect(panel(page)).toContainText("Sent since this tab was loaded");
    // every text of it against what is behind it: 4.5 to 1, as WCAG AA asks of a text this small
    const poor = await bar(page).evaluate((host) => {
      const lum = (color: string) => {
        const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map((n) => { const c = Number(n) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const out: string[] = [];
      for (const el of host.shadowRoot!.querySelectorAll<HTMLElement>("*")) {
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) || !el.offsetParent) continue;
        let under: HTMLElement | null = el;
        while (under && /rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(under).backgroundColor)) under = under.parentElement;
        // "Hide" is over the page itself
        if (!under) continue;
        const [a, b] = [lum(getComputedStyle(el).color), lum(getComputedStyle(under).backgroundColor)].sort((x, y) => y - x);
        if ((a! + 0.05) / (b! + 0.05) < 4.5) out.push(`${el.tagName}.${el.className} ${el.textContent}`);
      }
      return out;
    });
    expect(poor).toEqual([]);
    if (shots) await page.screenshot({ path: join(shots, `inspector-${scheme}.png`) });
  });
}

// a request as a program sends it: fetch will not write a Host
const raw = (path: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: dev.port, path, headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.on("error", reject).end();
  });

test("after an edit drawn in place the open bar goes on, and an error of the page still finds its file", async ({ page }) => {
  await page.goto(dev.base + "/shop/7");
  await toggle(page).click();
  await expect(panel(page)).toContainText("Cached for 60 s");
  await page.waitForFunction(() => (window as unknown as { __borgoDevConnected?: boolean }).__borgoDevConnected);
  await page.evaluate(() => ((window as unknown as { __stayed: boolean }).__stayed = true));
  dev.edit("pages/_layout.tsx", "FOOTER-0", "FOOTER-1");
  await expect(page.locator("footer")).toHaveText("FOOTER-1", { timeout: 30_000 });
  dev.edit("pages/shop/[id].tsx", "revalidate = 60", "revalidate = 61");
  await expect(panel(page)).toContainText("Cached for 61 s", { timeout: 30_000 });
  expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed), "drawn in place").toBe(true);
  await page.evaluate(() => void setTimeout(() => { throw new Error("thrown after an edit"); }, 0));
  await expect(page.locator("#borgo-overlay [data-borgo-open], #borgo-overlay details, #borgo-overlay h1").first()).toBeVisible();
  await expect(page.locator("#borgo-overlay")).toContainText("copy for an agent");
});

test("a page of an earlier session is loaded when the next one is up, and is answered again", async ({ page }) => {
  await page.goto(dev.base + "/shop/7");
  await toggle(page).click();
  await expect(panel(page)).toContainText("Cached for");
  await page.evaluate(() => ((window as unknown as { __old: boolean }).__old = true));
  await dev.restart();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __old?: boolean }).__old === true).catch(() => true), { timeout: 30_000 }).toBe(false);
  await toggle(page).click();
  await expect(panel(page)).toContainText("Cached for");
  // once: the word of the new session is not taken twice
  await page.evaluate(() => ((window as unknown as { __once: boolean }).__once = true));
  await page.waitForTimeout(2_000);
  expect(await page.evaluate(() => (window as unknown as { __once?: boolean }).__once)).toBe(true);
});

test("refused, the bar and the report of an error say so, and the bar goes on once it is answered", async ({ page }) => {
  await page.goto(dev.base + "/shop/7");
  await toggle(page).click();
  await expect(panel(page)).toContainText("Cached for");
  const refuse = (route: import("@playwright/test").Route) => route.fulfill({ status: 403, contentType: "application/json", body: '{"error":"no"}' });
  await page.route("**/__borgo/dev/inspect.json*", refuse);
  await expect(panel(page)).toContainText("borgo dev refused this page");
  await page.unroute("**/__borgo/dev/inspect.json*", refuse);
  await expect(panel(page)).toContainText("Cached for");
  await page.route("**/__borgo/dev/error", refuse);
  await page.evaluate(() => void setTimeout(() => { throw new Error("of an old page"); }, 0));
  await expect(page.locator("#borgo-overlay")).toContainText("of an old page");
  await expect(page.locator("#borgo-overlay")).toContainText("borgo dev refused this page");
});

test("it answers the developer's page and nobody else", async ({ page, context }) => {
  await page.goto(dev.base + "/shop/42");
  const token = await page.evaluate(() => String((window as unknown as { __BORGO_DEV__: unknown }).__BORGO_DEV__));
  const at = "/__borgo/dev/inspect.json?path=/shop/42";
  const own = `127.0.0.1:${dev.port}`;
  expect((await raw(at, { host: own, "x-borgo-dev": token })).status).toBe(200);
  const refused: Record<string, string>[] = [
    { host: own },
    { host: own, "x-borgo-dev": "0".repeat(32) },
    { host: own, "x-borgo-dev-caller": "1" },
    { host: own, "x-borgo-dev": token, origin: "https://evil.test" },
    { host: own, "x-borgo-dev": token, "sec-fetch-site": "cross-site" },
    { host: `rebound.evil.test:${dev.port}`, "x-borgo-dev": token },
    { host: `rebound.evil.test:${dev.port}`, "x-borgo-dev": token, origin: `http://rebound.evil.test:${dev.port}` },
    { host: own, "x-borgo-dev": token, "x-forwarded-for": "203.0.113.9" },
  ];
  for (const headers of refused) {
    const got = await raw(at, headers);
    expect(got.status, JSON.stringify(headers)).toBe(403);
    expect(got.body).not.toContain("shop/[id]");
  }
  // a page asked for by a rebound name is given neither the bar nor the token
  const rebound = await raw("/shop/42", { host: `rebound.evil.test:${dev.port}` });
  expect(rebound.body).not.toContain(token);
  expect(rebound.body).not.toContain("/__borgo/dev/panels.js");

  // and a page of another site that includes both as scripts reads nothing
  const other = await context.newPage();
  const answers: number[] = [];
  other.on("response", (res) => void (res.url().includes("/__borgo/dev/") && answers.push(res.status())));
  await other.route("http://evil.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: `<script src="${dev.base}${at}"></script><script type="module" src="${dev.base}/__borgo/dev/panels.js"></script><script>fetch("${dev.base}${at}").then((r) => r.text()).then((t) => (window.__got = t), () => (window.__got = "refused"))</script>` }),
  );
  await other.goto("http://evil.test/");
  await expect.poll(() => other.evaluate(() => (window as unknown as { __got?: string }).__got)).toBe("refused");
  expect(answers.filter((status) => status === 200)).toEqual([]);
  await expect(other.locator("borgo-dev-tools")).toHaveCount(0);
});
