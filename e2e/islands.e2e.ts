import { expect, test } from "@playwright/test";
import { hydrated } from "./page";

test("islands hydrate independently on a hydrate=false page", async ({ page }) => {
  await page.goto("/islands");

  // both entries are named after their content, so the assertion is on which
  // entry the page loads, not on a spelling
  const scripts = await page.$$eval("script[src]", (els) => els.map((e) => e.getAttribute("src")));
  expect(scripts.filter((s) => /^\/assets\/client-.*\.js$/.test(s ?? ""))).toEqual([]);
  expect(scripts.filter((s) => /^\/assets\/islands-client-.*\.js$/.test(s ?? ""))).toHaveLength(1);

  // the page itself never hydrates: no props script
  expect(await page.evaluate(() => "__PROPS__" in window)).toBe(false);

  // eager island is interactive
  const counters = page.locator("[data-testid=count]");
  await hydrated(page.locator("button", { hasText: "+1" }));
  await page.locator("button", { hasText: "+1" }).first().click();
  await expect(counters.first()).toHaveText("6");

  // visible island hydrates only when scrolled into view
  await expect(counters.nth(1)).toHaveText("0");
  await page.locator("[data-borgo-island=Counter]").nth(1).scrollIntoViewIfNeeded();
  await hydrated(page.locator("button", { hasText: "+1" }).nth(1));
  await page.locator("button", { hasText: "+1" }).nth(1).click();
  await expect(counters.nth(1)).toHaveText("1");
});

// hunting round 2: an island name the manifest does not know (a stale
// deploy mid-session serves markup for an island the fresh client bundle
// lost) must cost that island alone - static markup stays, the rest of the
// page hydrates, and nothing throws
// in the page's own markup, as text a stranger wrote is: the name of an island of the app, and props
test("a marker the server did not write mounts nothing, and the props are not in the page's markup", async ({ page }) => {
  await page.route("**/islands", async (route) => {
    const res = await route.fetch();
    const html = await res.text();
    const id = /data-borgo-iid="(\w+)" data-borgo-key/.exec(html)![1];
    const forged = (more: string) => `<div class="forged" data-borgo-island="Counter" data-borgo-client="load" data-borgo-props='{"start":99}' ${more}><button>+1</button></div>`;
    await route.fulfill({ response: res, body: html.replace('<div data-borgo-island', () => `${forged("")}${forged(`data-borgo-iid="${id}"`)}${forged(`data-borgo-iid="${id}" data-borgo-key="x"`)}<div data-borgo-island`) });
  });
  await page.goto("/islands");
  const own = page.locator("[data-borgo-island=Counter]:not(.forged)").first();
  await hydrated(own.locator("button", { hasText: "+1" }));
  await own.locator("button", { hasText: "+1" }).click();
  await expect(own.locator("[data-testid=count]")).toHaveText("6");
  expect(await page.locator(".forged").evaluateAll((all) => all.map((el) => Object.keys(el).filter((key) => key.startsWith("__react")).length))).toEqual([0, 0, 0]);
  expect(await page.locator("[data-borgo-island]:not(.forged)[data-borgo-props]").count()).toBe(0);
});

test("an unknown island marker is skipped without taking the page down", async ({ page }) => {
  await page.addInitScript(() => {
    const plant = () => {
      const root = document.getElementById("root");
      if (!root) return requestAnimationFrame(plant);
      const ghost = document.createElement("div");
      ghost.setAttribute("data-borgo-island", "GhostFromOldDeploy");
      ghost.textContent = "stale markup";
      root.appendChild(ghost);
    };
    requestAnimationFrame(plant);
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/islands");
  // the REAL island still hydrates beside the ghost
  await hydrated(page.locator("[data-borgo-island] button"));
  await page.click("[data-borgo-island] button");
  await expect(page.locator("[data-borgo-island] button").first()).toContainText("1");
  await expect(page.locator('[data-borgo-island="GhostFromOldDeploy"]')).toHaveText("stale markup");
  expect(errors).toEqual([]);
});

// an <Island> inside a component of a layout, on a page that names none:
// whether a zero-js page gets the islands entry is decided by what the render
// drew. Reading the page's own source gave this page no script, and the
// island was dead markup
test("an island inside a layout's component hydrates on a page without islands of its own", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/framed");

  const scripts = await page.$$eval("script[src]", (els) => els.map((e) => e.getAttribute("src")));
  expect(scripts.filter((s) => /^\/assets\/client-.*\.js$/.test(s ?? ""))).toEqual([]);
  expect(scripts.filter((s) => /^\/assets\/islands-client-.*\.js$/.test(s ?? ""))).toHaveLength(1);
  expect(await page.evaluate(() => "__PROPS__" in window)).toBe(false);

  const island = page.locator(".frame-bar [data-borgo-island]");
  await expect(island.locator("[data-testid=count]")).toHaveText("2");
  await hydrated(island.locator("button"));
  await island.locator("button").click();
  await expect(island.locator("[data-testid=count]")).toHaveText("3");
  expect(errors).toEqual([]);
});

// and the other side: a zero-js page that renders no island ships no script
test("a zero-js page that renders no island ships no javascript", async ({ page }) => {
  await page.goto("/about");
  const scripts = await page.$$eval("script[src]", (els) => els.map((e) => e.getAttribute("src")));
  expect(scripts.filter((s) => /^\/assets\/(islands-)?client-.*\.js$/.test(s ?? ""))).toEqual([]);
});
