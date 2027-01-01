import { expect, test } from "@playwright/test";
import { hydrated } from "./page";

// A page that throws while rendering in the browser used to take the whole
// tree with it: an empty page and nothing to click.
test("a page that throws is replaced by its ErrorBoundary, and the layout stays", async ({ page }) => {
  await page.goto("/fragile");
  await expect(page.getByTestId("shelf")).toHaveText("The shelf holds.");
  await hydrated(page);
  await page.getByTestId("break").click();
  await expect(page.getByTestId("broke")).toHaveText("the shelf gave way");
  // the frame around the page is still there, and still works
  await expect(page.locator("header .brand")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__clientErrors)).toContain("the shelf gave way");

  // reset renders the page again
  await page.getByTestId("again").click();
  await expect(page.getByTestId("shelf")).toHaveText("The shelf holds.");

  // and going somewhere else and back is a fresh page, not one kept failed
  await page.getByTestId("break").click();
  await expect(page.getByTestId("broke")).toBeVisible();
  await page.evaluate(() => ((window as any).__stayed = true));
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
});

test("a page says its own language on <html>, and the next page has the shell's back", async ({ page, request }) => {
  const html = await (await request.get("/fragile")).text();
  expect(html).toMatch(/<html[^>]* lang="en-GB"/);
  expect(html.match(/<html[^>]*>/)![0].match(/lang=/g)).toHaveLength(1);
  await page.goto("/fragile");
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en-GB");
  await hydrated(page);
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");
});

// a client navigation puts a new page on screen without the browser loading
// one: the keyboard goes to the top of it, and its title is announced
test("after a client navigation the focus is on the new page's heading and its title is announced", async ({ page }) => {
  await page.goto("/fragile");
  await hydrated(page);
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("H1");
  expect(await page.evaluate(() => document.getElementById("borgo-announcer")?.textContent)).toBe(await page.title());
  // the heading took focus from code and is not a stop in the tab order
  expect(await page.evaluate(() => document.querySelector("h1")?.getAttribute("tabindex"))).toBe("-1");
});

// the render side: a loader that throws is still a 500 and a log line, and
// now the app's collector hears of it too
test("onServerError is told when a page fails on the server", async ({ page, request }) => {
  await page.goto("/fragile");
  const before = Number(await page.getByTestId("server-failures").textContent());
  // (the count is the server's, and the other specs fail a page on it now and then: twenty of this one's own are told
  // from those, and told once each)
  for (let i = 0; i < 20; i++) expect((await request.get("/fragile?fail=1")).status()).toBe(500);
  await page.goto("/fragile");
  const told = Number(await page.getByTestId("server-failures").textContent()) - before;
  expect(told).toBeGreaterThanOrEqual(20);
  expect(told).toBeLessThan(40);
});

// a deploy under an open tab: the next page's data comes from the new
// build, the components in the tab are the old one's. The browser loads the
// page whole instead of mixing the two
test("props from another build make the browser load the page whole", async ({ page }) => {
  await page.goto("/fragile");
  await hydrated(page);
  // the same build: a client navigation, the window survives
  await page.evaluate(() => ((window as any).__sameTab = true));
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  expect(await page.evaluate(() => (window as any).__sameTab)).toBe(true);

  let seen = "";
  await page.route(/__borgo=props/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    seen = body.build;
    await route.fulfill({ response, json: { ...body, build: "client-fromthenextdeploy.js" } });
  });
  await page.click('nav a[href="/"]');
  await page.waitForLoadState("load");
  // the "load" above can be the old document's, and the whole load lands while
  // the poll asks: a context destroyed under it is the navigation still going
  await expect
    .poll(() => page.evaluate(() => (window as any).__sameTab).catch(() => "navigating"))
    .toBeUndefined();
  expect(seen).toMatch(/^client-[a-z0-9]+\.js$/);
  expect(new URL(page.url()).pathname).toBe("/");
});

// head.links: what a page is to other pages, on the server and after a client navigation
test("a page's canonical link is in its document, follows navigation, and a link that loads something is not written", async ({ page, request }) => {
  const html = await (await request.get("/fragile")).text();
  expect(html).toContain('<link rel="canonical" href="https://tasks.example/fragile" data-borgo-head>');
  expect(html).not.toContain("never.css");
  await page.goto("/fragile");
  await hydrated(page);
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  // the next page's own, in place of this one's: never both, never the old
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://example.com/slow");
  expect(await page.locator('link[rel="canonical"]').count()).toBe(1);
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("Fragile");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://tasks.example/fragile");
  expect(await page.locator('link[href="/never.css"]').count()).toBe(0);
});

// a page that fails on the server is answered by _500.tsx. The browser must not
// take that document for the page that failed and hydrate it as one
test("the document of a page that failed on the server is not hydrated as that page", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));
  const response = await page.goto("/fragile?fail=1");
  expect(response?.status()).toBe(500);
  await page.waitForLoadState("networkidle");
  // none of the page that failed is on screen, and nothing tried to make it be
  expect(await page.getByTestId("break").count()).toBe(0);
  expect(await page.getByTestId("shelf").count()).toBe(0);
  expect(errors.filter((e) => /hydrat|did not match|Minified React error/i.test(e))).toEqual([]);
});
