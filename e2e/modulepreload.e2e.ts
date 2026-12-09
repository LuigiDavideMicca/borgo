import { expect, test, type Page } from "@playwright/test";

// Before 1.4 a cold load fetched the document, then the entry, then what the
// entry imports, and only once the runtime had run did import() ask for the
// page's chunk. The document now names those chunks in modulepreload links,
// and the browser fetches them beside the entry. Measured here with every
// script answered 150 ms late, as on a slow link: when the page's chunk has
// arrived, against the same document with its links taken out, which is the
// document 1.3 sent.
const LATE = 150;

// when the last of the scripts the page needs to hydrate had arrived, in ms
// from the start of the navigation
const neededArrived = async (page: Page, needed: string[], strip: boolean) => {
  await page.route("**/assets/*.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, LATE));
    await route.continue();
  });
  if (strip) {
    await page.route("**/", async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const res = await route.fetch();
      const body = (await res.text()).replace(/<link rel="modulepreload"[^>]*>/g, "");
      await route.fulfill({ response: res, body, headers: { ...res.headers(), "content-length": String(Buffer.byteLength(body)) } });
    });
  }
  await page.goto("/");
  const arrived = () =>
    page.evaluate((urls) => {
      const ends = urls.map((url) => {
        const entry = performance.getEntriesByName(new URL(url, location.href).href)[0] as PerformanceResourceTiming | undefined;
        return entry && entry.responseEnd > 0 ? entry.responseEnd : null;
      });
      return ends.every((end) => end !== null) ? Math.max(...(ends as number[])) : null;
    }, needed);
  await expect.poll(arrived, { timeout: 15_000 }).not.toBeNull();
  return (await arrived())!;
};

test("the page's chunks are fetched beside the entry, not after it", async ({ browser, request }) => {
  const html = await (await request.get("/")).text();
  const links = [...html.matchAll(/<link rel="modulepreload" href="(\/assets\/[^"]+\.js)"[^>]*>/g)].map((m) => m[1]);
  expect(links.length).toBeGreaterThan(0);
  // every one is served, and pinned like the rest of the build
  for (const url of links) {
    const res = await request.get(url);
    expect(`${url} ${res.status()} ${res.headers()["cache-control"]}`).toBe(`${url} 200 public, max-age=31536000, immutable`);
  }

  const times: Record<string, number[]> = { "with the links": [], "without them (1.3)": [] };
  for (let i = 0; i < 3; i++) {
    for (const [name, strip] of [["with the links", false], ["without them (1.3)", true]] as const) {
      const context = await browser.newContext();
      const page = await context.newPage();
      times[name].push(await neededArrived(page, links, strip));
      await context.close();
    }
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[1];
  console.log(`the page's scripts arrived, ${LATE} ms per script: ${Object.entries(times).map(([k, v]) => `${k} ${median(v).toFixed(0)} ms`).join(", ")}`);
  // one round trip of the scripts saved at least
  expect(median(times["with the links"])).toBeLessThan(median(times["without them (1.3)"]) - LATE / 2);
});

test("a page with hydrate = false names no script to preload", async ({ request }) => {
  const html = await (await request.get("/about")).text();
  expect(html).not.toContain("modulepreload");
});
