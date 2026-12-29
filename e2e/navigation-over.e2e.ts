// A server page shown over another one, in a slot of a layout they share (docs/design/navigation-format.md, 7.8), in an
// app built and served as it is deployed with BORGO_NAVIGATION=1: what is under it stays as it was, every way in and out,
// and that whatever is in doubt is the document of its address.
// BORGO_E2E_OVER=<folder>: an app already built from the same files
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";

const program = fileURLToPath(new URL("../packages/borgo/test/navigation-client/served.ts", import.meta.url));
const given = process.env.BORGO_E2E_OVER;
let server: ChildProcess | undefined;
let app: { base: string; build: string };

base.beforeAll(async () => {
  base.setTimeout(240_000);
  server = spawn("bun", [program, ...(given ? [given] : [])], { env: { ...process.env, BORGO_SERVED_APP: "over", NODE_ENV: "production", BORGO_HOST: "127.0.0.1" }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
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
  base.setTimeout(60_000);
  if (!server || server.exitCode !== null) return;
  const gone = new Promise((done) => server!.once("exit", done));
  server.stdin!.end();
  await gone;
});

class Tab {
  // what was asked for by data, "<address> from <address>"; the documents; why a document was loaded
  data: string[] = [];
  documents: string[] = [];
  why: string[] = [];
  wrong: string[] = [];
  constructor(readonly page: Page) {
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== app.base) return;
      if (request.resourceType() === "document") return void this.documents.push(url.pathname);
      if (url.searchParams.get("__borgo") !== "nav") return;
      const why = request.headers()["x-borgo-nav"]!;
      if (why !== "1") return void this.why.push(why);
      const from = url.searchParams.get("__borgo_from");
      this.data.push(url.pathname + (from === null ? "" : ` from ${from}`));
    });
    page.on("pageerror", (error) => this.wrong.push(String(error)));
    page.on("console", (one) => one.type() === "error" && !/Failed to load resource/.test(one.text()) && this.wrong.push(one.text()));
  }
  async open(path: string) {
    await this.page.goto(app.base + path, { waitUntil: "load" });
    await this.page.waitForFunction(() => (self as any).__bt?.on);
    await this.page.evaluate(() => void ((self as any).same = true));
    this.data = [];
    this.documents = [];
  }
  same = () => this.page.evaluate(() => (self as any).same === true);
  // (by script and not by the mouse, which comes over a link first)
  click = (to: string) => this.page.evaluate((to) => document.querySelector(`[data-to="${to}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })), to);
  shows = (name: string) => expect(this.page.locator("main[data-page]")).toHaveAttribute("data-page", name);
  over = (name: string | null) => (name === null ? expect(this.page.locator("[data-over]")).toHaveCount(0) : expect(this.page.locator("[data-over]")).toHaveAttribute("data-over", name));
  at = (path: string) => expect.poll(() => this.page.evaluate(() => location.pathname)).toBe(path);
  press = (name: string) => this.page.locator(`[data-counter="${name}"]`).click();
  count = (name: string, n: number) => expect(this.page.locator(`[data-counter="${name}"]`)).toContainText(`${name} ${n}`);
  focus = () => this.page.evaluate(() => (document.activeElement as HTMLElement).dataset.to ?? document.activeElement!.textContent);
  // to the gallery by data, from another page: an answer drew it, and not the document's parser
  async comes() {
    await this.open("/two");
    await this.page.locator('[data-to="/photos"]').hover();
    await this.page.waitForTimeout(250);
    await this.click("/photos");
    await this.shows("photos");
    this.data = [];
  }
  // the page that is going to be under: something of the visitor's in it, scrolled, and the keyboard on a link
  async visitors(link = "/photos/1") {
    await this.press("photos");
    await this.page.locator("#typed").fill("kept");
    await this.page.evaluate((link) => document.querySelector<HTMLElement>(`[data-to="${link}"]`)!.focus({ preventScroll: true }), link);
    // (after that: Firefox goes to a field that was written in as the keyboard leaves it, on any page)
    await this.page.evaluate(() => scrollTo(0, 900));
    await expect.poll(this.scroll).toBe(900);
  }
  scroll = () => this.page.evaluate(() => Math.round(scrollY));
  // ...and it is all there
  async kept() {
    await this.shows("photos");
    await this.count("photos", 1);
    await expect(this.page.locator("#typed")).toHaveValue("kept");
    expect([await this.scroll(), await this.same(), this.documents, await this.page.title()]).toEqual([900, true, [], "Photos"]);
  }
}
const test = base.extend<{ tab: Tab }>({
  tab: async ({ page }, use) => {
    const tab = new Tab(page);
    await use(tab);
    expect(tab.wrong).toEqual([]);
  },
});

for (const by of ["a document", "an answer"])
test(`a link opens it over a page drawn by ${by}, at its own address, clicked at once or not; back closes it, forward opens it again`, async ({ tab }) => {
  await (by === "an answer" ? tab.comes() : tab.open("/photos"));
  await tab.visitors();
  await tab.click("/photos/1");
  await tab.over("photo");
  await tab.at("/photos/1");
  expect(tab.data).toEqual(["/photos/1 from /photos"]);
  await tab.kept();
  // the keyboard goes in, and comes back to where it was
  expect(await tab.focus()).toBe("photo");
  await tab.press("over");
  await tab.count("over", 1);
  await tab.page.goBack();
  await tab.over(null);
  await tab.at("/photos");
  await tab.kept();
  expect(await tab.focus()).toBe("/photos/1");
  await tab.page.goForward();
  await tab.over("photo");
  await tab.at("/photos/1");
  await tab.count("over", 0);
  await tab.kept();
  await tab.page.locator("[data-back]").click();
  await tab.over(null);
  await tab.kept();
  expect(tab.why).toEqual([]);
});

test("a mouse that comes to the link first asks once, and the click shows that", async ({ tab }) => {
  await tab.open("/photos");
  await tab.page.locator('[data-to="/photos/2"]').hover();
  await expect.poll(() => tab.data).toEqual(["/photos/2 from /photos"]);
  await tab.page.waitForTimeout(100);
  await tab.page.locator('[data-to="/photos/2"]').click();
  await tab.over("photo");
  await expect(tab.page.locator("#over-id")).toHaveText("2");
  expect([tab.data, tab.documents]).toEqual([["/photos/2 from /photos"], []]);
});

test("from one to another it is a page of its own in history; a link to the page under it, and Escape, close them all", async ({ tab }) => {
  for (const close of [() => tab.click("close"), () => tab.page.keyboard.press("Escape")]) {
    // (from elsewhere, or the steps forward of the round before count)
    await tab.open("/two");
    await tab.open("/photos");
    await tab.visitors();
    const entries = await tab.page.evaluate(() => history.length);
    await tab.click("/photos/1");
    await expect(tab.page.locator("#over-id")).toHaveText("1");
    await tab.press("over");
    await tab.page.locator("#over-typed").fill("mine");
    await tab.click("next");
    await expect(tab.page.locator("#over-id")).toHaveText("2");
    await tab.at("/photos/2");
    await tab.kept();
    await tab.page.goBack();
    await expect(tab.page.locator("#over-id")).toHaveText("1");
    await tab.page.goForward();
    await expect(tab.page.locator("#over-id")).toHaveText("2");
    await close();
    await tab.over(null);
    await tab.at("/photos");
    await tab.kept();
    expect(await tab.focus()).toBe("/photos/1");
    // (two were opened, and closing is no entry)
    expect(await tab.page.evaluate(() => history.length)).toBe(entries + 2);
    // and nothing of it goes on after that: the step was one
    await tab.page.waitForTimeout(250);
    await tab.at("/photos");
  }
});

test("Escape is one answer: where the app has taken a step back of its own, borgo takes none", async ({ tab }) => {
  await tab.open("/photos");
  await tab.click("/photos/1");
  await expect(tab.page.locator("#over-id")).toHaveText("1");
  await tab.click("next");
  await expect(tab.page.locator("#over-id")).toHaveText("2");
  await tab.page.evaluate(() => document.addEventListener("keydown", (event) => void (event.key === "Escape" && history.back()), { once: true }));
  await tab.page.keyboard.press("Escape");
  await expect(tab.page.locator("#over-id")).toHaveText("1");
  await tab.page.waitForTimeout(250);
  await tab.at("/photos/1");
  // (nor where the app says no)
  await tab.page.evaluate(() => document.addEventListener("keydown", (event) => event.preventDefault(), { once: true }));
  await tab.page.keyboard.press("Escape");
  await tab.page.waitForTimeout(250);
  await tab.at("/photos/1");
  await tab.page.keyboard.press("Escape");
  await tab.at("/photos");
});

test("a component of it that waits in the browser holds up what is over the page, and not the page", async ({ tab }) => {
  await tab.open("/photos");
  await tab.visitors("/photos/later");
  await tab.click("/photos/later");
  await tab.at("/photos/later");
  await expect(tab.page.locator("#typed")).toBeVisible();
  await tab.kept();
  await expect(tab.page.locator("[data-later]")).toHaveText("here");
  await tab.kept();
});

test("a page of the same layout that opens nowhere takes the place of both; and what was asked for from one page is not another's", async ({ tab }) => {
  for (const by of ["a document", "an answer"]) {
    await (by === "an answer" ? tab.comes() : tab.open("/photos"));
    await tab.click("/photos/1");
    await tab.over("photo");
    await tab.page.locator('[data-to="beside"]').hover();
    await tab.page.waitForTimeout(250);
    await tab.click("beside");
    await tab.shows("slow");
    await tab.over(null);
    await tab.count("part", 0);
    expect([by, await tab.same(), tab.documents, tab.why]).toEqual([by, true, [], []]);
  }
  await tab.open("/photos");
  await tab.page.evaluate(() => scrollTo(0, 1600));
  for (const to of ["/photos/1", "/two"]) {
    await tab.page.locator(`[data-to="${to}"]`).hover();
    await tab.page.waitForTimeout(250);
  }
  await tab.click("/two");
  await tab.shows("two");
  tab.data = [];
  await tab.page.locator('[data-to="/photos/1"]').hover();
  await tab.page.waitForTimeout(250);
  await tab.click("/photos/1");
  await tab.shows("photo");
  expect([tab.data, await tab.same(), tab.documents]).toEqual([["/photos/1"], true, []]);
});

test("a modal of the browser's that closes by a step back takes one step, by Escape too", async ({ tab }) => {
  await tab.open("/two");
  await tab.click("/photos");
  await tab.shows("photos");
  await tab.page.waitForFunction(() => (self as any).__bt?.on);
  await tab.page.evaluate(() => void ((self as any).same = true));
  tab.documents = [];
  await tab.visitors("/photos/dialog");
  for (let i = 0; i < 2; i++) {
    await tab.click("/photos/dialog");
    await expect(tab.page.locator("[data-dialog]")).toBeVisible();
    expect(await tab.page.evaluate(() => document.querySelector("[data-dialog]")!.contains(document.activeElement))).toBe(true);
    await tab.page.keyboard.press("Escape");
    await expect(tab.page.locator("[data-dialog]")).toHaveCount(0);
    await tab.page.waitForTimeout(250);
    await tab.at("/photos");
    await tab.kept();
  }
});

test("its address is a page: opened, loaded again, and shared; and history goes on from there", async ({ tab, context }) => {
  await tab.open("/photos");
  await tab.click("/photos/2");
  await tab.over("photo");
  await tab.page.reload();
  await tab.shows("photo");
  await tab.over(null);
  await expect(tab.page.locator("#id")).toHaveText("2");
  await tab.page.waitForFunction(() => (self as any).__bt?.on);
  // back is the page it was over, and forward opens it over that again
  await tab.page.goBack();
  await tab.shows("photos");
  await tab.over(null);
  await tab.page.goForward();
  await tab.over("photo");
  await tab.shows("photos");
  const other = await context.newPage();
  await other.goto(app.base + "/photos/2");
  await expect(other.locator("main")).toHaveAttribute("data-page", "photo");
  await expect(other.locator("[data-over]")).toHaveCount(0);
  await other.close();
});

test("a link in it to a page elsewhere is a navigation, and back from there is the page of that address", async ({ tab }) => {
  await tab.open("/photos");
  await tab.click("/photos/1");
  await tab.over("photo");
  await tab.page.locator('[data-to="away"]').hover();
  await tab.page.waitForTimeout(250);
  await tab.click("away");
  await tab.shows("two");
  await tab.over(null);
  expect([await tab.same(), tab.documents, tab.why]).toEqual([true, [], []]);
  // (it is not over the page it was opened over any more)
  await tab.page.goBack();
  await tab.shows("photo");
  await tab.over(null);
  await tab.at("/photos/1");
  // ...and over that one another opens
  await tab.click("/photos/2");
  await tab.over("photo");
  await tab.shows("photo");
  await expect(tab.page.locator("#over-id")).toHaveText("2");
  await expect(tab.page.locator("#id")).toHaveText("1");
  expect(await tab.same()).toBe(true);
});

test("a mutation reads both again, and what is typed in either stays; so does revalidate()", async ({ tab }) => {
  await tab.comes();
  await tab.visitors();
  await tab.click("/photos/1");
  await tab.over("photo");
  await tab.page.locator("#over-typed").fill("mine");
  await tab.press("over");
  const stored = () => Promise.all(["#stored", "#over-stored"].map((one) => tab.page.locator(one).textContent()));
  const [before] = await stored();
  tab.data = [];
  await tab.page.locator('[data-task="one"]').click();
  await expect.poll(async () => (await stored()).map((one) => one !== before)).toEqual([true, true]);
  await expect(tab.page.locator("[data-mutation]")).toHaveText("still");
  expect(tab.data).toEqual(["/photos", "/photos/1 from /photos"]);
  await tab.kept();
  await tab.count("over", 1);
  await expect(tab.page.locator("#over-typed")).toHaveValue("mine");
  tab.data = [];
  await tab.page.evaluate(() => document.querySelector<HTMLElement>("[data-go]")!.click());
  await expect.poll(() => tab.data).toEqual(["/photos", "/photos/1 from /photos"]);
  await tab.kept();
  await tab.count("over", 1);
  await expect(tab.page.locator("#over-typed")).toHaveValue("mine");
  // closed, the page under it has what was read, and is asked for by nobody
  tab.data = [];
  await tab.page.goBack();
  await tab.over(null);
  await tab.kept();
  expect([(await tab.page.locator("#stored").textContent()) !== before, tab.data]).toEqual([true, []]);
});

test("a mutation reads both also where the page over the other is the only one that lists its tag", async ({ tab }) => {
  await tab.open("/two");
  await tab.page.locator('[data-to="/held"]').hover();
  await tab.page.waitForTimeout(250);
  await tab.click("/held");
  await tab.shows("held");
  await tab.page.locator("[data-curtain]").click();
  await tab.click("/held/one");
  await tab.over("one");
  const stored = tab.page.locator("#over-stored");
  const before = await stored.textContent();
  tab.data = [];
  await tab.page.locator("[data-plain]").click();
  await expect(stored).not.toHaveText(before!);
  expect(tab.data).toEqual(["/held", "/held/one from /held"]);
});

test("the page a visitor landed on is read when what is over it is closed, and nothing typed is lost by it", async ({ tab }) => {
  await tab.open("/photos");
  await tab.visitors();
  await tab.click("/photos/1");
  await tab.over("photo");
  await tab.press("over");
  const [under, over] = ["#stored", "#over-stored"].map((one) => tab.page.locator(one));
  const before = await under!.textContent();
  tab.data = [];
  await tab.page.locator('[data-task="one"]').last().click();
  await expect(over!).not.toHaveText(before!);
  await tab.page.evaluate(() => document.querySelector<HTMLElement>("[data-go]")!.click());
  await expect.poll(() => tab.data).toEqual(["/photos/1 from /photos", "/photos/1 from /photos"]);
  await tab.count("over", 1);
  await expect(under!).toHaveText(before!);
  await tab.kept();
  // (a field of it holds what the visitor wrote: not yet)
  await tab.page.goBack();
  await tab.over(null);
  await tab.page.waitForTimeout(600);
  await tab.kept();
  await expect(under!).toHaveText(before!);
  await tab.page.locator("#typed").fill("");
  await tab.page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(under!).not.toHaveText(before!);
  expect([await tab.same(), tab.documents]).toEqual([true, []]);
});

test("the guard of its page speaks as for its document: who may not see it is sent where that sends them", async ({ tab, context }) => {
  await tab.open("/photos");
  await tab.click("/photos/secret");
  await tab.shows("login");
  await tab.over(null);
  await tab.at("/login");
  await context.addCookies([{ name: "user", value: "ada", url: app.base }]);
  await tab.open("/photos");
  await tab.click("/photos/secret");
  await tab.over("secret");
  await expect(tab.page.locator("#said")).toHaveText("the secret over");
  // its loader sends elsewhere, over a page as at its address
  await tab.open("/photos");
  await tab.click("/photos/sent");
  await tab.shows("two");
  await tab.at("/two");
});

test("a part of it that comes later comes; closed before that, it comes nowhere; and one that never does is its document", async ({ tab }) => {
  await tab.open("/photos");
  await tab.visitors("/photos/late");
  await tab.click("/photos/late");
  await expect(tab.page.locator("#waits")).toBeVisible();
  await tab.kept();
  await tab.press("part");
  await tab.count("part", 1);
  await tab.page.goBack();
  await tab.over(null);
  await tab.click("/photos/late");
  await expect(tab.page.locator("#waits")).toBeVisible();
  await tab.page.goBack();
  await tab.over(null);
  await tab.page.waitForTimeout(600);
  await expect(tab.page.locator("#part")).toHaveCount(0);
  await tab.kept();
  expect(tab.why).toEqual([]);
  await tab.page.route(/broken\?.*__borgo=nav/, async (route) => {
    const answer = await route.fetch();
    const lines = (await answer.text()).split("\n");
    await route.fulfill({ response: answer, body: lines.slice(0, lines.findIndex((one) => one.startsWith('["w"'))).join("\n") + "\n" });
  });
  await tab.click("/photos/broken");
  await tab.shows("broken");
  await tab.at("/photos/broken");
  expect([tab.why, tab.documents]).toEqual([["over"], ["/photos/broken"]]);
});

test("what the page under it is still waiting for comes, its script does not hear of it, and the islands of both are live", async ({ tab }) => {
  await tab.open("/two");
  await tab.page.locator('[data-to="/photos/slow"]').hover();
  await tab.page.waitForTimeout(250);
  await tab.click("/photos/slow");
  await tab.shows("slow");
  await expect(tab.page.locator("#waits")).toBeVisible();
  await tab.page.locator('[data-bell="under"]').click();
  await tab.click("/photos/isle");
  await tab.over("isle");
  await expect(tab.page.locator("#waits")).toBeVisible();
  await tab.page.locator('[data-bell="over"]').click();
  await expect(tab.page.locator('[data-bell="over"]')).toContainText("1");
  await tab.press("part");
  await expect.poll(() => tab.page.evaluate(() => (self as any).told)).toEqual(["stay runs", "stay /photos/slow slow whole"]);
  await tab.over("isle");
  await tab.page.goBack();
  await tab.over(null);
  await expect(tab.page.locator('[data-bell="under"]')).toContainText("1");
  await tab.count("part", 1);
  await expect(tab.page.locator("[data-bell]")).toHaveCount(1);
  expect([await tab.page.evaluate(() => (self as any).told.length), await tab.same(), tab.documents, tab.why]).toEqual([2, true, [], []]);
});

test("where the layout does not show the slot, it is the document of its address, and that is counted", async ({ tab }) => {
  await tab.open("/shut");
  await tab.click("/shut/one");
  await tab.shows("one");
  expect([tab.documents, tab.why]).toEqual([["/shut/one"], ["over"]]);
  expect(await (await fetch(app.base + "/_borgo/metrics")).text().catch(() => "")).not.toContain("undefined");
  // one that a component shows, or does not yet
  tab.why = [];
  await tab.open("/held");
  await tab.click("/held/one");
  await tab.shows("one");
  expect([tab.documents, tab.why]).toEqual([["/held/one"], ["over"]]);
  await tab.open("/held");
  await tab.press("held");
  await tab.page.locator("[data-curtain]").click();
  await expect(tab.page.locator("#default")).toBeVisible();
  await tab.click("/held/one");
  await tab.over("one");
  await expect(tab.page.locator("#default")).toHaveCount(0);
  await tab.press("over");
  await tab.count("over", 1);
  // (shown again, it is what is over the page still)
  await tab.page.locator("[data-curtain]").click();
  await tab.over(null);
  await tab.page.locator("[data-curtain]").click();
  await tab.over("one");
  await tab.page.goBack();
  await expect(tab.page.locator("#default")).toBeVisible();
  await tab.over(null);
  await tab.count("held", 1);
  expect(await tab.same()).toBe(true);
});

test("a hydrated page of the layout goes to it as to a page, and between two languages there is none", async ({ tab }) => {
  await tab.page.goto(app.base + "/photos/hyd");
  await tab.click("/photos/1");
  await tab.shows("photo");
  await tab.over(null);
  for (const from of ["en", "it"]) {
    await tab.open(`/${from}/list`);
    await tab.click(`/${from}/list/x`);
    await tab.over("x");
    await expect(tab.page.locator("#hi")).toHaveText(from === "en" ? "Hello" : "Ciao");
    await expect(tab.page.locator("[data-hi]")).toHaveText(from === "en" ? "Hello" : "Ciao");
    await tab.page.goBack();
    await tab.over(null);
    const other = from === "en" ? "it" : "en";
    await tab.click(`/${other}/list/x`);
    await tab.shows("x");
    await tab.over(null);
    expect(tab.why.pop()).toBe("cold");
  }
});

test("where one comes from chooses among what the build knows, and says nothing else", async ({ page }) => {
  const ask = async (path: string, from?: string, headers: Record<string, string> = {}) => {
    const answer = await fetch(`${app.base}${path}?__borgo=nav&__borgo_build=${app.build}${from === undefined ? "" : `&__borgo_from=${encodeURIComponent(from)}`}`, { headers: { "X-Borgo-Nav": "1", ...headers } });
    const lines = (await answer.text()).trim().split("\n").map((one) => JSON.parse(one) as unknown[]);
    return { over: (lines[0]![5] as { over?: unknown }).over, kinds: lines.map((one) => one[0]), text: JSON.stringify(lines), cache: answer.headers.get("cache-control") };
  };
  const place = ["photos/_layout.tsx", "modal"];
  expect(await ask("/photos/1", "/photos")).toMatchObject({ over: place, cache: "private, no-store" });
  // (a page of the same layout, with a query of any length)
  expect((await ask("/photos/1", "/photos/2?q=" + "x".repeat(3000))).over).toEqual(place);
  for (const from of [undefined, "", "/two", "/photos/hyd/x", "//evil.example/photos", "https://evil.example/photos", "/photos/../two", "javascript:alert(1)", "/%", "photos"]) {
    const { over, kinds } = await ask("/photos/1", from);
    expect([from, over, kinds.includes("n")]).toEqual([from, undefined, true]);
  }
  // it lets nobody in: the guard is the page's, wherever one says to come from
  for (const from of ["/photos", "/photos/secret", "/two"]) {
    const { text, kinds } = await ask("/photos/secret", from);
    expect([kinds, /secret over|the secret/.test(text)]).toEqual([["borgo", "go"], false]);
  }
  // (and one that comes where nobody asked for one is no answer)
  await page.route(/two\?.*__borgo=nav/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, body: (await answer.text()).replace('"code":', '"over":["photos/_layout.tsx","modal"],"code":') });
  });
  const tab = new Tab(page);
  await tab.open("/photos");
  await page.locator('[data-to="/two"]').hover();
  await page.waitForTimeout(250);
  await tab.click("/two");
  await tab.shows("two");
  expect([tab.why, tab.documents]).toEqual([["over"], ["/two"]]);
  expect((await ask("/photos/secret", "/photos", { cookie: "user=ada" })).text).toContain("the secret over");
});
