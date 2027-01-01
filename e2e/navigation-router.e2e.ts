// Going from page to page in an app of both kinds - by data and hydrated - served as it is deployed with
// BORGO_NAVIGATION=1 (docs/design/navigation-format.md, step 5): every way between two pages, forward and back, what is
// overtaken, what is left to the browser, and that no doubt ever becomes a loop.
// BORGO_E2E_ROUTER=<folder>: an app already built from the same files
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page, type Request } from "@playwright/test";
import { aheadOn, door, hold, hydrated } from "./page";

const program = fileURLToPath(new URL("../packages/borgo/test/navigation-client/served.ts", import.meta.url));
const given = process.env.BORGO_E2E_ROUTER;
// the parts that come later, and the loaders that take long, wait for what is done here
const late = door("router");
let server: ChildProcess | undefined;
let app: { base: string; build: string };

base.beforeAll(async () => {
  base.setTimeout(240_000);
  server = spawn("bun", [program, ...(given ? [given] : [])], { env: { ...process.env, BORGO_SERVED_APP: "router", NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_E2E_HOLD: late.file }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  app = await new Promise((resolve, reject) => {
    let out = "";
    server!.stdout!.on("data", (d: Buffer) => {
      const said = /^SERVED (.*)$/m.exec((out += d.toString()));
      if (said) resolve(JSON.parse(said[1]!));
    });
    server!.once("exit", (code) => reject(new Error(`the app was not served (${code}):\n${out}`)));
  });
});
base.afterAll(async () => {
  base.setTimeout(240_000);
  if (!server || server.exitCode !== null) return;
  const gone = new Promise((done) => server!.once("exit", done));
  server.stdin!.end();
  await gone;
});

// A tab: what it asked for, and what the page said that it should not have
class Tab {
  asked: { kind: "document" | "nav" | "props" | "view"; path: string; ahead: boolean }[] = [];
  wrong: string[] = [];
  why: string[] = [];
  // comes to a link, and its page has been asked for ahead
  ahead: ReturnType<typeof aheadOn>;
  constructor(readonly page: Page) {
    this.ahead = aheadOn(page);
    page.on("request", (request: Request) => {
      const url = new URL(request.url());
      if (url.origin !== app.base) return;
      const kind = request.resourceType() === "document" ? "document" : (url.searchParams.get("__borgo") as "nav" | "props" | "view" | null);
      if (!kind) return;
      // (why a document is loaded instead: told to the front, and asks for nothing)
      const why = request.headers()["x-borgo-nav"];
      if (why && why !== "1") return void this.why.push(why);
      const path = url.pathname + url.search.replace(/[?&]__borgo[^&]*/g, "").replace(/^&/, "?");
      this.asked.push({ kind, path, ahead: request.headers()["x-borgo-prefetch"] === "1" });
    });
    page.on("pageerror", (error) => this.wrong.push(String(error)));
    page.on("console", (one) => one.type() === "error" && !/Failed to load resource/.test(one.text()) && this.wrong.push(one.text()));
  }
  // opened as a document, with the router there. (`first`: as it is for a visitor. Otherwise as if every page had been
  // shown in it already, so that a click that comes from nowhere is by data)
  async open(path: string, first = false) {
    await this.page.goto(app.base + path, { waitUntil: "load" });
    if (await this.page.evaluate(() => !!(self as any).__BORGO_NAV__)) await this.page.waitForFunction(() => (self as any).__bt?.on);
    if (!first) await this.page.evaluate(() => void ((self as any).__bt && ((self as any).__bt.d = { has: () => true, add() {} })));
    // (the same document as long as this is here)
    await this.mark();
    this.asked = [];
  }
  mark = () => this.page.evaluate(() => void ((self as any).same = true));
  same = () => this.page.evaluate(() => (self as any).same === true);
  documents = () => this.asked.filter((one) => one.kind === "document").map((one) => one.path);
  data = (kind: "nav" | "props" = "nav") => this.asked.filter((one) => one.kind === kind).map((one) => one.path);
  // (dispatched, and not by the mouse: a mouse comes over a link first, and fetches ahead)
  click = (to: string, init: MouseEventInit = {}) => this.page.evaluate(([to, init]) => document.querySelector(`[data-to="${to}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...(init as object) })), [to, init] as const);
  shows = (name: string, options?: { timeout?: number }) => expect(this.page.locator("main[data-page]")).toHaveAttribute("data-page", name, options);
  at = (path: string) => expect.poll(() => this.page.evaluate(() => location.pathname + location.search + location.hash)).toBe(path);
  async goes(to: string, name: string) {
    await this.click(to);
    await this.shows(name);
  }
  count = (name: string, n: number) => expect(this.page.locator(`[data-counter="${name}"]`)).toContainText(`${name} ${n}`);
  // how often a page was asked for, in whatever way
  times = (path: string) => this.asked.filter((one) => one.path === path).length;
  press = (name: string) => this.clicks(`[data-counter="${name}"]`);
  ring = (name = "") => this.clicks(name ? `[data-bell="${name}"]` : "[data-bell]");
  private async clicks(what: string) {
    await hydrated(this.page.locator(what));
    await this.page.locator(what).click();
  }
  scroll = () => this.page.evaluate(() => Math.round(scrollY));
  focus = () => this.page.evaluate(() => document.activeElement?.tagName);
  said = () => this.page.evaluate(() => document.getElementById("borgo-announcer")?.textContent ?? null);
}
const test = base.extend<{ tab: Tab }>({
  tab: async ({ page }, use) => {
    const tab = new Tab(page);
    await use(tab);
    expect(tab.wrong).toEqual([]);
  },
});

test("a page by data is one the tab has shown, or that was come to before it was clicked: any other is a document", async ({ tab }) => {
  const { page } = tab;
  const over = (to: string) => page.evaluate((to) => document.querySelector(`[data-to="${to}"]`)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })), to);
  // clicked at once, and by the app's code: loaded, and once
  await tab.open("/", true);
  await tab.goes("/two", "two");
  expect([await tab.same(), tab.documents(), tab.data(), tab.why]).toEqual([false, ["/two"], [], ["cold"]]);
  await tab.open("/", true);
  // (clicked as the request ahead leaves: that is no head start)
  await page.evaluate(() => {
    const ask = self.fetch;
    self.fetch = ((...of: Parameters<typeof fetch>) => {
      if (new Headers(of[1]?.headers).has("X-Borgo-Prefetch")) queueMicrotask(() => document.querySelector<HTMLElement>('[data-to="/two"]')!.click());
      return ask(...of);
    }) as typeof fetch;
  });
  await over("/two");
  await tab.shows("two");
  expect([await tab.same(), tab.documents()]).toEqual([false, ["/two"]]);
  // come to: by data, and from then on without that
  await tab.open("/", true);
  await tab.ahead(page.locator('[data-to="/two"]'), () => over("/two"));
  await tab.goes("/two", "two");
  await tab.goes("/", "home");
  // (and says which templates it has, which do not come again)
  const again = page.waitForResponse(/two\?__borgo=nav/);
  await page.goBack();
  await tab.shows("two");
  const answer = await again, header = JSON.parse((await answer.text()).split("\n")[0]!)[5];
  expect([answer.request().headers()["x-borgo-tpl"]!.split(",").includes(header.tpl), header.t]).toEqual([true, undefined]);
  await tab.goes("/two?q=1", "two");
  expect([await tab.same(), tab.documents(), tab.data()]).toEqual([true, [], ["/two", "/", "/two", "/two?q=1"]]);
  tab.why.length = 0;
  // one it has not shown is a document still
  await tab.goes("/late", "late");
  expect([await tab.same(), tab.documents(), tab.why]).toEqual([false, ["/late"], ["cold"]]);
});

test("from page to page by data and back: one document, the head, the focus, the title said, and the components are live", async ({ tab }) => {
  await tab.open("/");
  await tab.press("home");
  await tab.count("home", 1);
  const entries = await tab.page.evaluate(() => history.length);
  await tab.goes("/two?q=1", "two");
  await tab.at("/two?q=1");
  expect(await tab.page.evaluate(() => history.length)).toBe(entries + 1);
  await expect(tab.page).toHaveTitle("Two");
  expect(await tab.page.locator('head > link[rel="canonical"]').getAttribute("href")).toBe("/two");
  expect(await tab.page.locator('head > meta[name="description"]').count()).toBe(0);
  expect([await tab.focus(), await tab.said(), await tab.scroll()]).toEqual(["H1", "Two", 0]);
  await tab.press("two");
  await tab.count("two", 1);
  // the same page with another query is another answer, in the same tab
  await tab.goes("/two?q=2", "two");
  await expect(tab.page.locator("#q")).toHaveText("2");
  await tab.goes("/plain", "plain");
  // (a page with no title of its own has the shell's)
  await expect(tab.page).toHaveTitle("the app");
  await tab.page.goBack();
  await tab.shows("two");
  await expect(tab.page.locator("#q")).toHaveText("2");
  await tab.page.goBack();
  await expect(tab.page.locator("#q")).toHaveText("1");
  await tab.page.goBack();
  await tab.shows("home");
  await expect(tab.page).toHaveTitle("Home");
  await tab.page.goForward();
  await tab.shows("two");
  expect(await tab.same()).toBe(true);
  expect(tab.documents()).toEqual([]);
  expect(tab.data()).toEqual(["/two?q=1", "/two?q=2", "/plain", "/two?q=2", "/two?q=1", "/", "/two?q=1"]);
  expect(await tab.page.evaluate(() => (self as any).ran)).toEqual(["+home", "-home", "+two", "-two", "+two", "-two", "+home", "-home", "+two"]);
});

test("a hydrated page and pages by data, forward and back, from either as the document", async ({ tab }) => {
  await tab.open("/hyd");
  await tab.press("hyd");
  await tab.count("hyd", 1);
  await tab.goes("/two", "two");
  await expect(tab.page).toHaveTitle("Two");
  expect([await tab.focus(), await tab.said()]).toEqual(["H1", "Two"]);
  await tab.press("two");
  await tab.count("two", 1);
  await tab.goes("/plain", "plain");
  await tab.goes("/hyd2", "hyd2");
  await tab.page.locator('main button[name="b"]').click();
  await expect(tab.page.locator("#said")).toHaveText("posted");
  await tab.goes("/hyd", "hyd");
  await tab.press("hyd");
  await tab.count("hyd", 1);
  await tab.page.goBack();
  await tab.shows("hyd2");
  await tab.page.goBack();
  await tab.shows("plain");
  await tab.page.goBack();
  await tab.shows("two");
  await tab.press("two");
  await tab.count("two", 1);
  await tab.page.goBack();
  await tab.shows("hyd");
  await tab.press("hyd");
  await tab.count("hyd", 1);
  await tab.page.goForward();
  await tab.shows("two");
  expect(await tab.same()).toBe(true);

  await tab.open("/");
  await tab.goes("/hyd", "hyd");
  await expect(tab.page).toHaveTitle("Hydrated");
  await tab.press("hyd");
  await tab.count("hyd", 1);
  await tab.page.goBack();
  await tab.shows("home");
  await tab.press("home");
  await tab.count("home", 1);
  await tab.goes("/hyd2", "hyd2");
  await tab.goes("/", "home");
  expect(await tab.same()).toBe(true);
  expect(tab.documents()).toEqual([]);
});

test("scroll: the top, a hash, and where each entry was left - again once a part that waited has made the page long enough", async ({ tab }) => {
  await tab.open("/");
  await tab.goes("/tall", "tall");
  await tab.page.evaluate(() => scrollTo(0, 2000));
  await tab.page.waitForTimeout(150);
  await tab.goes("/two", "two");
  expect(await tab.scroll()).toBe(0);
  await tab.page.goBack();
  await tab.shows("tall");
  expect(await tab.scroll()).toBe(2000);
  // where it is at the click, the moment before it is noted: from one kind of page to the other
  for (const [here, name, there, other] of [["/tall", "tall", "/hyd", "hyd"], ["/hyd", "hyd", "/two", "two"]] as const) {
    await tab.goes(here, name);
    // (a hydrated page is put at its top two frames after it is drawn, as ever)
    await tab.page.waitForTimeout(100);
    await tab.page.evaluate((there) => (scrollTo(0, 777), document.querySelector<HTMLElement>(`[data-to="${there}"]`)!.click()), there);
    await tab.shows(other);
    await tab.page.goBack();
    await tab.shows(name);
    await expect.poll(tab.scroll).toBe(777);
  }
  // a hash of another page, there with the page or in a part that comes later
  await tab.goes("/two", "two");
  await tab.goes("/tall#deep", "tall");
  await tab.at("/tall#deep");
  await expect(tab.page.locator("#deep")).toBeInViewport();
  await tab.goes("/two", "two");
  await late.meanwhile(async () => {
    await tab.goes("/tall#later", "tall");
    expect(await tab.scroll()).toBe(0);
  });
  await expect(tab.page.locator("#later")).toBeInViewport();
  // the page is short until its part comes
  await tab.goes("/late", "late");
  await expect(tab.page.locator("#part")).toBeVisible();
  await tab.page.evaluate(() => scrollTo(0, 3000));
  await tab.page.waitForTimeout(150);
  const left = await tab.scroll();
  await tab.goes("/two", "two");
  await late.meanwhile(async () => {
    await tab.page.goBack();
    await tab.shows("late");
    expect(await tab.scroll()).toBeLessThan(left);
  });
  await expect(tab.page.locator("#part")).toBeVisible();
  await expect.poll(tab.scroll).toBe(left);
  // ...but not if the visitor has scrolled meanwhile
  await tab.goes("/two", "two");
  await late.meanwhile(async () => {
    await tab.page.goBack();
    await tab.shows("late");
    // (and the page has been told of it)
    await tab.page.evaluate(() => (scrollTo(0, 100), new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))));
  });
  await expect(tab.page.locator("#part")).toBeVisible();
  await tab.page.waitForTimeout(200);
  expect(await tab.scroll()).toBe(100);
  expect(await tab.same()).toBe(true);
});

test("a hash of the page on screen is the browser's, and a link to the page itself reads it again in its own entry", async ({ tab }) => {
  await tab.open("/hyd");
  for (const [to, name] of [["/two", "two"], ["/hyd", "hyd"]] as const) {
    await tab.goes(to, name);
    await tab.press(name);
    tab.asked = [];
    await tab.page.locator('[data-to="#here"]').click();
    await tab.at(`${to}#here`);
    expect(await tab.scroll()).toBeGreaterThan(500);
    await tab.page.goBack();
    await tab.at(to);
    await expect.poll(tab.scroll).toBe(0);
    await tab.count(name, 1);
    expect(tab.asked.filter((one) => one.kind !== "view" && !one.ahead)).toEqual([]);
    const entries = await tab.page.evaluate(() => history.length);
    await tab.click(to);
    await expect.poll(() => tab.asked.filter((one) => one.kind === "nav" || one.kind === "props").length).toBe(1);
    await tab.shows(name);
    expect(await tab.page.evaluate(() => history.length)).toBe(entries);
  }
  expect(await tab.same()).toBe(true);
});

test("back from a hash is where the page stood at the click, and forward is the hash again, on both kinds of page", async ({ tab }) => {
  for (const to of ["/two", "/hyd"]) {
    await tab.open(to);
    const jump = () => tab.page.evaluate(() => (scrollTo(0, 321), document.querySelector<HTMLElement>('[data-to="#here"]')!.click()));
    for (let i = 0; i < 2; i++) {
      await jump();
      await expect.poll(tab.scroll).toBeGreaterThan(500);
      const there = await tab.scroll();
      await tab.page.waitForTimeout(150);
      await tab.page.goBack();
      await tab.at(to);
      await expect.poll(tab.scroll).toBe(321);
      await tab.page.goForward();
      await tab.at(`${to}#here`);
      await expect.poll(tab.scroll).toBe(there);
      await tab.page.goBack();
      await expect.poll(tab.scroll).toBe(321);
    }
    // by the address and not by a link: where it was last at rest
    await tab.page.evaluate(() => scrollTo(0, 222));
    await tab.page.waitForTimeout(150);
    await tab.page.evaluate(() => void (location.hash = "here"));
    await expect.poll(tab.scroll).toBeGreaterThan(500);
    await tab.page.waitForTimeout(150);
    await tab.page.goBack();
    await expect.poll(tab.scroll).toBe(222);
  }
});

test("a link that is not the router's is left alone", async ({ tab }) => {
  await tab.open("/");
  const left = (to: string, init: MouseEventInit = {}) =>
    tab.page.evaluate(([to, init]) => {
      let prevented: boolean | undefined;
      addEventListener("click", (event) => ((prevented = event.defaultPrevented), event.preventDefault()), { once: true });
      document.querySelector(`[data-to="${to}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...(init as object) }));
      return prevented === false;
    }, [to, init] as const);
  for (const kind of ["home", "hyd"]) {
    if (kind === "hyd") await tab.goes("/hyd", "hyd");
    tab.asked = [];
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) expect([kind, init, await left("/two", init)]).toEqual([kind, init, true]);
    for (const to of ["native", "target", "download", "api", "#here", "#"]) expect([kind, to, await left(to)]).toEqual([kind, to, true]);
    expect(tab.data()).toEqual([]);
  }
});

// what a page by data is not drawn for, and the page the browser shows then
const whole = [["/entry", "entry"], ["/csp", "csp"], ["/note.txt", null], ["/throws", null]] as const;
test("a page that needs a document gets one, once, from both kinds of page", async ({ tab }) => {
  for (const from of ["/", "/hyd"]) {
    for (const [to, name] of whole) {
      await tab.open(from);
      await tab.click(to);
      await expect.poll(tab.documents).toEqual([to]);
      await tab.page.waitForLoadState("load");
      if (name) await tab.shows(name);
      await tab.at(to);
      await tab.page.waitForTimeout(150);
      expect([from, to, tab.documents()]).toEqual([from, to, [to]]);
      expect(tab.data().length).toBeLessThan(2);
    }
  }
  tab.wrong = [];
});
test("a page that sends elsewhere is followed, across both kinds and in the address bar, and to another site by the browser", async ({ tab }) => {
  await tab.page.route("https://elsewhere.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>elsewhere</h1>" }));
  for (const from of ["/", "/hyd"]) {
    await tab.open(from);
    await tab.goes("/sent", "two");
    await tab.at("/two?q=sent");
    await tab.goes("/sent/hyd", "hyd");
    await tab.at("/hyd");
    await tab.page.goBack();
    await tab.shows("two");
    await tab.page.goBack();
    await tab.at(from);
    expect([await tab.same(), tab.documents()]).toEqual([true, []]);
    await tab.click("/out");
    await expect(tab.page.locator("h1")).toHaveText("elsewhere");
  }
});

test("a client entry that stays is told of each page and of its end, its sheet is there with its pages alone, and one that does not stay costs a document", async ({ tab }) => {
  const { page } = tab;
  const told = () => page.evaluate(() => (self as any).told.splice(0));
  const tells = async (all: string[]) => {
    await expect.poll(() => page.evaluate(() => (self as any).told)).toEqual(all);
    await told();
  };
  const look = () => page.evaluate(() => [getComputedStyle(document.querySelector("h1")!).letterSpacing, getComputedStyle(document.querySelector("h1")!).paddingLeft, document.querySelectorAll("em").length]);
  await tab.open("/stay/a");
  expect([await told(), await look()]).toEqual([["stay runs", "stay /stay/a stay-a"], ["3px", "0px", 1]]);
  // read again: the page is the same, and its entry begins again with it
  await tab.press("stay-a");
  await hydrated(page.locator("[data-go]"));
  await page.locator("[data-go]").click();
  await tells(["stay leaves stay-a", "stay /stay/a stay-a"]);
  await tab.press("stay-a");
  const n = await page.locator("[data-counter]").textContent();
  await hydrated(page.locator("[data-go]"));
  await page.locator("[data-go]").click();
  await tells(["stay leaves stay-a", "stay /stay/a stay-a"]);
  expect([await page.locator("[data-counter]").textContent(), await look()]).toEqual([n, ["3px", "0px", 1]]);
  // one more entry, whose sheet is there when the page is, and whose error is its own
  await page.evaluate(() => {
    new MutationObserver((_, o) => document.querySelector("main[data-page=stay-b]") && (o.disconnect(), ((self as any).seen = getComputedStyle(document.querySelector("h1")!).paddingLeft))).observe(document, { childList: true, subtree: true });
  });
  await tab.goes("/stay/b", "stay-b");
  await tells(["stay leaves stay-a", "other runs", "other /stay/b stay-b", "stay /stay/b stay-b"]);
  expect([await page.evaluate(() => (self as any).seen), await look()]).toEqual(["7px", ["3px", "7px", 2]]);
  // (a browser may say it twice, to the console too)
  await expect.poll(() => tab.wrong.length).toBeGreaterThan(0);
  // none of them, by data and hydrated
  await tab.goes("/two", "two");
  expect([await told(), await look()]).toEqual([["other leaves stay-b", "stay leaves stay-b"], ["normal", "0px", 0]]);
  // (told once every part is there, as a document's script runs)
  await tab.goes("/stay/slow", "stay-slow");
  await tells(["stay /stay/slow stay-slow whole"]);
  await tab.goes("/hyd", "hyd");
  expect([await told(), await look()]).toEqual([["stay leaves stay-slow"], ["normal", "0px", 0]]);
  // given up before it was whole: never told
  await late.meanwhile(async () => {
    await tab.goes("/stay/slow", "stay-slow");
    await tab.goes("/two", "two");
  });
  await page.waitForTimeout(600);
  expect([await told(), await tab.same(), tab.documents()]).toEqual([[], true, []]);
  await tab.goes("/stay/both", "stay-both");
  expect([await tab.same(), tab.documents(), tab.why]).toEqual([false, ["/stay/both"], ["entry"]]);
  expect([...new Set(tab.wrong.splice(0).map((one) => one.replace(/^Error: /, "")))]).toEqual(["other fails"]);
});

test("an entry that comes by data first is told once, and not of a page that has gone while it came", async ({ tab }) => {
  const { page } = tab;
  const told = () => page.evaluate(() => (self as any).told ?? []);
  await tab.open("/two");
  await tab.goes("/stay/a", "stay-a");
  await expect.poll(told).toEqual(["stay runs", "stay /stay/a stay-a"]);
  await page.waitForTimeout(100);
  expect(await told()).toHaveLength(2);
  const stays = await hold(page, /assets\/stay-[^/]*\.js/);
  await tab.open("/two");
  const file = page.waitForResponse(/assets\/stay-[^/]*\.js/);
  await tab.goes("/stay/a", "stay-a");
  await stays.asked;
  await tab.goes("/two", "two");
  await stays.go();
  await file;
  await expect.poll(told).toEqual(["stay runs"]);
  await page.waitForTimeout(100);
  expect([await told(), await tab.same()]).toEqual([["stay runs"], true]);
});

test("a step back to a page that sends elsewhere now shows that one, in the same entry", async ({ tab }) => {
  for (const [to, name] of [["/hyd", "hyd"], ["/tall", "tall"]] as const) {
    await tab.open("/");
    await tab.goes("/plain", "plain");
    await tab.goes("/two", "two");
    await tab.page.route(/plain\?.*__borgo=nav/, (route) => route.fulfill({ contentType: "application/x-borgo-nav; charset=utf-8", body: `["borgo",1,"abcdefgh","${app.build}","plain.tsx",{}]\n["go","abcdefgh","${to}"]\n` }));
    await tab.page.goBack();
    await tab.shows(name);
    await tab.at(to);
    await tab.page.goBack();
    await tab.shows("home");
    await tab.page.goForward();
    await tab.shows(name);
    await tab.page.goForward();
    await tab.shows("two");
    expect([tab.documents(), await tab.same()]).toEqual([[], true]);
    await tab.page.unroute(/plain\?.*__borgo=nav/);
  }
});

test("NO LOOP: whatever goes wrong ends in one document, and nothing is asked for after it", async ({ tab }) => {
  test.setTimeout(100_000);
  const nav = (body: string) => ({ contentType: "application/x-borgo-nav; charset=utf-8", body });
  const first = (build: string, more = "") => `["borgo",1,"abcdefgh","${build}","two.tsx",{}]\n${more}`;
  const wrongs: Record<string, (route: import("@playwright/test").Route) => Promise<unknown>> = {
    "the connection breaks": (route) => route.abort("connectionreset"),
    "a proxy's page": (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<h1>bad gateway</h1>" }),
    "a document for an answer": (route) => route.fulfill({ contentType: "text/html", body: "<main data-page=x></main>" }),
    "nothing at all": (route) => route.fulfill(nav("")),
    "no line of the format": (route) => route.fulfill(nav("<h1>\n")),
    "another build": (route) => route.fulfill(nav(first("0000000000000000", '["n","abcdefgh",null]\n["z","abcdefgh",2]\n'))),
    "a line of another answer": (route) => route.fulfill(nav(first(app.build, '["n","another1",null]\n'))),
    "load build": (route) => route.fulfill(nav(first(app.build, '["load","abcdefgh","build"]\n'))),
    "load of a word it does not know": (route) => route.fulfill(nav(first(app.build, '["load","abcdefgh","soon"]\n'))),
    // (the client holds no such hydrated page)
    "load hydrate, of a page that is not": (route) => route.fulfill(nav(first(app.build, '["load","abcdefgh","hydrate"]\n'))),
    "sent to itself for ever": (route) => route.fulfill(nav(first(app.build, '["go","abcdefgh","/two"]\n'))),
    "sent to a script": (route) => route.fulfill(nav(first(app.build, '["go","abcdefgh","javascript:alert(1)"]\n'))),
  };
  for (const from of ["/", "/hyd"]) {
    for (const [name, wrong] of Object.entries(wrongs)) {
      await tab.page.route(/[?&]__borgo=nav/, wrong);
      await tab.open(from);
      await tab.click("/two");
      await tab.shows("two");
      await expect.poll(tab.documents, { message: name }).toEqual(["/two"]);
      await tab.page.waitForLoadState("load");
      const asked = tab.data().length;
      await tab.page.waitForTimeout(120);
      expect([from, name, tab.documents(), tab.data().length - asked, asked <= (name === "sent to itself for ever" ? 10 : 1)]).toEqual([from, name, ["/two"], 0, true]);
      await tab.page.unroute(/[?&]__borgo=nav/);
    }
  }
  tab.wrong = [];
});
test("NO LOOP: pages that send to each other, of one kind or of the two, are the browser's after ten", async ({ tab }) => {
  // (the browser follows the server's own redirects then, and gives up as it always does)
  await tab.page.route(/\/cycle\//, (route) => (route.request().resourceType() === "document" ? route.fulfill({ contentType: "text/html", body: "<h1>the browser</h1>" }) : route.continue()));
  for (const from of ["/", "/hyd"]) {
    for (const to of ["/cycle/a", "/cycle/hyd"]) {
      await tab.open(from);
      await tab.click(to);
      await expect(tab.page.locator("h1")).toHaveText("the browser");
      await tab.page.waitForTimeout(100);
      expect(tab.documents().length).toBe(1);
      expect(tab.data().length + tab.data("props").length).toBeLessThanOrEqual(11);
    }
  }
});
test("NO LOOP: an answer that breaks off after its page is drawn: the page is loaded, once", async ({ tab }) => {
  await tab.page.route(/broken\?.*__borgo=nav/, async (route) => {
    const res = await route.fetch();
    const lines = (await res.text()).split("\n");
    await route.fulfill({ response: res, headers: { "content-type": "application/x-borgo-nav; charset=utf-8" }, body: lines.slice(0, lines.findIndex((line) => line.startsWith('["n"')) + 1).join("\n") + "\n" });
  });
  for (const from of ["/", "/hyd"]) {
    await tab.open(from);
    await tab.click("/broken");
    await expect(tab.page.locator("#part")).toHaveText("part");
    await tab.at("/broken");
    await tab.page.waitForTimeout(150);
    expect([tab.documents(), tab.data(), tab.why.splice(0)]).toEqual([["/broken"], ["/broken"], ["truncated"]]);
  }
});
test("a tab that is offline asks the browser once, and is no page of a loop when it is back", async ({ tab }) => {
  await tab.open("/");
  await tab.page.context().setOffline(true);
  await tab.click("/two");
  await expect.poll(tab.documents).toEqual(["/two"]);
  await tab.page.waitForTimeout(200);
  expect([tab.documents(), tab.data()]).toEqual([["/two"], ["/two"]]);
  await tab.page.context().setOffline(false);
  await tab.page.goto(app.base + "/two");
  await tab.shows("two");
});

test("clicks one after the other: the last one's page is shown, and the others are given up", async ({ tab }) => {
  const gone: string[] = [];
  tab.page.on("requestfailed", (request) => gone.push(new URL(request.url()).pathname));
  for (const from of ["/", "/hyd"]) {
    await tab.open(from);
    gone.length = 0;
    await late.meanwhile(async () => {
      await tab.click("/slow");
      await expect.poll(() => tab.times("/slow")).toBe(1);
      await tab.click("/slowhyd");
      // (its first answer says that it is another kind of page, and only then its data is asked for)
      await expect.poll(() => tab.asked.some((one) => one.path === "/slowhyd" && one.kind === "props")).toBe(true);
      await tab.click("/slow2");
      await expect.poll(() => tab.times("/slow2")).toBe(1);
      await tab.click("/two");
      await tab.shows("two");
    });
    await tab.page.waitForTimeout(900);
    await tab.shows("two");
    await tab.at("/two");
    expect(gone.filter((path) => path.startsWith("/slow"))).toEqual(["/slow", "/slowhyd", "/slow2"]);
    // back is the page the clicks were made on: none that was given up has an entry
    await tab.page.goBack();
    await tab.shows(from === "/" ? "home" : "hyd");
    await tab.at(from);
    // the same link twice, and a step back while it loads
    await tab.click("/slow");
    await tab.click("/slow");
    await tab.shows("slow");
    await tab.page.goBack();
    await tab.shows(from === "/" ? "home" : "hyd");
    await late.meanwhile(async () => {
      const [slow, slow2] = [tab.times("/slow"), tab.times("/slow2")];
      await tab.click("/slow2");
      await expect.poll(() => tab.times("/slow2")).toBe(slow2 + 1);
      await tab.page.goForward();
      await expect.poll(() => tab.times("/slow")).toBe(slow + 1);
    });
    await tab.shows("slow");
    await tab.page.waitForTimeout(900);
    await tab.shows("slow");
    expect([await tab.same(), tab.documents()]).toEqual([true, []]);
  }
});
test("a click while parts still wait: they go on coming until the next page is there, and not after", async ({ tab }) => {
  const gone: string[] = [];
  tab.page.on("requestfailed", (request) => gone.push(new URL(request.url()).pathname));
  for (const from of ["/", "/hyd"]) {
    await tab.open(from);
    const slow = await hold(tab.page, /\/slow\?.*__borgo=/);
    await late.meanwhile(async () => {
      await tab.goes("/late", "late");
      await expect(tab.page.locator("#waits")).toBeVisible();
      await tab.click("/slow");
      await slow.asked;
    });
    await expect(tab.page.locator("#part [data-counter]")).toBeVisible();
    await tab.shows("late");
    await slow.go();
    await tab.shows("slow");
    expect(gone).toEqual([]);
    // (the server is told: what the parts wait for runs for nobody)
    for (const [to, name] of [["/hyd", "hyd"], ["/two", "two"]] as const) {
      await late.meanwhile(async () => {
        await tab.goes("/late", "late");
        await tab.goes(to, name);
        // (while the part is still to come, and not when it is there)
        await expect.poll(() => gone).toEqual(["/late"]);
      });
      gone.length = 0;
    }
    await tab.page.waitForTimeout(900);
    expect([await tab.page.locator("#part").count(), await tab.same(), tab.documents()]).toEqual([0, true, []]);
    await tab.press("two");
    await tab.count("two", 1);
  }
});

test("a link is fetched ahead when it is hovered, and what was fetched for another visitor is not shown", async ({ tab }) => {
  const { page } = tab;
  const ahead = () => tab.asked.filter((one) => one.ahead).map((one) => `${one.kind} ${one.path}`);
  const user = (name: string) => page.context().addCookies([{ name: "user", value: name, url: app.base }]);
  for (const from of ["/two", "/hyd"]) {
    await page.context().clearCookies();
    await tab.open(from);
    // (a mouse that stands where it stood says nothing in Firefox)
    await page.mouse.move(1, 1);
    await page.locator('[data-to="/who"]').hover();
    await expect.poll(ahead).toEqual(["nav /who"]);
    await page.locator('[data-to="/who"]').click();
    await tab.shows("who");
    await expect(page.locator("#who")).toHaveText("nobody");
    expect(tab.data()).toEqual(["/who"]);
    // signed in elsewhere: the visitor was not here
    await tab.goes("/two", "two");
    // (the link is the layout's, which stayed: the mouse has to come to it again)
    await page.mouse.move(1, 1);
    await page.locator('[data-to="/who"]').hover();
    await expect.poll(() => ahead().length).toBe(2);
    await user("ada");
    await page.evaluate(() => dispatchEvent(new Event("blur")));
    await page.locator('[data-to="/who"]').click();
    await expect(page.locator("#who")).toHaveText("ada");
    // the token of the forms is another one: so is the visitor
    await tab.goes("/two", "two");
    // (the link is the layout's, which stayed: the mouse has to come to it again)
    await page.mouse.move(1, 1);
    await page.locator('[data-to="/who"]').hover();
    await expect.poll(() => ahead().length).toBeGreaterThan(2);
    await page.waitForTimeout(80);
    await user("eve");
    await page.evaluate(() => void (document.cookie = "borgo_csrf=0123456789abcdef0123456789abcdef; path=/"));
    await tab.click("/who");
    await expect(page.locator("#who")).toHaveText("eve");
    expect(await tab.same()).toBe(true);
  }
});
test("what a hydrated page's data was fetched ahead for goes too, in a tab of both kinds", async ({ tab }) => {
  await tab.open("/hyd");
  await tab.goes("/two", "two");
  await tab.page.locator('[data-to="/hyd2"]').hover();
  await expect.poll(() => tab.data("props")).toEqual(["/hyd2"]);
  await tab.page.evaluate(() => dispatchEvent(new Event("blur")));
  await tab.click("/hyd2");
  await tab.shows("hyd2");
  expect(tab.data("props")).toEqual(["/hyd2", "/hyd2"]);
});

test("a sign-out by apiFetch in this tab, from a client component, an island or a hydrated page: nothing fetched ahead outlives it", async ({ tab }) => {
  const { page } = tab;
  const user = (name: string) => page.context().addCookies([{ name: "user", value: name, url: app.base }]);
  let seen = 0;
  const sign = async (press: () => Promise<unknown>) => {
    const answered = page.waitForResponse(/api\/none/);
    await press();
    // (and what apiFetch does with it is done: by the page's own clock)
    await (await answered).finished();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
    // (whoever is here now, and the page is asked for again)
    await user(`user${String.fromCharCode(97 + seen)}`);
    await tab.click("/who");
    await expect(page.locator("#who")).toHaveText(`user${String.fromCharCode(97 + seen++)}`);
  };
  for (const from of ["/", "/hyd"]) {
    await tab.open(from);
    for (const [to, name] of [["/", "home"], ["/isle", "isle"], ["/hyd", "hyd"]] as const) {
      // (a mouse left on a link is on the next page's too, and fetches ahead)
      await page.mouse.move(1, 1);
      await tab.goes(to, name);
      // (the page may be the one that was there: drawn again by now)
      await page.waitForTimeout(150);
      if (name === "isle") for (let i = 0; i < 6; i++) await tab.ring();
      // (the press below is made by script, and has to be heard)
      await hydrated(page.locator(name === "isle" ? "[data-bell]" : "[data-sign]"));
      await page.mouse.move(1, 1);
      tab.asked = [];
      await page.locator('[data-to="/who"]').hover();
      await expect.poll(() => tab.data()).toEqual(["/who"]);
      await page.waitForTimeout(80);
      await sign(() => page.evaluate((isle) => document.querySelector<HTMLElement>(isle ? "[data-bell]" : "[data-sign]")!.click(), name === "isle"));
    }
    expect([await tab.same(), tab.documents()]).toEqual([true, []]);
  }
  // the props of a hydrated page, by the same word
  await tab.open("/hyd");
  await page.locator('[data-to="/hyd2"]').hover();
  await expect.poll(() => tab.data("props")).toEqual(["/hyd2"]);
  await page.waitForTimeout(80);
  const answered = page.waitForResponse(/api\/none/);
  await page.evaluate(() => document.querySelector<HTMLElement>("[data-sign]")!.click());
  await answered;
  await page.waitForTimeout(30);
  await tab.goes("/hyd2", "hyd2");
  expect(tab.data("props")).toEqual(["/hyd2", "/hyd2"]);
  tab.wrong = [];
});
test("a form of a page by data that posts to a hydrated page is the browser's, in a tab that has hydrated pages too", async ({ tab }) => {
  // (a visitor with no token yet is given a document of the page with the form)
  await tab.open("/form");
  await tab.open("/hyd");
  await tab.goes("/form", "form");
  await tab.page.locator("#other").click();
  await tab.shows("hyd2");
  await expect(tab.page.locator("#said")).toHaveText("posted");
  expect(tab.documents()).toEqual(["/hyd2"]);
});

// ---- step 6: from a page by data to another, in place
// (an object of the page is known by a mark on it: a node made anew has none)
const marks = (page: Page, selectors: string[]) => page.evaluate((all) => all.map((s) => ((document.querySelector(s) as any).kept = s)), selectors);
const kept = (page: Page, selectors: string[]) => page.evaluate((all) => all.filter((s) => (document.querySelector(s) as any)?.kept === s), selectors);
const IN = ["#in", "[data-side]", "[data-side-typed]", "#find", "#box"];
async function use(page: Page) {
  await hydrated(page.locator("[data-side]"));
  await page.locator("[data-side]").click();
  await page.locator("[data-side-typed]").fill("in the component");
  await page.locator("#find").fill("typed");
  await page.evaluate(() => {
    document.getElementById("box")!.scrollTop = 123;
    const find = document.getElementById("find") as HTMLInputElement;
    find.focus();
    find.setSelectionRange(1, 3);
  });
}
const used = (page: Page) =>
  page.evaluate(() => {
    const find = document.getElementById("find") as HTMLInputElement;
    return [document.querySelector("[data-side]")!.textContent, (document.querySelector("[data-side-typed]") as HTMLInputElement).value, find.value, document.activeElement === find, find.selectionStart, find.selectionEnd, document.getElementById("box")!.scrollTop, (self as any).sides?.join("")];
  });
const USED = ["side 1", "in the component", "typed", true, 1, 3, 123, "+"];
test("a layout that stays keeps its nodes, its component, what is typed, chosen, focused and scrolled in it; another page of it is new", async ({ tab }) => {
  const { page } = tab;
  await tab.open("/two");
  await tab.goes("/in/a", "in-a");
  await marks(page, [...IN, "main"]);
  await tab.press("in-a");
  await use(page);
  await tab.goes("/in/b", "in-b");
  expect(await used(page)).toEqual(USED);
  expect(await kept(page, [...IN, "main"])).toEqual(IN);
  await tab.count("in-b", 0);
  await page.goBack();
  await tab.shows("in-a");
  expect(await used(page)).toEqual(USED);
  // (another page came between: what was done in this one is not in it)
  await tab.count("in-a", 0);
  await page.goForward();
  await tab.shows("in-b");
  expect(await used(page)).toEqual(USED);
  expect(await page.evaluate(() => (self as any).ran.join())).toBe("+two,-two,+in-a,-in-a,+in-b,-in-b,+in-a,-in-a,+in-b");
  // what has the focus and is not typed in - a link of the menu, above all - is of a layout that stayed, and the visitor
  // is in another page: the focus goes to its title, and so does a click for another query. A query that is replaced leaves it
  const side = () => page.evaluate(() => document.activeElement!.hasAttribute("data-side"));
  await page.locator("[data-side]").focus();
  await tab.goes("/in/list", "in-list");
  expect([await tab.focus(), await tab.said(), (await kept(page, IN)).length]).toEqual(["H1", "the app", 5]);
  await page.locator("[data-side]").focus();
  await tab.goes("/in/list?keys=ba", "in-list");
  await expect(page.locator("#say")).toHaveText("b,a");
  expect(await tab.focus()).toBe("H1");
  await page.locator("[data-side]").focus();
  await page.locator('[data-go="/in/list?keys=c"]').dispatchEvent("click");
  await expect(page.locator("#say")).toHaveText("c");
  expect(await side()).toBe(true);
  await page.locator("#filter").focus();
  await tab.goes("/in/b", "in-b");
  expect(await tab.focus()).toBe("H1");
  // a page of another layout, and a hydrated page: the layout goes, once
  await tab.goes("/two", "two");
  await tab.goes("/in/a", "in-a");
  await use(page);
  await tab.goes("/in/hyd", "in-hyd");
  await tab.goes("/in/b", "in-b");
  expect((await used(page)).slice(0, 3)).toEqual(["side 0", "", ""]);
  expect(await page.evaluate(() => (self as any).sides.join(""))).toMatch(/^\+-(\+-)*\+$/);
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
});
test("another query of the same page: rows by their key, with what was typed and counted in each; the field that asked keeps the focus", async ({ tab }) => {
  const { page } = tab;
  await tab.open("/two");
  await tab.goes("/in/list", "in-list");
  const rows = () => page.evaluate(() => [...document.querySelectorAll("[data-row]")].map((li) => [(li as any).kept ?? "new", li.querySelector("button")!.textContent, li.querySelector("input")!.value].join(" ")));
  await page.evaluate(() => document.querySelectorAll("[data-row]").forEach((li) => ((li as any).kept = li.getAttribute("data-row"))));
  for (const key of ["a", "b", "c"]) {
    await page.locator(`[data-row="${key}"] input`).fill("of " + key);
    await tab.press(key);
  }
  await marks(page, IN);
  await page.locator("#filter").fill("abc");
  await tab.click("/in/list?keys=cxab");
  await expect(page.locator("#say")).toHaveText("c,x,a,b");
  expect(await rows()).toEqual(["c c 1 of c", "new x 0 ", "a a 1 of a", "b b 1 of b"]);
  expect(await page.evaluate(() => [document.activeElement!.id, (document.activeElement as HTMLInputElement).value])).toEqual(["filter", "abc"]);
  await tab.click("/in/list?keys=ba");
  await expect(page.locator("#say")).toHaveText("b,a");
  expect(await rows()).toEqual(["b b 1 of b", "a a 1 of a"]);
  await page.goBack();
  await expect(page.locator("#say")).toHaveText("c,x,a,b");
  expect(await rows()).toEqual(["new c 0 ", "new x 0 ", "a a 1 of a", "b b 1 of b"]);
  expect(await kept(page, IN)).toEqual(IN);
  expect((await page.evaluate(() => (self as any).ran.join())).replace("+two,-two,", "")).toBe("+a,+b,+c,+x,-c,-x,+c,+x");
});
test("NOBODY'S PAGE IS CHANGED INTO ANOTHER VISITOR'S: after a sign-in, another account and a sign-out the page is made anew, layouts too", async ({ tab }) => {
  const { page } = tab;
  await tab.open("/two");
  await tab.goes("/in/a", "in-a");
  let from = "a";
  const over = async () => {
    from = from === "a" ? "b" : "a";
    await tab.goes("/in/" + from, "in-" + from);
    return kept(page, IN);
  };
  const as = async (user: string) => {
    await page.evaluate(() => delete document.body.dataset.as);
    await page.locator(`[data-as="${user}"]`).click();
    await expect(page.locator("body")).toHaveAttribute("data-as", user);
  };
  await marks(page, IN);
  await use(page);
  expect(await over()).toEqual(IN);
  for (const user of ["ada", "bob", "", "ada"]) {
    await as(user);
    expect([user, await over(), (await used(page)).slice(0, 3)]).toEqual([user, [], ["side 0", "", ""]]);
    await marks(page, IN);
    await use(page);
    expect([user, await over()]).toEqual([user, IN]);
    // (signed in again as who they are, with a session written anew)
    await as(user);
    expect([user, await over()]).toEqual([user, IN]);
  }
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
});

test("languages: the page, its client components and its islands read the language of the page they are drawn in", async ({ tab }) => {
  for (const from of ["/two", "/hyd", "/isle"]) {
    await tab.open(from);
    for (const [to, name, said] of [["/it/hello", "hello", "Ciao"], ["/en/hello", "hello", "Hello"], ["/it/ciao", "ciao", "Ciao"], ["/en/hello", "hello", "Hello"], ["/it/hello", "hello", "Ciao"], ["/en/ciao", "ciao", "Hello"], ["/it/hello", "hello", "Ciao"]] as const) {
      await tab.goes(to, name);
      await tab.at(to);
      await expect.poll(() => tab.page.evaluate(() => [...new Set([...document.querySelectorAll("[data-hi]")].map((el) => el.textContent))])).toEqual([said]);
      if (name === "hello") await expect(tab.page.locator("[data-bell]")).toHaveText(`${said} 0`);
      expect([from, to, await tab.page.evaluate(() => document.documentElement.lang)]).toEqual([from, to, to.slice(1, 3)]);
    }
    expect([from, await tab.same()]).toEqual([from, true]);
  }
});
test("islands: live in every page they come in, and gone with it", async ({ tab }) => {
  for (const from of ["/", "/hyd", "/isle"]) {
    await tab.open(from);
    for (let i = 0; i < 2; i++) {
      await tab.goes("/isle", "isle");
      await tab.ring("isle");
      await expect(tab.page.locator('[data-bell="isle"]')).toHaveText("Hello 1");
      await tab.goes(i ? "/hyd" : "/two", i ? "hyd" : "two");
    }
    expect([from, await tab.same()]).toEqual([from, true]);
  }
});

test("a page of islands alone is the start of a tab like any other, and a page is at its top at once where scrolling is animated", async ({ tab }) => {
  await tab.open("/isles");
  await tab.page.addStyleTag({ content: "html { scroll-behavior: smooth }" });
  await tab.ring();
  await expect(tab.page.locator("[data-bell]")).toHaveText("Hello 1");
  const down = () => tab.page.evaluate(() => (scrollTo({ top: 1500, behavior: "instant" }), scrollY));
  for (let i = 0; i < 2; i++) {
    expect(await down()).toBe(1500);
    await tab.page.evaluate(() => {
      new MutationObserver((_, o) => document.querySelector("main[data-page=drawn]") && (o.disconnect(), requestAnimationFrame(() => ((self as any).top0 = scrollY)))).observe(document, { childList: true, subtree: true });
    });
    await tab.goes("/drawn", "drawn");
    await expect.poll(() => tab.page.evaluate(() => (self as any).top0)).toBe(0);
    await tab.page.goBack();
    await tab.shows("isles");
    await expect.poll(tab.scroll).toBe(1500);
    // (the page itself again: read once more, and at its top)
    await tab.click("/isles");
    await expect.poll(tab.scroll).toBe(0);
    await tab.ring();
    await expect(tab.page.locator("[data-bell]")).toHaveText("Hello 1");
  }
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
});

// (what is on screen first: navigation-router.ts, inSteps)
test("a long page is on screen before what is below the screen is laid out, and nothing of that is left in it", async ({ tab }) => {
  await tab.open("/stay/a");
  await tab.page.evaluate(() => {
    scrollTo({ top: 1500, behavior: "instant" });
    // at the first picture of the page: what stands on the screen, and what still waits
    new MutationObserver((_, o) => {
      if (!document.querySelector("main[data-page=long]")) return;
      o.disconnect();
      requestAnimationFrame(() => {
        const all = [...document.querySelectorAll<HTMLElement>("[data-left], [data-right]")];
        const waits = (el: HTMLElement) => el.style.contentVisibility === "hidden" || !!el.querySelector('[style*="content-visibility"]');
        (self as any).first = {
          y: scrollY,
          empty: all.filter((el) => waits(el) && el.getBoundingClientRect().top < innerHeight).length,
          shown: [all.some((el) => el.dataset.left && !waits(el)), all.some((el) => el.dataset.right && !waits(el))],
          waiting: all.filter(waits).length,
        };
      });
    }).observe(document, { childList: true, subtree: true });
  });
  await tab.goes("/long", "long");
  await expect.poll(() => tab.page.evaluate(() => !!(self as any).first)).toBe(true);
  const first = await tab.page.evaluate(() => (self as any).first);
  expect({ ...first, waiting: first.waiting > 100 }).toEqual({ y: 0, empty: 0, shown: [true, true], waiting: true });
  // all of it in the end, with the attributes the server wrote and no others
  await expect.poll(() => tab.page.evaluate(() => [document.querySelectorAll('main[data-page=long] [style*="content-visibility"], main[data-page=long] [style=""]').length, document.querySelectorAll("[data-left] p[style]").length, document.querySelectorAll("[data-right] [style], [data-right][style]").length])).toEqual([0, 60, 0]);
  await tab.press("long");
  await tab.count("long", 1);
  // back to where one stood in it: whole at once
  await tab.page.evaluate(() => scrollTo({ top: 5000, behavior: "instant" }));
  await expect.poll(tab.scroll).toBe(5000);
  await tab.goes("/two", "two");
  await tab.page.goBack();
  await tab.shows("long");
  await expect.poll(tab.scroll).toBe(5000);
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
});
// what a page holds may answer to the names its tab reads: a form's fields are its properties, and an id is the window's
const waiting = (tab: Tab) => tab.page.evaluate(() => [...document.querySelectorAll("[data-page] *")].filter((el) => /content-visibility: hidden/.test(Element.prototype.getAttribute.call(el, "style") ?? "")).length);
// what the first frame of the page that comes next looks like: how much of it waits to be laid out, and where `id` is
const firstFrame = (tab: Tab, name: string, id = "") =>
  tab.page.evaluate(([name, id]) => {
    new MutationObserver((_, o) => {
      if (!document.querySelector(`main[data-page=${name}]`)) return;
      o.disconnect();
      requestAnimationFrame(() => ((self as any).frame = [document.querySelectorAll('main [style*="content-visibility: hidden"]').length, Math.round(document.getElementById(id)?.getBoundingClientRect().top ?? -1)]));
    }).observe(document, { childList: true, subtree: true });
  }, [name, id] as const);
const frame = async (tab: Tab): Promise<[number, number]> => {
  await expect.poll(() => tab.page.evaluate(() => !!(self as any).frame)).toBe(true);
  return tab.page.evaluate(() => (self as any).frame);
};
for (const [to, name] of [["/clash", "clash"], ["/clash/raw", "clash-raw"]] as const)
  test(`a form whose fields have the names of what is read of it is laid out as any other, and nothing stays hidden: ${to}`, async ({ tab }) => {
    await tab.open("/stay/a");
    await tab.page.evaluate(() => scrollTo({ top: 1500, behavior: "instant" }));
    await firstFrame(tab, name);
    await tab.goes(to, name);
    expect([await tab.scroll(), await tab.focus()]).toEqual([0, "H1"]);
    // (as any other: in steps too, and not given up for all at once)
    expect((await frame(tab))[0]).toBeGreaterThan(0);
    await expect.poll(() => waiting(tab)).toBe(0);
    // (and the page is told to its entry, as every page is)
    await expect.poll(() => tab.page.evaluate(() => (self as any).told.at(-1))).toBe(`stay ${to} ${name}`);
    expect(await tab.page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-p]")].at(-1)!.innerText.length)).toBeGreaterThan(3);
    await tab.goes("/two", "two");
    expect([await tab.same(), tab.documents()]).toEqual([true, []]);
  });

test("what fails while a page is laid out in steps leaves nothing hidden, and the page goes on", async ({ tab }) => {
  await tab.open("/two");
  await tab.page.evaluate(() => {
    Element.prototype.getClientRects = () => {
      throw new Error("no boxes today");
    };
  });
  await firstFrame(tab, "long");
  await tab.goes("/long", "long");
  await frame(tab);
  await expect.poll(() => waiting(tab)).toBe(0);
  await tab.press("long");
  await tab.count("long", 1);
  await tab.goes("/two", "two");
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
  // (and it is said)
  expect(tab.wrong.splice(0).join()).toContain("no boxes today");
});

test("what a page says itself of what is not laid out yet stays as it says it", async ({ tab }) => {
  const styles = (): Promise<string[]> => tab.page.evaluate(() => [...document.querySelectorAll("[data-own], [data-size]")].map((el) => el.getAttribute("style")!.replace(/\s/g, "").replace(/;$/, "")));
  await tab.open("/clash/seen");
  const said = await styles();
  expect(said).toHaveLength(4);
  await tab.open("/two");
  await tab.goes("/clash/seen", "clash-seen");
  expect(await styles()).toEqual(said);
  await expect.poll(() => waiting(tab)).toBe(0);
  expect([await styles(), await tab.same()]).toEqual([said, true]);
});

test("the keyboard goes to a heading that is below the screen, and a link to a place in the page to that place", async ({ tab }) => {
  await tab.open("/two");
  await tab.goes("/clash/low", "clash-low");
  expect([await tab.focus(), await tab.scroll()]).toEqual(["H1", 0]);
  await firstFrame(tab, "clash-seen", "far");
  await tab.goes("/clash/seen#far", "clash-seen");
  // (with a place to go to nothing waits: what is above it has the height it is going to have)
  expect(await frame(tab)).toEqual([0, 0]);
  await expect.poll(() => waiting(tab)).toBe(0);
  await expect.poll(() => tab.page.evaluate(() => Math.abs(document.getElementById("far")!.getBoundingClientRect().top) < 5)).toBe(true);
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
});

test("a page is printed whole, also while the rest of it waits to be laid out", async ({ tab }) => {
  await tab.open("/two");
  await tab.page.evaluate(() => {
    new MutationObserver((_, o) => {
      if (!document.querySelector("main[data-page=long]")) return;
      o.disconnect();
      requestAnimationFrame(() => {
        const waits = () => document.querySelectorAll('main [style*="content-visibility"]').length;
        const before = waits();
        dispatchEvent(new Event("beforeprint"));
        (self as any).printed = [before > 100, waits()];
      });
    }).observe(document, { childList: true, subtree: true });
  });
  await tab.goes("/long", "long");
  await expect.poll(() => tab.page.evaluate(() => (self as any).printed)).toEqual([true, 0]);
});

test("the ids of a page are not taken for what the tab holds under those names", async ({ tab }) => {
  for (const land of [true, false]) {
    await tab.open(land ? "/clash/ids" : "/stay/a");
    tab.why.length = 0;
    if (!land) await tab.goes("/clash/ids", "clash-ids");
    await tab.press("ids");
    await tab.count("ids", 1);
    await expect.poll(() => tab.page.evaluate(() => (self as any).told.at(-1))).toBe("stay /clash/ids clash-ids");
    // (also where the page that comes has messages of its own, and islands)
    for (const [to, name] of [["/clash/ids", "clash-ids"], ["/isle", "isle"], ["/clash/ids", "clash-ids"], ["/two", "two"]] as const) {
      const asks = tab.page.waitForRequest((it) => it.url().includes("__borgo=nav&"));
      await tab.goes(to, name);
      // (it knows the messages the document came with, and does not ask for them again)
      expect((await asks).url()).toContain("__borgo_i18n=");
      if (name === "clash-ids") expect(await tab.page.evaluate(() => [...document.querySelectorAll("main h2")].map((el) => el.textContent === el.id))).toEqual(Array(9).fill(true));
    }
    await expect(tab.page).toHaveTitle("Two");
    expect([await tab.same(), tab.documents(), tab.why]).toEqual([true, [], []]);
  }
});

// (a picture's or a form's `name` is a property of the document, and hides its own)
test("a page that hides what the document answers to is left as any other, or by a document", async ({ tab }) => {
  for (const name of ["title", "head", "body", "activeElement", "cookie", "querySelector", "querySelectorAll", "getElementById", "createElement"]) {
    await tab.open("/two");
    await tab.page.evaluate((to) => {
      const link = document.querySelector<HTMLAnchorElement>('[data-to="/plain"]')!;
      link.href = to;
      setTimeout(() => link.click());
    }, "/clash/names?name=" + name);
    await tab.page.waitForFunction(() => location.pathname === "/clash/names" && !!Document.prototype.querySelector.call(document, "[data-page=clash-names] img"));
    // (its own components may be without what they ask the document for, as in a document; and it may have become one just now)
    await tab.page.waitForTimeout(400);
    await tab.page.waitForFunction(() => document.readyState === "complete" && !!Document.prototype.querySelector.call(document, "[data-page=clash-names] img"));
    await tab.page.evaluate(() => void setTimeout(() => (Document.prototype.querySelector.call(document, '[data-to="/two"]') as HTMLElement).click()));
    // (asked by the prototype: Playwright's own look at a page asks the document, and in WebKit it is given the picture)
    await expect.poll(() => tab.page.evaluate(() => [location.pathname, (Document.prototype.querySelector.call(document, "main[data-page]") as HTMLElement | null)?.dataset.page]).catch(() => null)).toEqual(["/two", "two"]);
    await expect(tab.page).toHaveTitle("Two");
    tab.wrong.length = 0;
  }
});

test("a page's file is asked for ahead once, however often the page is shown", async ({ tab }) => {
  await tab.open("/");
  for (let i = 0; i < 3; i++) await tab.goes("/two", "two"), await tab.goes("/slow", "slow");
  const files = await tab.page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>("link[rel=modulepreload]")].map((el) => el.href));
  expect(files.length).toBe(new Set(files).size);
  expect(files.length).toBeLessThan(4);
});

test("between hydrated pages too a page is at its top, or where it was left, at once where scrolling is animated", async ({ tab }) => {
  await tab.open("/hyd");
  await tab.page.addStyleTag({ content: "html { scroll-behavior: smooth }" });
  // every place the page is seen in, once it has begun to move
  const seen = (until: string) => tab.page.evaluate((until) => {
    const at: number[] = ((self as any).seen = []);
    const look = () => { at.push(Math.round(scrollY)); if (at.length < 40) requestAnimationFrame(look); };
    new MutationObserver((_, o) => {
      if (!document.querySelector(`main[data-page=${until}]`)) return;
      o.disconnect();
      // (it is moved a frame or two after it is drawn)
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(look)));
    }).observe(document, { childList: true, subtree: true, attributes: true });
  }, until);
  const places = async () => {
    await expect.poll(() => tab.page.evaluate(() => (self as any).seen.length)).toBe(40);
    return tab.page.evaluate(() => [...new Set((self as any).seen)]);
  };
  const left = await tab.page.evaluate(() => (scrollTo({ top: 1200, behavior: "instant" }), scrollY));
  await seen("hyd2");
  await tab.goes("/hyd2", "hyd2");
  expect(await places()).toEqual([0]);
  await seen("hyd");
  await tab.page.goBack();
  await tab.shows("hyd");
  expect(await places()).toEqual([left]);
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
});

test("the islands of a hydrated page stay its own when a page with islands was asked for and given up", async ({ tab }) => {
  const held = await hold(tab.page, /islands-client/);
  await tab.open("/hyd2");
  const bells = () => tab.page.evaluate(() => (self as any).bells);
  await expect.poll(bells).toBe(1);
  const file = tab.page.waitForResponse(/islands-client/);
  await late.meanwhile(async () => {
    await tab.click("/isle");
    await held.asked;
    await tab.click("/slow");
    await held.go();
    await file;
    await tab.page.waitForTimeout(150);
    await tab.shows("hyd2");
    expect(await bells()).toBe(1);
  });
  await tab.shows("slow");
  await tab.goes("/isle", "isle");
  await tab.ring("isle");
  await expect(tab.page.locator('[data-bell="isle"]')).toHaveText("Hello 1");
});
test("a form of a hydrated page answered after a page by data has taken its place: that page is read again, and stays", async ({ tab }) => {
  await tab.open("/hyd2");
  await hydrated(tab.page);
  const form = await hold(tab.page, (url) => url.pathname === "/hyd2");
  await tab.page.locator('[name="b"]').click();
  await form.asked;
  await tab.goes("/two", "two");
  await form.go();
  await expect.poll(() => tab.data()).toEqual(["/two", "/two"]);
  await tab.page.waitForTimeout(300);
  await tab.shows("two");
  expect([tab.documents(), await tab.same(), tab.data()]).toEqual([[], true, ["/two", "/two"]]);
  await tab.press("two");
  await tab.count("two", 1);
  await tab.page.goBack();
  await tab.shows("hyd2");
});

// ---- what changes the data of the page on screen (step 8)
class Tasks {
  constructor(readonly tab: Tab) {}
  toggle = async (id: string, how = "") => {
    await this.tab.page.evaluate((how) => void (document.body.dataset.how = how), how);
    await hydrated(this.tab.page.locator(`[data-task="${id}"]`));
    await this.tab.page.locator(`[data-task="${id}"]`).click();
  };
  shown = async () => (await this.tab.page.locator("[data-task]").allTextContents()).join();
  // what the server wrote in the page, outside every client component
  stored = () => this.tab.page.locator("#stored").textContent();
  still = () => expect(this.tab.page.locator("[data-mutation]")).not.toHaveText("pending");
  // (the app is one for all tests)
  empty = async () => {
    const now = (await (await fetch(app.base + "/api/tasks")).json()) as Record<string, boolean>;
    for (const id of Object.keys(now).filter((id) => now[id])) await fetch(`${app.base}/api/tasks/${id}`, { method: "POST", headers: { Origin: app.base } });
  };
}
const NONE = '{"one":false,"two":false}', ONE = '{"one":true,"two":false}';

test("a mutation on a page by data: the change is shown, the page is read again where it stands, and nothing of the visitor's is lost", async ({ tab }) => {
  const { page } = tab, tasks = new Tasks(tab);
  await tasks.empty();
  await tab.open("/");
  await tab.goes("/tasks", "tasks");
  await tab.press("tasks");
  await page.locator("#note").fill("typed");
  await page.locator("[data-note]").fill("in a component");
  await page.evaluate(() => { (self as any).was = [...document.querySelectorAll("main, [data-task], #note")]; scrollTo(0, 120); });
  tab.asked = [];
  // (the field keeps the focus: the page is changed under who writes)
  await page.locator("#note").focus();
  const sent = await hold(page, /\/api\/tasks\/one/);
  await page.evaluate(() => (document.querySelector('[data-task="one"]') as HTMLElement).click());
  await sent.asked;
  expect([await tasks.shown(), await tasks.stored()]).toEqual(["one true,two false", NONE]);
  await sent.go();
  await expect(page.locator("#stored")).toHaveText(ONE);
  await tasks.still();
  expect([await tasks.shown(), tab.data(), tab.documents(), await tab.same(), await tab.scroll()]).toEqual(["one true,two false", ["/tasks"], [], true, 120]);
  expect(await page.evaluate(() => [(self as any).was.every((el: Element) => el.isConnected), document.activeElement!.id, (document.querySelector("#note") as HTMLInputElement).value, (document.querySelector("[data-note]") as HTMLInputElement).value])).toEqual([true, "note", "typed", "in a component"]);
  await tab.count("tasks", 1);
  // refused: taken back, and nothing is read. Nothing of this page's: nothing is read either. Not told: read
  tab.asked = [];
  await tasks.toggle("two", "refused");
  await expect(page.locator("[data-mutation]")).toHaveText("refused");
  expect([await tasks.shown(), tab.data()]).toEqual(["one true,two false", []]);
  await tasks.toggle("two", "untold");
  await expect(page.locator("#stored")).toHaveText('{"one":true,"two":true}');
  expect([tab.data(), tab.documents()]).toEqual([["/tasks"], []]);
  // the same page by its own word
  await tasks.empty();
  await hydrated(page.locator('[data-go=""]'));
  await page.locator('[data-go=""]').click();
  await expect(page.locator("#stored")).toHaveText(NONE);
  await tab.count("tasks", 1);
  expect([await tasks.shown(), tab.documents(), await tab.same()]).toEqual(["one false,two false", [], true]);
});

test("a mutation on the page a visitor landed on: it is read again once nothing is typed in it, and no document is loaded", async ({ tab }) => {
  const { page } = tab, tasks = new Tasks(tab);
  await tasks.empty();
  await tab.open("/tasks", true);
  await page.locator("#note").fill("typed");
  await tasks.toggle("one");
  await tasks.still();
  await page.waitForTimeout(400);
  // (asked for, and let go of: it would have been drawn anew. The change stays on screen)
  expect([await tasks.shown(), await tasks.stored(), await page.locator("#note").inputValue(), await tab.same()]).toEqual(["one true,two false", NONE, "typed", true]);
  await page.locator("#note").fill("");
  await page.locator("#note").blur();
  await expect(page.locator("#stored")).toHaveText(ONE);
  expect([await tasks.shown(), tab.documents(), await tab.same()]).toEqual(["one true,two false", [], true]);
  // and from here on where it stands
  await tab.press("tasks");
  await page.locator("#note").fill("typed");
  await tasks.toggle("one");
  await expect(page.locator("#stored")).toHaveText(NONE);
  await tab.count("tasks", 1);
  expect([await page.locator("#note").inputValue(), tab.documents()]).toEqual(["typed", []]);
});

test("a page that cannot be read again after a mutation stays as it is; one of another build is loaded, once nothing is typed in it", async ({ tab }) => {
  const { page } = tab, tasks = new Tasks(tab);
  await tasks.empty();
  await tab.open("/");
  await tab.goes("/tasks", "tasks");
  await page.locator("#note").fill("typed");
  const lines = (...all: unknown[]) => all.map((line) => JSON.stringify(line) + "\n").join("");
  const type = "application/x-borgo-nav; charset=utf-8";
  const answers: [string, object | null][] = [
    ["not reached", null],
    ["an error", { status: 500, contentType: type, body: lines(["borgo", 1, "abcdefgh", app.build, "", {}], ["load", "abcdefgh", "error"]) }],
    ["an error by its line", { status: 200, contentType: type, body: lines(["borgo", 1, "abcdefgh", app.build, "", {}], ["load", "abcdefgh", "error"]) }],
    ["sent to a sign-in", { status: 200, contentType: type, body: lines(["borgo", 1, "abcdefgh", app.build, "", {}], ["go", "abcdefgh", "/two"]) }],
    ["gone", { status: 404, contentType: type, body: lines(["borgo", 1, "abcdefgh", app.build, "_404.tsx", { tpl: "x", t: {} }], ["n", "abcdefgh", "gone"], ["z", "abcdefgh", 2]) }],
    ["a proxy's page", { status: 200, contentType: "text/html", body: "<h1>wait</h1>" }],
  ];
  let how: object | null = null;
  await page.route("**/tasks?__borgo=nav*", (route) => (how ? route.fulfill(how) : route.abort()));
  for (const [name, answer] of answers) {
    how = answer;
    const asked = tab.data().length;
    await tasks.toggle("one", "slowish");
    await expect.poll(() => tab.data().length, name).toBeGreaterThan(asked);
    await tasks.still();
    await page.waitForTimeout(100);
    expect([name, await tasks.stored(), await page.locator("#note").inputValue(), tab.documents(), await tab.same()]).toEqual([name, NONE, "typed", [], true]);
  }
  // (nor is it loaded once nothing is typed in it: what was answered is no reason to)
  await page.locator("#note").fill("");
  await page.locator("#note").blur();
  how = answers[2]![1];
  await tasks.toggle("one");
  await tasks.still();
  await page.waitForTimeout(400);
  expect([await tasks.stored(), tab.documents(), await tab.same()]).toEqual([NONE, [], true]);
  await page.locator("#note").fill("typed");
  how = { status: 200, contentType: type, body: lines(["borgo", 1, "abcdefgh", "another", "", {}], ["load", "abcdefgh", "build"]) };
  await tasks.toggle("two");
  await tasks.still();
  await page.waitForTimeout(500);
  expect([await page.locator("#note").inputValue(), tab.documents(), await tab.same()]).toEqual(["typed", [], true]);
  await page.locator("#note").fill("");
  await page.locator("#note").blur();
  await expect.poll(tab.documents).toEqual(["/tasks"]);
  await expect(page.locator("#stored")).toContainText('"two":true');
  tab.wrong = [];
});

test("a mutation and a navigation: the page that was asked for before the answer is read once more, and a reading gives way to a click", async ({ tab }) => {
  const { page } = tab, tasks = new Tasks(tab);
  await tasks.empty();
  await tab.open("/");
  await tab.goes("/tasks", "tasks");
  tab.asked = [];
  // (the next page is asked for before the change is sent, and answered after the change is)
  let sent = await hold(page, /\/api\/tasks\/one/);
  await late.meanwhile(async () => {
    await tasks.toggle("one");
    await sent.asked;
    await tab.click("/tasksslow");
    await expect.poll(() => tab.data()).toEqual(["/tasksslow"]);
    const stored = page.waitForResponse(/\/api\/tasks\/one/);
    await sent.go();
    await stored;
  });
  await tab.shows("tasksslow");
  await expect(page.locator("#stored")).toHaveText(ONE);
  await expect.poll(() => tab.data()).toEqual(["/tasksslow", "/tasksslow"]);
  expect([await tasks.shown(), tab.documents()]).toEqual(["one true,two false", []]);
  // the reading is on its way, and the visitor goes
  tab.asked = [];
  await tasks.toggle("one");
  await expect.poll(() => tab.data()).toEqual(["/tasksslow"]);
  await tab.goes("/two", "two");
  await page.waitForTimeout(600);
  await tab.shows("two");
  expect([tab.data(), tab.documents(), await tab.same()]).toEqual([["/tasksslow", "/two"], [], true]);
  // a change belongs to its page: another one of the same component starts from the server's word
  await tab.goes("/tasks", "tasks");
  sent = await hold(page, /\/api\/tasks\/one/);
  await tasks.toggle("one");
  await sent.asked;
  expect(await tasks.shown()).toBe("one true,two false");
  await tab.goes("/tasks2", "tasks2");
  expect(await tasks.shown()).toBe("one false,two false");
  await sent.go();
  await expect(page.locator("#stored")).toHaveText(ONE);
});

test("a slot that waits shows its Loading, and where it waits again what it showed, while the page beside it is there at once", async ({ tab }) => {
  const { page } = tab;
  const now = () => page.evaluate(() => [document.querySelector("main")!.dataset.page, document.getElementById("loading")?.textContent, document.getElementById("drawn")?.textContent.replace(/\d+/, ""), (document.getElementById("in-side") as HTMLInputElement | null)?.value]);
  const drawn = () => page.locator("#drawn").textContent();
  await tab.open("/");
  await late.meanwhile(async () => {
    await tab.goes("/seg/a", "seg-a");
    expect(await now()).toEqual(["seg-a", "loading", undefined, undefined]);
  });
  await expect(page.locator("#drawn")).toBeVisible();
  expect(await now()).toEqual(["seg-a", undefined, "drawn ", ""]);
  await page.locator("#in-side").fill("typed");
  await tab.press("side");
  const first = await drawn();
  await late.meanwhile(async () => {
    await tab.goes("/seg/b", "seg-b");
    expect([await now(), await drawn()]).toEqual([["seg-b", undefined, "drawn ", "typed"], first]);
  });
  await expect(page.locator("#drawn")).not.toHaveText(first!);
  expect(await now()).toEqual(["seg-b", undefined, "drawn ", "typed"]);
  await tab.count("side", 1);
  expect([tab.documents(), await tab.same()]).toEqual([[], true]);
});

test("a document loaded instead is counted by the front, with why", async ({ tab }) => {
  await tab.open("/");
  for (const [to, why] of [["/entry", "entry"], ["/throws", "error"]] as const) {
    await tab.click(to);
    await expect.poll(tab.documents).toEqual([to]);
    // (there, and not only asked for: one navigation begun over another that has not ended is given up by the browser)
    await tab.page.waitForURL(app.base + to);
    expect(tab.why.splice(0)).toEqual([why]);
    await tab.open("/");
  }
  // (nobody without the token of the metrics is told)
  expect((await tab.page.request.get(app.base + "/two?__borgo=nav", { headers: { "X-Borgo-Nav": "cold" } })).status()).toBe(204);
});

// what each transition was told, and which page was on screen before and after its picture; `hold`: the callback waits for it
const transitions = (page: Page) =>
  page.addInitScript(() => {
    const all: unknown[] = ((self as any).pictures = []);
    const start = document.startViewTransition.bind(document);
    const name = () => document.querySelector("main")?.getAttribute("data-page");
    (document as any).startViewTransition = (arg: any) => {
      const update = arg.update ?? arg, one: unknown[] = [...(arg.types ?? []), name()];
      all.push(one);
      const run = () => (update(), void one.push(name(), Math.round(scrollY)));
      const held = (self as any).hold as Promise<void> | undefined;
      return start(arg.update ? { ...arg, update: () => (held ? held.then(run) : run()) } : () => (held ? held.then(run) : run()));
    };
  });
const pictures = (page: Page) => page.evaluate(() => (self as any).pictures.splice(0));

test("view transitions: between two pages that ask for them, of either kind, the picture is of the page where it is read", async ({ tab }) => {
  const { page } = tab;
  await transitions(page);
  await tab.open("/vt/a");
  await tab.goes("/vt/b", "vt-b");
  expect(await pictures(page)).toEqual([["forward", "vt-a", "vt-b", 0]]);
  await tab.press("vt-b");
  await tab.goes("/vt/a", "vt-a");
  await page.evaluate(() => scrollTo(0, 900));
  await page.waitForTimeout(150);
  await tab.goes("/vt/hyd", "vt-hyd");
  await page.goBack();
  await tab.shows("vt-a");
  await expect.poll(tab.scroll).toBe(900);
  expect(await pictures(page)).toEqual([["forward", "vt-b", "vt-a", 0], ["forward", "vt-a", "vt-hyd", 0], ["back", "vt-hyd", "vt-a", 900]]);
  // one of the two does not ask; the same page; the visitor asked for less motion
  await tab.goes("/vt/off", "vt-off");
  await tab.goes("/vt/a", "vt-a");
  await tab.goes("/two", "two");
  await tab.goes("/hyd", "hyd");
  await tab.goes("/two", "two");
  await tab.goes("/vt/hyd", "vt-hyd");
  await tab.goes("/two", "two");
  await tab.goes("/vt/a", "vt-a");
  await tab.click("/vt/a");
  await page.waitForTimeout(200);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tab.goes("/vt/b", "vt-b");
  await tab.goes("/vt/hyd", "vt-hyd");
  await tab.goes("/vt/a", "vt-a");
  expect([await pictures(page), tab.documents(), await tab.same()]).toEqual([[], [], true]);
});

test("a view transition that begins while a page is still being laid out, and a page that comes while one runs", async ({ tab }) => {
  const { page } = tab;
  await tab.open("/two");
  await tab.goes("/vt/off", "vt-off");
  const cuts: (number | false)[] = [];
  for (let i = 0; i < 6; i++) {
    // a transition, and at once a page that is not to be cut
    await page.evaluate(async () => {
      // (it runs for as long as the page takes to come)
      const long = new CSSStyleSheet();
      long.replaceSync("::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 20s !important }");
      document.adoptedStyleSheets = [long];
      const go = async (to: string, name: string) => {
        document.querySelector<HTMLElement>(`[data-to="${to}"]`)!.click();
        for (let i = 0; i < 1000 && !document.querySelector(`main[data-page="${name}"]`); i++) await new Promise((r) => setTimeout(r, 2));
      };
      await go("/vt/a", "vt-a");
      await go("/vt/b", "vt-b");
      await go("/long", "long");
      (self as any).cut = document.documentElement.matches(":active-view-transition") && document.querySelectorAll('[style*="content-visibility"]').length;
      document.adoptedStyleSheets = [];
    });
    // (0: one ran, and nothing was cut under it. false: none ran when it was looked at)
    cuts.push(await page.evaluate(() => (self as any).cut));
    await tab.press("long");
    await page.waitForTimeout(400);
    // the page is cut, and the app begins one of its own on it
    await tab.goes("/vt/off", "vt-off");
    const waiting = await page.evaluate(async () => {
      document.querySelector<HTMLElement>('[data-to="/long"]')!.click();
      for (let i = 0; i < 1000 && !document.querySelector("main[data-page=long]"); i++) await new Promise((r) => setTimeout(r, 2));
      const waits = document.querySelectorAll('[style*="content-visibility"]').length;
      await document.startViewTransition(() => {}).finished;
      return waits;
    });
    expect(waiting).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => document.querySelectorAll('[style*="content-visibility"]').length)).toBe(0);
    await tab.press("long");
    await tab.goes("/vt/off", "vt-off");
  }
  expect(cuts).toEqual([0, 0, 0, 0, 0, 0]);
  expect([await tab.same(), tab.documents()]).toEqual([true, []]);
});

test("a navigation that comes between a view transition and its picture has the page, whatever the kinds", async ({ tab }) => {
  const { page } = tab;
  await transitions(page);
  for (const [from, first, then, name] of [
    ["/vt/a", "/vt/b", "/two", "two"],
    ["/vt/a", "/vt/hyd", "/two", "two"],
    ["/vt/a", "/vt/hyd", "/hyd", "hyd"],
    ["/vt/hyd", "/vt/a", "/two", "two"],
    ["/vt/hyd", "/vt/a", "/hyd", "hyd"],
  ] as const) {
    await tab.open(from);
    // (the browser does not draw while a transition waits, and gives it up after some seconds: this one is let go of)
    await page.evaluate(() => void ((self as any).hold = new Promise<void>((go) => ((self as any).go = go))));
    await tab.click(first);
    await expect.poll(() => page.evaluate(() => (self as any).pictures.length), first).toBe(1);
    await page.evaluate(() => delete (self as any).hold);
    await tab.click(then);
    await page.waitForTimeout(400);
    expect([from + first + then, tab.documents()]).toEqual([from + first + then, []]);
    await page.evaluate(() => (self as any).go());
    await page.waitForTimeout(200);
    const way = `${from} ${first} ${then}`;
    expect([way, await page.evaluate(() => [...document.querySelectorAll("main")].map((el) => el.getAttribute("data-page"))), await tab.same(), tab.documents()]).toEqual([way, [name], true, []]);
    await tab.at(then);
    await tab.press(name);
    await tab.count(name, 1);
    await tab.goes("/", "home");
    await tab.press("home");
    await tab.count("home", 1);
  }
});

test("a mutation on a page that a translation has rewritten: it is drawn anew, and not under who types in it", async ({ tab }) => {
  const { page } = tab, tasks = new Tasks(tab);
  await tasks.empty();
  await tab.open("/");
  await tab.goes("/tasks", "tasks");
  await page.evaluate(() => {
    const font = document.createElement("font"), text = document.querySelector("#stored")!.firstChild!;
    text.replaceWith(font);
    font.append(text);
  });
  await page.locator("#note").fill("typed");
  await tasks.toggle("one");
  await tasks.still();
  await page.waitForTimeout(400);
  expect([await page.locator("#note").inputValue(), await tasks.stored(), await tasks.shown()]).toEqual(["typed", NONE, "one true,two false"]);
  await page.locator("#note").fill("");
  await page.locator("#note").blur();
  await expect(page.locator("#stored")).toHaveText(ONE);
  expect([await page.locator("#stored font").count(), tab.documents(), await tab.same()]).toEqual([0, [], true]);
});

test("an answer older than a change does not take the change off the screen, and a page that comes while one is made is read again", async ({ tab }) => {
  const { page } = tab, tasks = new Tasks(tab);
  await tasks.empty();
  await tab.open("/");
  await tab.goes("/tasks", "tasks");
  // (revalidate(): answered at once by the server, and held up until after the change)
  let first = true, read = () => {}, open = () => {}, given = () => {};
  const isRead = new Promise<void>((done) => (read = done)), isOpen = new Promise<void>((done) => (open = done)), isGiven = new Promise<void>((done) => (given = done));
  await page.route("**/tasks?__borgo=nav*", async (route) => {
    if (!first) return route.continue();
    first = false;
    const response = await route.fetch();
    read();
    await isOpen;
    // (the page may have given it up meanwhile)
    await route.fulfill({ response }).catch(() => {});
    given();
  });
  await page.evaluate(() => {
    const seen: string[] = ((self as any).seen = []);
    new MutationObserver(() => seen.push(document.querySelector('[data-task="one"]')!.textContent!)).observe(document.querySelector("main")!, { subtree: true, childList: true, characterData: true });
  });
  await hydrated(page.locator('[data-go=""]'));
  await page.locator('[data-go=""]').click();
  await isRead;
  const changed = page.waitForResponse((one) => /\/api\/tasks\/one/.test(one.url()));
  await tasks.toggle("one");
  await changed;
  await page.waitForTimeout(100);
  open();
  await isGiven;
  await expect(page.locator("#stored")).toHaveText(ONE);
  await page.waitForTimeout(150);
  // (what the button said, one thing after the other)
  const seen = () => page.evaluate(() => ((self as any).seen as string[]).filter((one, i, all) => one !== all[i - 1]));
  expect(await seen()).toEqual(["one true"]);
  // taken by the server, whose next word is that nothing changed: that is what is shown
  await page.evaluate(() => void ((self as any).seen.length = 0));
  await tasks.toggle("one", "lost");
  await expect.poll(seen).toEqual(["one false", "one true"]);
  expect(await tasks.shown()).toBe("one true,two false");
  // the page on screen has none of what changed, and the one on its way may have
  tab.asked = [];
  await page.evaluate(() => void (document.body.dataset.how = "slowother"));
  // (asked before the change is stored, and there after it)
  const sent = await hold(page, /\/api\/tasks\/two/);
  await late.meanwhile(async () => {
    await hydrated(page.locator("[data-plain]"));
    await page.locator("[data-plain]").click();
    await sent.asked;
    await tab.click("/untaggedslow");
    await expect.poll(() => tab.data()).toEqual(["/untaggedslow"]);
    const stored = page.waitForResponse(/\/api\/tasks\/two/);
    await sent.go();
    await stored;
  });
  await tab.shows("untaggedslow");
  await expect.poll(() => tab.data()).toEqual(["/untaggedslow", "/untaggedslow"]);
});

test("revalidate() of a page whose server is not there leaves it; navigate() goes by data", async ({ tab }) => {
  await tab.open("/");
  await hydrated(tab.page.locator('[data-go="/two"]'));
  await tab.page.locator('[data-go="/two"]').click();
  await tab.shows("two");
  expect([await tab.same(), tab.data()]).toEqual([true, ["/two"]]);
  await tab.goes("/hyd", "hyd");
  await tab.goes("/", "home");
  await hydrated(tab.page.locator('[data-go="/two"]'));
  await tab.page.locator('[data-go="/two"]').click();
  await tab.shows("two");
  expect(await tab.same()).toBe(true);
  await tab.goes("/", "home");
  await tab.press("home");
  tab.asked = [];
  await hydrated(tab.page.locator('[data-go=""]'));
  await tab.page.locator('[data-go=""]').click();
  await expect.poll(() => tab.data()).toEqual(["/"]);
  await tab.page.route("**/?__borgo=nav*", (route) => route.abort());
  await hydrated(tab.page.locator('[data-go=""]'));
  await tab.page.locator('[data-go=""]').click();
  await expect.poll(() => tab.data()).toEqual(["/", "/"]);
  await tab.page.waitForTimeout(200);
  await tab.count("home", 1);
  expect([tab.documents(), await tab.same()]).toEqual([[], true]);
});
test("a form of a page by data posts and loads a document, with the visitor's token in it", async ({ tab }) => {
  for (const from of ["/form", "/hyd"]) {
    await tab.open("/form");
    await tab.open(from);
    if (from !== "/form") await tab.goes("/form", "form");
    await tab.page.locator('[name="q"]').fill("typed");
    await tab.page.locator("#send").click();
    await expect(tab.page.locator("#said")).toHaveText("typed");
  }
});

test("a reload in the middle of a history of pages by data, and the steps before and after it", async ({ tab }) => {
  await tab.open("/");
  await tab.goes("/tall", "tall");
  await tab.page.evaluate(() => scrollTo(0, 1500));
  await tab.page.waitForTimeout(150);
  await tab.goes("/two", "two");
  await tab.goes("/hyd", "hyd");
  await tab.page.goBack();
  await tab.shows("two");
  await tab.page.reload();
  await tab.page.waitForFunction(() => (self as any).__bt?.on);
  await tab.mark();
  await tab.page.goBack();
  await tab.shows("tall");
  await expect.poll(tab.scroll).toBe(1500);
  await tab.page.reload();
  await tab.page.waitForFunction(() => (self as any).__bt?.on);
  await expect.poll(tab.scroll).toBe(1500);
  await tab.page.goForward();
  await tab.shows("two");
  await tab.page.goForward();
  await tab.shows("hyd");
  await tab.press("hyd");
  await tab.count("hyd", 1);
});
test("a step through history before the router is there, or where its file never comes, shows the page of its address", async ({ tab }) => {
  await tab.open("/");
  await tab.goes("/two", "two");
  await tab.goes("/hyd", "hyd");
  await tab.page.goBack();
  await tab.shows("two");
  await tab.page.route(/\/assets\/nav-/, (route) => route.abort());
  await tab.page.reload();
  await tab.shows("two");
  await tab.page.waitForTimeout(150);
  await tab.page.evaluate(() => history.back());
  await tab.shows("home");
  await tab.at("/");
  // and its links are links
  tab.asked = [];
  await tab.click("/two");
  await tab.shows("two");
  expect([tab.documents(), tab.data()]).toEqual([["/two"], []]);
  tab.wrong = [];
});
test("leaving while parts are on their way is leaving: the page is not loaded again over it", async ({ tab }) => {
  await tab.page.route("**/note.txt", async (route) => {
    await new Promise((done) => setTimeout(done, 1200));
    await route.continue();
  });
  for (const from of ["/", "/hyd"]) {
    await tab.open(from);
    await tab.goes("/late", "late");
    await tab.page.evaluate(() => void location.assign("/note.txt"));
    await tab.page.waitForURL("**/note.txt");
    expect(tab.documents()).toEqual(["/note.txt"]);
  }
});
test("back from another document: the page is there, alive, from the browser's cache or loaded", async ({ tab }) => {
  for (const from of ["/two", "/hyd"]) {
    await tab.open("/");
    await tab.goes("/late", "late");
    await expect(tab.page.locator("#part")).toBeVisible();
    await tab.goes(from, from.slice(1));
    await tab.page.goto(app.base + "/note.txt");
    await tab.page.goBack();
    await tab.shows(from.slice(1));
    await tab.press(from.slice(1));
    await tab.count(from.slice(1), 1);
    await tab.page.waitForFunction(() => (self as any).__bt?.on);
    await tab.page.goBack();
    await tab.shows("late");
    await expect(tab.page.locator("#part")).toBeVisible();
    await tab.goes("/hyd2", "hyd2");
  }
});
test("an address of both kinds is the page the server says", async ({ tab }) => {
  await tab.open("/two");
  await tab.goes("/x/server", "xserver");
  expect(await tab.same()).toBe(true);
  await tab.goes("/x/any", "slug");
  expect(await tab.same()).toBe(true);
  await tab.goes("/x/server", "xserver");
  // (a document, from here)
  await tab.page.waitForFunction(() => (self as any).__bt?.on);
  await tab.press("xserver");
  await tab.count("xserver", 1);
  await tab.goes("/none/such", "none");
  await tab.at("/none/such");
  await tab.goes("/slowhyd", "slowhyd");
});

// (borgo's documents are no-store, which the browsers do not keep, and the headless ones keep none: told by the events)
test("a page the browser kept: what was fetched ahead is gone, what was on its way is not taken up, and a page that had broken off is loaded, once", async ({ tab }) => {
  const { page } = tab;
  const left = () => page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  const back = () => page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  for (const from of ["/", "/hyd"]) {
    await tab.open(from);
    await tab.goes("/two", "two");
    await page.locator('[data-to="/who"]').hover();
    await expect.poll(() => tab.data()).toEqual(["/two", "/who"]);
    await left();
    await page.context().addCookies([{ name: "user", value: "ada", url: app.base }]);
    await back();
    await tab.click("/who");
    await expect(page.locator("#who")).toHaveText("ada");
    // a click whose answer was on its way
    await late.meanwhile(async () => {
      const before = tab.times("/slow");
      await tab.click("/slow");
      await expect.poll(() => tab.times("/slow")).toBe(before + 1);
      await left();
      await back();
    });
    await page.waitForTimeout(900);
    await tab.shows("who");
    await tab.goes("/two", "two");
    await tab.press("two");
    await tab.count("two", 1);
    expect([await tab.same(), tab.documents()]).toEqual([true, []]);
    await page.context().clearCookies();
  }
  // the connection of an answer is closed with the page: the parts still to come do not, and it is loaded again
  await page.route(/broken\?.*__borgo=nav/, async (route) => {
    const res = await route.fetch();
    const lines = (await res.text()).split("\n");
    await route.fulfill({ response: res, body: lines.slice(0, lines.findIndex((line) => line.startsWith('["n"')) + 1).join("\n") + "\n" });
  });
  await tab.open("/");
  // (the visitor has clicked on already, and leaves by it)
  await page.route("**/note.txt", () => new Promise(() => {}));
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      if (document.querySelector("main")?.dataset.page !== "broken") return;
      seen.disconnect();
      document.querySelector<HTMLElement>('[data-to="/note.txt"]')!.click();
      // (from the page itself: Playwright waits for the page it is on the way to)
      setTimeout(() => {
        stop();
        for (const type of ["pagehide", "pageshow"]) dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
      }, 2500);
    });
    seen.observe(document, { childList: true, subtree: true });
  });
  await tab.click("/broken");
  await expect.poll(tab.documents).toEqual(["/note.txt"]);
  await page.waitForTimeout(250);
  expect(tab.documents()).toEqual(["/note.txt"]);
  await expect.poll(tab.documents).toEqual(["/note.txt", "/broken"]);
  await expect(page.locator("#part")).toHaveText("part");
  await page.waitForTimeout(150);
  expect(tab.documents()).toEqual(["/note.txt", "/broken"]);
});

test("a page that is kept, with parts of its visitor, is there from its copy, and its parts are the visitor's", async ({ tab }) => {
  const { page } = tab;
  const text = (id: string) => page.evaluate((id) => document.getElementById(id)?.textContent, id);
  // (the copies are made by whoever comes first, who waits for the loaders)
  await tab.open("/shop/a");
  await tab.goes("/shop/b", "shop-b");
  await tab.goes("/shop/a", "shop-a");
  await hydrated(page.locator('[data-as="ada"]'));
  await page.locator('[data-as="ada"]').click();
  await expect(page.locator("body")).toHaveAttribute("data-as", "ada");
  // somebody else now, whose first page is a document
  await tab.open("/shop/a");
  await expect(page.locator("#hello")).toHaveText("hello ada");
  // (the first page by data takes the document's place whole: what is kept is from there on)
  await tab.goes("/shop/b", "shop-b");
  await tab.goes("/shop/a", "shop-a");
  await hydrated(page.locator("[data-side]"));
  await page.locator("[data-side]").click();
  await page.locator("[data-side-typed]").fill("typed");
  // while its loader could not answer; what is ready is there with the page, and what is not has its fallback
  await late.meanwhile(async () => {
    await tab.goes("/shop/b", "shop-b");
    expect([await text("hello"), (await text("basket"))?.startsWith("basket of ada"), await text("tardy")]).toEqual(["hello ada", true, "wait"]);
  });
  await expect(page.locator("#tardy")).toHaveText("late for ada");
  // an island of a part is as live as another
  const bell = page.locator('#basket [data-bell="shop-b"]');
  await hydrated(bell);
  await bell.click();
  await expect(bell).toContainText("1");
  await tab.press("shop-b");
  await tab.count("shop-b", 1);
  // and the layout they share is the one that was there
  expect([await page.locator("[data-side]").textContent(), await page.locator("[data-side-typed]").inputValue(), await tab.same(), tab.documents(), tab.why]).toEqual(["side 1", "typed", true, [], []]);
  await tab.goes("/shop/a", "shop-a");
  await expect(page.locator("#basket")).toContainText("basket of ada");
  expect([await tab.same(), await page.locator("#tardy").count()]).toEqual([true, 0]);
});
