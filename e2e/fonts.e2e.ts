import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const fontsDir = join(process.cwd(), "examples", "tasks", "fonts");

const headOf = async (request: { get: (url: string) => Promise<{ text: () => Promise<string> }> }, path = "/") => {
  const html = await (await request.get(path)).text();
  return html.slice(0, html.indexOf("</head>"));
};

test("every document preloads the font marked preload, and links the fonts stylesheet", async ({ request }) => {
  for (const path of ["/", "/about", "/islands", "/no-such-page"]) {
    const head = await headOf(request, path);
    const preloads = [...head.matchAll(/<link rel="preload"[^>]*>/g)].map((m) => m[0]);
    expect(preloads, path).toEqual([
      expect.stringMatching(/^<link rel="preload" href="\/assets\/inter-latin-400-normal-[a-z0-9]{8}\.woff2" as="font" type="font\/woff2" crossorigin>$/),
    ]);
    expect(head, path).toMatch(/<link rel="stylesheet" href="\/assets\/fonts-[a-z0-9]{8}\.css">/);
  }
});

test("a font is served from the app, immutable, as font/woff2, byte for byte the app's file", async ({ request }) => {
  const head = await headOf(request);
  const css = (await (await request.get(head.match(/href="(\/assets\/fonts-[^"]+)"/)![1]!)).text());
  for (const [weight, file] of [["400", "inter-latin-400-normal.woff2"], ["700", "inter-latin-700-normal.woff2"]]) {
    const url = css.match(new RegExp(`font-weight:${weight};[^}]*url\\((/assets/[^)]+)\\)`))?.[1];
    expect(url, weight).toBeTruthy();
    const res = await request.get(url!);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("font/woff2");
    expect(res.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(Buffer.from(await res.body()).equals(readFileSync(join(fontsDir, file)))).toBe(true);
  }
});

test("the page renders in the font, under the csp, without a request off the origin", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const elsewhere: string[] = [];
  const fontRequests: string[] = [];
  page.on("request", (req) => {
    if (!req.url().startsWith(origin) && !req.url().startsWith("data:")) elsewhere.push(req.url());
    if (req.resourceType() === "font" || req.url().endsWith(".woff2")) fontRequests.push(req.url());
  });
  const violations: string[] = [];
  await page.exposeFunction("borgoViolation", (v: string) => violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { borgoViolation: (v: string) => void }).borgoViolation(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  const res = await page.goto("/");
  expect(res!.headers()["content-security-policy"]).toContain("font-src 'self'");
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check("16px Inter"))).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toBe("Inter, \"Inter Fallback\", system-ui, sans-serif");
  // the preload is the download the font uses: one request, not two
  expect(fontRequests.filter((u) => u.includes("inter-latin-400-normal"))).toHaveLength(1);
  expect(elsewhere).toEqual([]);
  expect(violations).toEqual([]);
});

// The fallback face is fitted to the font: a line set in it is as wide and as
// tall as the same line in the font, where the plain system face is not
test("the fitted fallback takes the font's room, so the swap moves nothing", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const box = await page.evaluate(() => {
    const text = "The quick brown fox jumps over the lazy dog, and then it naps in the sun for a while.";
    const measure = (family: string) => {
      const p = document.createElement("p");
      p.style.cssText = `font-family:${family};font-size:20px;line-height:normal;width:320px;margin:0;position:absolute;top:0;left:0`;
      p.textContent = text;
      const span = document.createElement("span");
      span.style.cssText = `font-family:${family};font-size:20px;white-space:nowrap;position:absolute;top:0;left:0`;
      span.textContent = text;
      document.body.append(p, span);
      const out = { height: p.getBoundingClientRect().height, width: span.getBoundingClientRect().width };
      p.remove();
      span.remove();
      return out;
    };
    return { font: measure("Inter"), fitted: measure("'Inter Fallback'"), plain: measure("Arial, 'Liberation Sans', Arimo") };
  });
  const off = (a: number, b: number) => Math.abs(a - b) / b;
  expect(off(box.fitted.width, box.font.width)).toBeLessThan(0.03);
  expect(Math.abs(box.fitted.height - box.font.height)).toBeLessThanOrEqual(1);
  // the fitting is what closed the gap: the face it was made from is further off
  expect(off(box.plain.width, box.font.width)).toBeGreaterThan(off(box.fitted.width, box.font.width));
  expect(Math.abs(box.plain.height - box.font.height)).toBeGreaterThan(1);
});

test("a font that arrives late moves nothing when it swaps in", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\.woff2$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/about", { waitUntil: "domcontentloaded" });
  // every box of text on the page, where it sits and how big it is
  const boxes = () =>
    page.evaluate(() => ({
      fonts: document.fonts.check("16px Inter"),
      rects: [...document.querySelectorAll("h1, h2, p, li, nav a, button")].map((el) => {
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      }),
      // text that sets its own width: the block elements take their container's
      inline: [...document.querySelectorAll("nav a, button, h1 > span, a.brand")].map((el) => el.getBoundingClientRect().width),
    }));
  // the page ships no script, so domcontentloaded does not wait for the
  // stylesheet of the fonts: asked before it arrived, document.fonts knows no
  // Inter and check() answers true, "nothing to load" - seen on a loaded
  // machine. The face is declared first, its file still held
  await page.waitForFunction(() => [...document.fonts].some((face) => face.family.replaceAll('"', "") === "Inter"));
  const before = await boxes();
  expect(before.fonts).toBe(false);
  expect(before.rects.length).toBeGreaterThan(5);
  release();
  await page.waitForFunction(() => document.fonts.check("16px Inter"));
  await page.evaluate(() => document.fonts.ready);
  const after = await boxes();
  const most = (k: number) => Math.max(...before.rects.map((r, i) => Math.abs(r[k]! - after.rects[i]![k]!)));
  // vertical: what a reader sees jump
  expect(most(1)).toBeLessThanOrEqual(1);
  expect(most(3)).toBeLessThanOrEqual(1);
  // horizontal: the run of text the swap pushes along its line, all of it at once. One short
  // word measured alone is up to 6% off on linux, where the fitted face is Liberation Sans
  const width = (widths: number[]) => widths.reduce((sum, w) => sum + w, 0);
  expect(Math.abs(width(after.inline) - width(before.inline)) / width(before.inline)).toBeLessThan(0.04);
});
