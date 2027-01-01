import { expect, test } from "@playwright/test";

const IMMUTABLE = "public, max-age=31536000, immutable";

test("a page's image is a <picture> of avif, webp and jpeg, every file served immutable under its own type", async ({ request }) => {
  const html = await (await request.get("/gallery")).text();
  const picture = html.match(/<picture>.*?<\/picture>/)![0];
  const types = [...picture.matchAll(/<source type="([^"]+)"/g)].map((m) => m[1]);
  expect(types).toEqual(["image/avif", "image/webp"]);
  const urls = new Set([...picture.matchAll(/(\/assets\/[a-z0-9-]+\.(avif|webp|jpg))/g)].map((m) => m[1]!));
  expect(urls.size).toBeGreaterThan(20);
  const want: Record<string, string> = { avif: "image/avif", webp: "image/webp", jpg: "image/jpeg" };
  for (const url of urls) {
    const res = await request.get(url);
    expect(res.status(), url).toBe(200);
    expect(res.headers()["content-type"], url).toBe(want[url.split(".").pop()!]);
    expect(res.headers()["cache-control"], url).toBe(IMMUTABLE);
    expect(res.headers()["x-content-type-options"], url).toBe("nosniff");
  }
});

test("a page that ships no javascript renders its image all the same", async ({ request }) => {
  const html = await (await request.get("/about")).text();
  expect(html).toMatch(/<picture><source type="image\/avif" srcSet="\/assets\/mark-64-[a-z0-9]{8}\.avif 1x, \/assets\/mark-128-[a-z0-9]{8}\.avif 2x"\/>/);
  expect(html).toMatch(/<img alt="borgo&#x27;s mark" loading="lazy" decoding="async" width="64" height="64" srcSet="[^"]+" src="\/assets\/mark-64-[a-z0-9]{8}\.png" style="aspect-ratio:64 \/ 64"\/>/);
});

test("the priority image is preloaded and fetched first, the others wait for the scroll", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (req) => {
    if (/\/assets\/(harbour|mark)-/.test(req.url())) asked.push(new URL(req.url()).pathname);
  });
  const errors: string[] = [];
  // the layout asks the api who is signed in, and a 401 there is the answer, not a fault
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  const violations: string[] = [];
  await page.exposeFunction("borgoViolation", (v: string) => violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { borgoViolation: (v: string) => void }).borgoViolation(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  await page.setViewportSize({ width: 800, height: 700 });
  const res = await page.goto("/gallery");
  expect(res!.headers()["content-security-policy"]).toContain("img-src 'self' data:");
  const preload = page.locator('link[rel="preload"][as="image"][type="image/avif"]');
  await expect(preload).toHaveCount(1);
  expect(await preload.getAttribute("fetchpriority")).toBe("high");

  const hero = page.locator("img.hero");
  await expect(hero).toHaveAttribute("loading", "eager");
  await expect(hero).toHaveAttribute("fetchpriority", "high");
  await expect.poll(() => hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  // chromium takes avif, so the first source wins; 42rem at dpr 1 is the 828 file
  const current = await hero.evaluate((img: HTMLImageElement) => img.currentSrc);
  expect(current).toMatch(/\/assets\/harbour-828-[a-z0-9]{8}\.avif$/);
  // one download for the preload and the image
  expect(asked.filter((u) => u.startsWith("/assets/harbour-828-"))).toHaveLength(1);

  const lazy = page.locator("#lazy");
  await expect(lazy).toHaveAttribute("loading", "lazy");
  await expect(lazy).toHaveAttribute("decoding", "async");
  await page.waitForLoadState("networkidle");
  expect(asked.some((u) => u.startsWith("/assets/harbour-384-"))).toBe(false);
  await lazy.scrollIntoViewIfNeeded();
  await expect.poll(() => lazy.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(await lazy.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(/\/assets\/harbour-384-[a-z0-9]{8}\.avif$/);

  expect(errors).toEqual([]);
  expect(violations).toEqual([]);
});

test("the box is reserved before a byte of the image arrives: nothing shifts", async ({ page }) => {
  // every image held back until the layout has been measured without it
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/(harbour|mark)-/, async (route) => {
    await held;
    await route.continue();
  });
  await page.addInitScript(() => {
    const w = window as unknown as { shifts: string[] };
    w.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as { value: number; sources?: { node?: Node | null }[] }[]) {
        const nodes = (entry.sources ?? []).map((s) => (s.node instanceof Element ? s.node.outerHTML.slice(0, 60) : String(s.node?.nodeName)));
        w.shifts.push(`${entry.value} ${nodes.join(" | ")}`);
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto("/gallery", { waitUntil: "domcontentloaded" });
  // the font's swap is the font's business (e2e/fonts.e2e.ts): only what the images do is counted
  // (nor is there a font to wait for before its stylesheet is there: the same file says so)
  await page.waitForFunction(() => [...document.fonts].some((face) => face.family.replaceAll('"', "") === "Inter"));
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const before = await page.evaluate(() => (window as unknown as { shifts: string[] }).shifts.length);
  const hero = page.locator("img.hero");
  const box = await hero.boundingBox();
  const below = await page.locator("main.gallery > p").boundingBox();
  // the width the stylesheet gives it, the height from width and height
  expect(box!.height).toBeCloseTo((box!.width * 1067) / 1600, 0);
  release();
  await expect.poll(() => hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await hero.boundingBox()).toEqual(box);
  expect(await page.locator("main.gallery > p").boundingBox()).toEqual(below);
  expect(await page.evaluate((n) => (window as unknown as { shifts: string[] }).shifts.slice(n), before)).toEqual([]);
});

test("a client navigation renders the same picture the server did", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
  });
  await page.goto("/");
  await page.locator('nav a[href="/gallery"]').click();
  await expect(page.locator("h1")).toHaveText("Gallery");
  const hero = page.locator("img.hero");
  await expect.poll(() => hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(await hero.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(/\.avif$/);
  expect(errors).toEqual([]);
});
