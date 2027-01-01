import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/i18n-detect: a site shaped like luigimicca.com, the Next.js
// site being ported - every address carries its language, and one that does
// not is sent to it by i18n.ts's detect, in place of Next's proxy.ts; the old
// /opengraph-image addresses are sent to the cards; the Cal.com embed loads
// under the nonce-only script-src. Copied into examples/tasks like i18n-never
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const base = "http://127.0.0.1:3484";
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-i18n-detect-"));
  cpSync(join(repo, "e2e", "fixtures", "i18n-detect"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-i18n-detect-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: "3484",
      API_PORT: "3985",
      SESSION_SECRET: "i18n-detect-e2e-secret-0123456789abcdef",
      // the country a CDN in front states, believed from loopback alone
      BORGO_COUNTRY_HEADER: "CF-IPCountry",
      BORGO_TRUSTED_PROXIES: "127.0.0.1/32",
    },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/en/about")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the i18n-detect app never answered");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
  await remove(dir);
});

const sent = async (path: string, headers: Record<string, string> = {}) => {
  const res = await fetch(base + path, { headers, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), res };
};

test("an address with no language goes to the same page in the visitor's: cookie, then country, then browser, then default", async () => {
  expect(await sent("/")).toMatchObject({ status: 307, location: "/en" });
  expect(await sent("/", { "Accept-Language": "it-IT,it;q=0.9" })).toMatchObject({ location: "/it" });
  expect(await sent("/about", { "CF-IPCountry": "MX", "Accept-Language": "it" })).toMatchObject({ location: "/es/sobre-mi" });
  expect(await sent("/about", { Cookie: "NEXT_LOCALE=it", "CF-IPCountry": "MX" })).toMatchObject({ location: "/it/chi-sono" });
  // a cookie that names no language is skipped, as proxy.ts skipped it
  expect(await sent("/about", { Cookie: "NEXT_LOCALE=zz", "CF-IPCountry": "IT" })).toMatchObject({ location: "/it/chi-sono" });
  // an address of another language, its prefix left off, is the same page
  expect(await sent("/chi-sono")).toMatchObject({ location: "/en/about" });
  expect(await sent("/work/ferry-ticketing", { "Accept-Language": "es" })).toMatchObject({ location: "/es/proyectos/ferry-ticketing" });
  // the query goes along
  expect(await sent("/contact?ref=card", { "Accept-Language": "it" })).toMatchObject({ location: "/it/contatti?ref=card" });
});

test("the answer is private, says what it varies on, and sets no cookie", async () => {
  const { res } = await sent("/about", { "Accept-Language": "es" });
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("vary") ?? "").toContain("Cookie");
  expect(res.headers.get("vary") ?? "").toContain("Accept-Language");
  expect(res.headers.get("set-cookie")).toBeNull();
  // an address in a language is never sent anywhere
  expect((await sent("/en/about", { Cookie: "NEXT_LOCALE=it" })).status).toBe(200);
});

test("a crawler with nothing to go by reaches a page in one hop, and never loops", async () => {
  const bot = { "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" };
  for (const path of ["/", "/about", "/chi-sono", "/contact", "/work/x", "/nothing-here", "/a/b/c"]) {
    const first = await sent(path, bot);
    expect(first.status).toBe(307);
    const second = await sent(first.location!, bot);
    // a page, or the catch-all's 404 in the language: no second redirect
    expect([200, 404]).toContain(second.status);
  }
});

test("the alternates of a page are every language's address, x-default the one with none, as next-intl wrote them", async () => {
  const html = await (await fetch(base + "/it/chi-sono")).text();
  expect(html).toContain('<link rel="alternate" hreflang="en" href="https://luigimicca.test/en/about"');
  expect(html).toContain('<link rel="alternate" hreflang="es" href="https://luigimicca.test/es/sobre-mi"');
  expect(html).toContain('<link rel="alternate" hreflang="it" href="https://luigimicca.test/it/chi-sono"');
  expect(html).toContain('<link rel="alternate" hreflang="x-default" href="https://luigimicca.test/about"');
  expect(await (await fetch(base + "/es")).text()).toContain('<link rel="alternate" hreflang="x-default" href="https://luigimicca.test/"');
});

test("the switcher writes the cookie, and the next address with no language follows it", async ({ page, context }) => {
  await page.goto(base + "/en/about");
  expect((await context.cookies()).find((c) => c.name === "NEXT_LOCALE")).toBeUndefined();
  await hydrated(page);
  await page.locator("#to-es").click();
  await expect(page.locator("#about")).toHaveText("Sobre mí");
  expect((await context.cookies()).find((c) => c.name === "NEXT_LOCALE")?.value).toBe("es");
  await page.goto(base + "/about");
  await expect(page).toHaveURL(base + "/es/sobre-mi");
});

test("Next's card addresses go to borgo's cards, without the hash in the query", async () => {
  const work = await sent("/es/proyectos/ferry-ticketing/opengraph-image?4f2a9c1b");
  expect(work).toMatchObject({ status: 301, location: "/og/es/proyectos/ferry-ticketing.png" });
  const png = await fetch(base + work.location!);
  expect(png.status).toBe(200);
  expect(png.headers.get("content-type")).toBe("image/png");
  expect(await sent("/it/opengraph-image?abc")).toMatchObject({ status: 301, location: "/og/it.png" });
  expect((await fetch(base + "/og/it.png")).status).toBe(200);
  expect(await sent("/opengraph-image")).toMatchObject({ status: 301, location: "/og/en.png" });
});

test("the Cal.com embed loads under the nonce-only script-src, and nothing is refused", async ({ page }) => {
  const violations: string[] = [];
  await page.exposeFunction("borgoViolation", (v: string) => violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { borgoViolation: (v: string) => void }).borgoViolation(`${e.violatedDirective} ${e.blockedURI}`));
  });
  // Cal's embed, as it behaves: it writes a stylesheet into the head, a
  // markdown data block, and the booking frame; the frame is cal.eu's
  await page.route("https://app.cal.com/embed/embed.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `(() => {
        document.head.appendChild(document.createElement("style")).innerHTML = "#cal{min-height:10px}";
        const md = document.createElement("script"); md.type = "text/markdown"; md.textContent = "# Cal.com booking instructions"; document.body.appendChild(md);
        const frame = document.createElement("iframe"); frame.id = "cal-frame"; frame.src = "https://cal.eu/luigi/intro?embed=1";
        document.getElementById("cal").appendChild(frame);
        window.Cal.ready = true;
      })();`,
    }),
  );
  await page.route("https://cal.eu/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><p id=booking>booking</p>" }));
  const res = await page.goto(base + "/en/contact");
  const policy = res!.headers()["content-security-policy"] ?? "";
  expect(policy).toMatch(/script-src [^;]*'nonce-[^']+'[^;]*https:\/\/app\.cal\.com/);
  expect(policy).not.toContain("'unsafe-inline' https://app.cal.com");
  expect(policy).not.toContain("strict-dynamic");
  await expect(page.locator("#started")).toHaveText("started");
  await expect(page.frameLocator("#cal-frame").locator("#booking")).toHaveText("booking");
  expect(await page.evaluate(() => (window as unknown as { Cal: { ready?: boolean } }).Cal.ready)).toBe(true);
  expect(violations).toEqual([]);
});
