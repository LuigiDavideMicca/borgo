import { expect, test, type Page } from "@playwright/test";
import { hold, hydrated } from "./page";

// Before 1.4 a cold load fetched the document, then the entry, then what the
// entry imports, and only once the runtime had run did import() ask for the
// page's chunk. The document now names those chunks in modulepreload links,
// and the browser fetches them beside the entry. Seen here with no script
// answered at all: what is asked for then waits for none of them. Against the
// same document with its links taken out, which is the document 1.3 sent.
const open = async (page: Page, strip: boolean) => {
  const scripts = await hold(page, "**/assets/*.js");
  const asked: string[] = [];
  page.on("request", (request) => /\/assets\/[^/]+\.js$/.test(new URL(request.url()).pathname) && asked.push(new URL(request.url()).pathname));
  if (strip) {
    await page.route("**/", async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const res = await route.fetch();
      const body = (await res.text()).replace(/<link rel="modulepreload"[^>]*>/g, "");
      await route.fulfill({ response: res, body, headers: { ...res.headers(), "content-length": String(Buffer.byteLength(body)) } });
    });
  }
  await page.goto("/", { waitUntil: "commit" });
  await scripts.asked;
  return { asked, scripts };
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

  const entry = /<script(?=[^>]* type="module")[^>]* src="(\/assets\/[^"]+\.js)"/.exec(html)![1]!;
  for (const strip of [false, true]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const { asked, scripts } = await open(page, strip);
    if (!strip) await expect.poll(() => links.filter((url) => !asked.includes(url!)), { message: "named, and not asked for beside the entry" }).toEqual([]);
    else {
      await expect.poll(() => asked).toContain(entry);
      await page.waitForTimeout(500);
      expect(asked, "without the links only the entry is asked for").toEqual([entry]);
    }
    // and with the scripts answered the page is live, either way
    await scripts.go();
    await hydrated(page);
    for (const url of links) expect(asked).toContain(url);
    await context.close();
  }
});

test("a page with hydrate = false names no script to preload", async ({ request }) => {
  const html = await (await request.get("/about")).text();
  expect(html).not.toContain("modulepreload");
});
