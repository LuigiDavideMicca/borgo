import { expect, test } from "@playwright/test";

// A page that throws while rendering in the browser used to take the whole
// tree with it: an empty page and nothing to click.
test("a page that throws is replaced by its ErrorBoundary, and the layout stays", async ({ page }) => {
  await page.goto("/fragile");
  await expect(page.getByTestId("shelf")).toHaveText("The shelf holds.");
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
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");
});

// a client navigation puts a new page on screen without the browser loading
// one: the keyboard goes to the top of it, and its title is announced
test("after a client navigation the focus is on the new page's heading and its title is announced", async ({ page }) => {
  await page.goto("/fragile");
  await page.waitForTimeout(300);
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
  const failed = await request.get("/fragile?fail=1");
  expect(failed.status()).toBe(500);
  await page.goto("/fragile");
  expect(Number(await page.getByTestId("server-failures").textContent())).toBe(before + 1);
});
