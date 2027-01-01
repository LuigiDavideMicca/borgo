// A navigation by data from end to end (docs/design/navigation-format.md, step 2): an app is built and served as it is
// deployed, a document of its is opened, and the answer to a navigation is asked of the same address as the page's
// document, by the file the document names. What it draws is what the document of that address shows, under the
// policy the front sends. Nothing in the page asks by itself: the router is a later step.
// BORGO_E2E_SERVED=<folder> compares the pages of an app already built with BORGO_ENGINE=2 and BORGO_NAVIGATION=1;
// BORGO_E2E_SERVED_FROM and BORGO_E2E_SERVED_PATHS say where the tab starts and what is asked for, and BORGO_E2E_SERVED_LIVE
// what of a page is another at every look at it.
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { read } from "../packages/borgo/test/navigation-client/read";

const program = fileURLToPath(new URL("../packages/borgo/test/navigation-client/served.ts", import.meta.url));
const given = process.env.BORGO_E2E_SERVED;
const FROM = process.env.BORGO_E2E_SERVED_FROM ?? "/live";
let server: ChildProcess | undefined;
let app: { base: string; build: string; islands?: string; pages: string[] };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  server = spawn("bun", [program, ...(given ? [given] : [])], { env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1" }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  app = await new Promise((resolve, reject) => {
    let out = "";
    server!.stdout!.on("data", (d: Buffer) => {
      const said = /^SERVED (.*)$/m.exec((out += d.toString()));
      if (said) resolve(JSON.parse(said[1]!));
    });
    server!.once("exit", (code) => reject(new Error(`the app was not served (${code}):\n${out}`)));
  });
});
test.afterAll(async () => {
  test.setTimeout(240_000);
  if (!server || server.exitCode !== null) return;
  const gone = new Promise((done) => server!.once("exit", done));
  server.stdin!.end();
  await gone;
});

