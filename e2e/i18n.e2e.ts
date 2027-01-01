import { expect, test } from "@playwright/test";
import { hydrated } from "./page";

// examples/tasks/i18n.ts names en and it; the pages under pages/[lang]/
// answer at their translated addresses through the go front and the render
// service together

test("a localized page answers at its address in each language, and nowhere else", async ({ request }) => {
  for (const [path, status] of [
    ["/en/about", 200],
    ["/it/chi-siamo", 200],
    ["/it/about", 404],
    ["/fr/about", 404],
    ["/it/nothing-here", 404],
  ] as const) {
    expect((await request.get(path)).status(), path).toBe(status);
  }
});

test("the document says its language and its alternates", async ({ request }) => {
  const html = await (await request.get("/it/chi-siamo")).text();
  expect(html).toContain('<html lang="it">');
  expect(html).toContain('<link rel="alternate" hreflang="en" href="https://example.com/en/about"');
  expect(html).toContain('<link rel="alternate" hreflang="x-default" href="https://example.com/en/about"');
  // the 404 under a language is in that language
  expect(await (await request.get("/it/nothing-here")).text()).toContain('<html lang="it">');
});

test("a catch-all page receives its segments, and keeps one copy per address", async ({ request }) => {
  const first = await request.get("/it/guida/install/go");
  expect(await first.text()).toContain('<p class="path">install / go</p>');
  const second = await request.get("/it/guida/install/go");
  expect(second.headers()["x-borgo-cache"]).toBe("hit");
  const other = await request.get("/en/guide/install");
  expect(await other.text()).toContain('<p class="segments">1</p>');
  // an encoded slash is not a segment boundary a page can be handed
  expect((await request.get("/en/guide/a%2Fb")).status()).toBe(400);
});

test("switching language is a client navigation, and the head follows", async ({ page }) => {
  await page.goto("/en");
  await expect(page.locator("h1")).toHaveText("Welcome");
  await hydrated(page);
  await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));
  await page.locator("a.switch").click();
  await expect(page).toHaveURL(/\/it$/);
  await expect(page.locator("h1")).toHaveText("Benvenuti");
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await expect(page).toHaveTitle("Benvenuti · borgo tasks");
  await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute("href", "https://example.com/en");
  // the same document: nothing was reloaded
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);

  await page.locator("a.guide").click();
  await expect(page).toHaveURL(/\/it\/guida\/install\/go$/);
  await expect(page.locator("p.path")).toHaveText("install / go");
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
});

test("an island on a page without a bundle is told the language", async ({ page }) => {
  await page.goto("/it/chi-siamo");
  await expect(page.locator(".language-badge")).toHaveText("it");
  await expect(page.locator(".language-badge")).toHaveAttribute("data-alternates", "3");
});

test("the messages are the page's language, in the document and nothing more", async ({ request }) => {
  const html = await (await request.get("/it")).text();
  expect(html).toContain("<p class=\"hello\">Ciao <!-- -->Ada<!-- -->, <em>bentornato</em>.</p>");
  expect(html).toContain("Ancora nessun compito");
  expect(html).toContain("<title>Benvenuti · borgo tasks</title>");
  // nonced like every script of the document
  const csp = (await request.get("/it")).headers()["content-security-policy"] ?? "";
  expect(csp).toContain("'nonce-");
  expect(html).toMatch(/<script type="application\/json" id="borgo-i18n" nonce="[^"]+">/);
  const sent = /<script type="application\/json" id="borgo-i18n"[^>]*>([^<]*)<\/script>/.exec(html)?.[1] ?? "";
  expect(sent).toContain("Benvenuti");
  expect(sent).not.toContain("Welcome");
  // a page that names its namespaces ships those alone
  const guide = await (await request.get("/it/guida/a")).text();
  const narrowed = /id="borgo-i18n"[^>]*>([^<]*)</.exec(guide)?.[1] ?? "";
  expect(narrowed).toContain("Guida");
  expect(narrowed).not.toContain("Benvenuti");
  expect(guide).toContain("<title>Guida</title>");
});

test("a client navigation to another language brings its messages, and back needs none", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => r.url().includes("__borgo=props") && asked.push(r.url()));
  await page.goto("/en");
  await expect(page.locator("p.hello")).toHaveText("Hello Ada, welcome back.");
  await hydrated(page);
  await page.locator("a.switch").click();
  await expect(page.locator("p.hello")).toHaveText("Ciao Ada, bentornato.");
  await expect(page.locator("p.hello em")).toHaveText("bentornato");
  await expect(page.locator("p.count")).toHaveText("Ancora nessun compito");
  await page.locator("a.switch").click();
  await expect(page.locator("p.hello")).toHaveText("Hello Ada, welcome back.");
  await expect(page).toHaveTitle("Welcome · borgo tasks");
  expect(asked.every((url) => url.includes("__borgo_i18n="))).toBe(true);
});

test("an island reads the messages of a page that ships no bundle", async ({ page }) => {
  await page.goto("/it/chi-siamo");
  await expect(page.locator(".language-badge")).toHaveAttribute("data-steps", "Scrivi,Costruisci,Pubblica");
});