const nothing = (page: Page) => {
  const said: string[] = [];
  page.on("pageerror", (error) => said.push(String(error)));
  // (a page that is a 404 is one, and the browser says so)
  page.on("console", (one) => /error|warning/.test(one.type()) && !/Failed to load resource/.test(one.text()) && said.push(one.text()));
  return said;
};
const now = (page: Page) => page.evaluate(`(${read.toString()})(document.getElementById("root") ?? document.body)`) as Promise<string>;
// what is shown, once it is the same for a while: parts arrive, client components start
async function settled(page: Page) {
  let last = "";
  for (let same = 0, i = 0; same < 3 && i < 100; i++) {
    const seen = await now(page);
    same = seen === last ? same + 1 : 0;
    last = seen;
    await page.waitForTimeout(25);
  }
  return last;
}
// (a token is written another way each time it is written)
const LIVE = new RegExp(process.env.BORGO_E2E_SERVED_LIVE ?? "(?!)", "g");
const alike = (page: string) => page.replace(LIVE, "").replace(/(__borgo_csrf\\?",[^\]]*?value=)[^\]]*\],"[^"]*"/, "$1");
type Asked = { status: number; type: string | null; said: string[]; head: unknown };
// the tab: what the router will be, with the names the document gives it and nothing the harness knows
const ask = (page: Page, path: string) =>
  page.evaluate(async ([path, islands, csp]) => {
    // (kept from the first time: the script stands at the end of the page, and goes with it)
    const kept = self as unknown as { entry?: HTMLScriptElement };
    const entry = (kept.entry ??= document.querySelector<HTMLScriptElement>('script[src*="/b-"]')!);
    const [build, file] = (self as unknown as { __BORGO_NAV__: string[] }).__BORGO_NAV__;
    const [client, { nav }] = await Promise.all([import(new URL(file!, entry.src).href), import(entry.src)]);
    const at = new URL(path, location.href);
    at.searchParams.set("__borgo", "nav");
    at.searchParams.set("__borgo_build", build!);
    const res = await fetch(at, { headers: { "X-Borgo-Nav": "1" }, credentials: "same-origin" });
    const out = { status: res.status, type: res.headers.get("content-type"), said: [] as string[], head: null as unknown };
    if (!out.type!.startsWith("application/x-borgo-nav")) return out;
    // (the head and the language of the page are where a component reads them before the page is drawn: the router's part,
    // from the first line. An island asks for its language as it starts, and for the other ones of the page)
    const [body, copy] = res.body!.tee();
    const line = new TextDecoder().decode((await copy.getReader().read()).value).split("\n")[0]!;
    const { i18n, head } = JSON.parse(line)[5] ?? {};
    document.querySelectorAll("head > [data-borgo-head]").forEach((one) => one.remove());
    for (const link of head?.links ?? []) {
      const one = document.createElement("link");
      for (const [name, value] of Object.entries({ ...link, "data-borgo-head": "" })) one.setAttribute(name, value as string);
      document.head.append(one);
    }
    document.getElementById("borgo-i18n")?.remove();
    if (i18n) document.body.append(Object.assign(document.createElement("script"), { type: "application/json", id: "borgo-i18n", textContent: JSON.stringify(i18n) }));
    await client.navigate(nav[2](), body, {
      build,
      islands,
      csp,
      held: new Map(),
      csrf: () => /(?:^|; )(?:__Host-)?borgo_csrf=([^;]+)/.exec(document.cookie)?.[1] ?? "",
      load: (why: string, page: boolean, error?: Error) => out.said.push(`load ${why} ${page}${error ? ` ${error.stack}` : ""}`),
      go: (to: string) => out.said.push(`go ${to}`),
      shown: (head: unknown) => (out.head = head),
    });
    return out;
  }, [path, app.islands, path === "/head" ? "img-src https://img.test" : undefined] as const) as Promise<Asked>;

test("what an answer draws is the page its document shows, for every page of an app", async ({ browser, baseURL: _ }) => {
  test.setTimeout(240_000);
  const paths = process.env.BORGO_E2E_SERVED_PATHS?.split(" ").filter(Boolean) ?? [
    ...new Set(app.pages.filter((file) => !/_layout|_500|\(@/.test(file)).map((file) => file.slice(5, -4).replace(/\/index$/, "").replace(/\[\w+\]/g, "7").replace(/\/\([\w]+\)/g, "").replace("_404", "no/such/page"))),
  ].map((path) => path || "/").filter((path) => !/^\/(k\/|plain$|s\/(?:away|script|file)$|.*csv)/.test(path)); // (rendered with a number of their own, on another site, or no page)
  const context = await browser.newContext({ baseURL: app.base });
  if (!given) {
    await context.request.post("/api/login/ada");
    await context.addCookies([{ name: "user", value: "ada", url: app.base }]);
  }
  const [document, tab] = [await context.newPage(), await context.newPage()];
  const errors = [nothing(document), nothing(tab)];
  const wrong: unknown[] = [];
  const drawn: string[] = [];
  const left: string[] = [];
  await tab.goto(FROM, { waitUntil: "load" });
  await settled(tab);
  for (const path of paths) {
    const res = await document.goto(path, { waitUntil: "load" });
    let whole = await settled(document);
    const title = await document.title();
    const before = await now(tab);
    const got = await ask(tab, path);
    const moved = new URL(document.url()).pathname + new URL(document.url()).search + new URL(document.url()).hash;
    if (got.said.length) {
      left.push(`${path}: ${got.said}`);
      // (sent where the document went, or told to load it; and what is shown is what was)
      const goes = got.said[0]!.startsWith("go ") ? got.said[0] === `go ${moved}` : /^load (hydrate|entry|error|csp) false(?: |$)/.test(got.said[0]!);
      if (!goes || (await now(tab)) !== before) wrong.push([path, got, moved]);
      continue;
    }
    // (React shows a part of a client component's own at most every 300 ms)
    let shown = await settled(tab);
    for (let i = 0; i < 400 && alike(shown) !== alike(whole); i++) await tab.waitForTimeout(25), ([shown, whole] = [await now(tab), await now(document)]);
    if (got.status !== res!.status() || alike(shown) !== alike(whole)) {
      const at = [...whole].findIndex((c, i) => c !== shown[i]);
      wrong.push([path, got.status, got.said, res!.status(), whole.slice(Math.max(0, at - 80), at + 200), shown.slice(Math.max(0, at - 80), at + 200)]);
    } else drawn.push(path);
    const said = (got.head as { head?: { title?: string } } | null)?.head?.title;
    if (said !== undefined && said !== title) wrong.push([path, "title", said, title]);
  }
  if (process.env.BORGO_E2E_SERVED_SAY) console.log(`${drawn.length} drawn: ${drawn.join(" ")}\n${left.length} left to a document:\n  ${left.join("\n  ")}`);
  expect(wrong).toEqual([]);
  expect(errors).toEqual([[], []]);
  // (the tab is the one that was opened: nothing loaded a document in it)
  expect(await tab.evaluate("performance.getEntriesByType('navigation').length + ' ' + location.pathname")).toBe(`1 ${FROM}`);
  if (!given) expect([drawn.length > 40, drawn.includes("/live"), drawn.includes("/no/such/page")]).toEqual([true, true, true]);
  await context.close();
});

test("a client component of an answer lives, with its server children and with the state of its own", async ({ page }) => {
  test.skip(!!given);
  const errors = nothing(page);
  await page.goto(`${app.base}/open/1`);
  // (a page with nothing hydrated names no file: from there a document is loaded)
  expect(await page.evaluate(() => "__BORGO_NAV__" in self)).toBe(false);
  await page.goto(`${app.base}/bounded`);
  expect((await ask(page, "/live")).said).toEqual([]);
  const counters = page.locator("button");
  await expect(counters).toHaveText(["count 3 of the server", "count 7 "]);
  await counters.nth(1).click();
  await counters.nth(1).click();
  await counters.nth(0).click();
  await expect(counters).toHaveText(["count 4 of the server", "count 9 "]);
  // ...and the page after it is drawn over it
  expect((await ask(page, "/server")).said).toEqual([]);
  await expect(page.locator("main")).toHaveText("servernot for you");
  await expect(counters).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a form of an answer has the token of its visitor, and its post is taken", async ({ page }) => {
  test.skip(!!given);
  await page.goto(`${app.base}/form`);
  await page.goto(`${app.base}/live`);
  const token = await page.evaluate("document.cookie");
  const got = await ask(page, "/form");
  if (!/borgo_csrf/.test(String(token))) return expect(got.said[0]).toMatch(/^load csrf false/);
  expect(got.said).toEqual([]);
  expect(String(token)).toContain(await page.locator("input[name=__borgo_csrf]").inputValue());
  // (the address is the router's to change, and a form with no action posts to it)
  await page.evaluate("history.replaceState(null, '', '/form')");
  await page.locator("input[name=q]").fill("said");
  await page.locator("form button").click();
  await expect(page.locator("form i")).toHaveText("said");
});

test("a page of another site neither reads an answer nor has one made", async ({ page, browserName }) => {
  test.skip(!!given || browserName !== "chromium");
  // (the same machine under another name is another site to a browser)
  await page.goto(app.base.replace("127.0.0.1", "localhost") + "/live");
  const got = await page.evaluate(async (at) => {
    const tries: Record<string, unknown> = {};
    const say = (name: string, of: Promise<Response>) => of.then(async (r) => void (tries[name] = [r.type, r.status, await r.text()]), () => void (tries[name] = "refused"));
    await say("with the header", fetch(at, { headers: { "X-Borgo-Nav": "1" }, credentials: "include" }));
    await say("without", fetch(at, { credentials: "include" }));
    await say("no-cors", fetch(at, { mode: "no-cors", credentials: "include" }));
    const script = document.createElement("script");
    tries.script = await new Promise((done) => ((script.onload = () => done("ran")), (script.onerror = () => done("refused")), (script.src = at), document.head.append(script)));
    return tries;
  }, `${app.base}/live?__borgo=nav&__borgo_build=${app.build}`);
  expect(got).toEqual({ "with the header": "refused", without: "refused", "no-cors": "refused", script: "refused" });
});
