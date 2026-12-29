// What a form keeps of what was typed where the page stays and its address does not (docs/design/navigation-format.md,
// decision 53): every way a form can say its record, in every place a form can stand, by every road from one to the next.
// BORGO_E2E_OVER=<folder>: the app of navigation-over.e2e.ts, already built
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { FORMS, PLACES } from "../packages/borgo/test/fixtures/navigation-forms";

const program = fileURLToPath(new URL("../packages/borgo/test/navigation-client/served.ts", import.meta.url));
const given = process.env.BORGO_E2E_OVER;
let server: ChildProcess | undefined;
let app: { base: string };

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
  documents = 0;
  data = 0;
  wrong: string[] = [];
  constructor(readonly page: Page) {
    page.on("request", (request) => {
      if (request.resourceType() === "document") this.documents++;
      if (request.headers()["x-borgo-nav"] === "1") this.data++;
    });
    page.on("pageerror", (error) => this.wrong.push(String(error)));
    page.on("console", (one) => one.type() === "error" && this.wrong.push(one.text()));
  }
  // to an address by data: every page counts as one the tab has shown
  async comes(...to: string[]) {
    await this.page.context().addCookies([{ name: "borgo_csrf", value: "0123456789abcdef0123456789abcdef", url: app.base }]);
    await this.page.goto(app.base + "/two", { waitUntil: "load" });
    await this.page.waitForFunction(() => (self as any).__bt?.on);
    await this.page.evaluate(() => void ((self as any).__bt.d = { has: () => true, add() {} }));
    this.documents = 0;
    for (const one of to) await this.goes(one);
  }
  async goes(to: string) {
    const link = (to: string) => {
      const a = Object.assign(document.createElement("a"), { href: to });
      document.body.append(a);
      a.click();
      a.remove();
    };
    await this.page.evaluate(link, to);
    await expect.poll(() => this.page.evaluate(() => location.pathname + location.search)).toBe(to);
  }
  // the forms are of this record, the late parts of them too
  is = (id: string) =>
    expect.poll(() => this.page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>("[data-id], [data-late]")].map((el) => el.value ?? el.textContent)), { message: `the forms of ${id}` }).toEqual(expect.arrayContaining([id])).then(() =>
      expect.poll(() => this.page.evaluate((id) => [...document.querySelectorAll<HTMLInputElement>("[data-id], [data-late]")].filter((el) => (el.value ?? el.textContent) !== id).length + document.querySelectorAll("[data-form] i").length, id)).toBe(0));
  fill = () =>
    this.page.evaluate(() => {
      const files = new DataTransfer();
      files.items.add(new File(["ONE"], "one.pdf"));
      for (const el of document.querySelectorAll<HTMLInputElement>("[data-form] input")) {
        if (el.name === "tick") el.checked = true;
        if (el.name === "note" || el.name === "pass") el.value = "mine";
        if (el.name === "file") el.files = files.files;
      }
      for (const el of document.querySelectorAll<HTMLTextAreaElement>("[data-form] textarea")) {
        Reflect.set(HTMLTextAreaElement.prototype, "value", "mine", el);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  // what is the visitor's in each form: n(ote) t(ick) p(assword) f(ile), and s(aid) in a component
  holds = () =>
    this.page.evaluate(() => {
      const all: Record<string, string[]> = {};
      for (const form of document.querySelectorAll<HTMLFormElement>("[data-form]")) {
        const el = (name: string) => form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
        (all[form.dataset.form!] ??= []).push((el("note").value && "n") + (el("tick").checked ? "t" : "") + (el("pass").value && "p") + (el("file").files!.length ? "f" : "") + (el("said").value && "s"));
      }
      return all;
    });
}
const test = base.extend<{ tab: Tab }>({
  tab: async ({ page }, use) => {
    const tab = new Tab(page);
    await use(tab);
    expect(tab.wrong).toEqual([]);
  },
});

for (const place of PLACES)
  test(`a form that names another record holds nothing of the one before, and one that is the very same holds what was typed: ${place}`, async ({ tab }) => {
    const times = place === "twice" ? 2 : 1;
    // (what a form without an action does to a part that is still to come has a test of its own)
    const each = (of: (name: string) => string) => Object.fromEntries(FORMS.filter((name) => place !== "whole" || name !== "bare").map((name) => [name, Array(times).fill(of(name))]));
    const full = each(() => "ntpfs");
    const next = each((name) => (["same", "token", "get"].includes(name) ? "nts" : ""));
    const to = place === "over" ? "/forms/over/one" : `/forms/${place}`;
    await tab.comes(...(place === "over" ? ["/forms/over"] : []), `${to}?id=1`);
    await tab.is("1");
    await tab.fill();
    expect(await tab.holds()).toEqual(full);
    // read again, the address is the same
    const asked = tab.data;
    await tab.page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-go]")].at(-1)!.click());
    await expect.poll(() => tab.data).toBeGreaterThan(asked);
    await tab.page.waitForTimeout(500);
    expect(await tab.holds()).toEqual(full);
    for (const [how, go, id] of [["a link", () => tab.goes(`${to}?id=2`), "2"], ["back", () => tab.page.goBack(), "1"], ["forward", () => tab.page.goForward(), "2"]] as const) {
      await go();
      await tab.is(id);
      expect(await tab.holds(), how).toEqual(next);
      expect(await tab.page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>("[data-form=token] [name=__borgo_csrf]")].map((el) => el.value))).toEqual(Array(times).fill("0123456789abcdef0123456789abcdef"));
      await tab.fill();
      expect(await tab.holds()).toEqual(full);
    }
    expect(tab.documents).toBe(0);
  });

test("what is typed before a late part of the form comes stays, on the first visit and at another record", async ({ tab }) => {
  await tab.comes();
  for (const id of ["1", "2"]) {
    await tab.goes(`/forms/slow?id=${id}`);
    await expect(tab.page.locator("[data-id]")).toHaveText(id);
    await tab.page.locator('[data-form="late"] [name=note]').fill("early " + id);
    expect(await tab.page.locator("[data-late]").count()).toBe(0);
    await tab.is(id);
    await expect(tab.page.locator('[data-form="late"] [name=note]')).toHaveValue("early " + id);
  }
  expect(tab.documents).toBe(0);
});

test("a tab of another build loads the page, and nothing is written in its forms", async ({ tab }) => {
  await tab.comes("/forms/page?id=1");
  await tab.is("1");
  await tab.fill();
  await tab.page.route(/__borgo=nav/, (route) => route.continue({ url: route.request().url().replace(/(__borgo_build=)[^&]+/, "$1ffffffffffffffff") }));
  // (the page this is asked in goes)
  await tab.page.evaluate(() => void setTimeout(() => document.querySelector<HTMLElement>('[data-to="/forms/page?id=2"]')!.click()));
  await tab.page.waitForURL("**/forms/page?id=2", { waitUntil: "load" });
  await tab.is("2");
  expect(Object.values(await tab.holds()).flat().join("")).toBe("");
  expect(tab.documents).toBe(1);
});

test("a part that waits with a form without an action in it shows that it waits: the form would send one record to the address of another", async ({ tab }) => {
  await tab.comes("/forms/bare?id=1");
  await tab.is("1");
  await tab.fill();
  await tab.goes("/forms/bare?id=2");
  await expect(tab.page.locator("main i")).toHaveText("waits");
  await expect(tab.page.locator("[data-form]")).toHaveCount(0);
  await tab.is("2");
  expect(await tab.holds()).toEqual({ bare: [""], same: [""] });
  expect(tab.documents).toBe(0);
});

test("a late form that goes on showing one record is of the next when that comes, whatever was read in between", async ({ tab }) => {
  await tab.comes("/forms/slowly?id=1");
  await tab.is("1");
  await tab.fill();
  // (the part of 2 is given up for a reading of the same address, which brings it)
  await tab.goes("/forms/slowly?id=2");
  await expect(tab.page.locator("[data-id]")).toHaveText("1");
  await tab.page.evaluate(() => document.querySelector<HTMLElement>("[data-go]")!.click());
  await tab.is("2");
  expect(await tab.holds()).toMatchObject({ hidden: [""], text: [""], same: ["nts"], get: ["nts"] });
  expect(tab.documents).toBe(0);
});

test("a component's own form is React's, but for a file and a password; a password goes wherever it is, shown or not, and a file unless a component asked for it in no form", async ({ tab }) => {
  await tab.comes("/forms/own?id=1");
  const { page } = tab;
  await expect(page.locator("main")).toHaveAttribute("data-page", "own");
  await page.locator('[data-form="own"] [name=note]').fill("mine");
  for (const one of await page.locator("[type=password]").all()) await one.fill("secret");
  for (const one of await page.locator("[type=file]").all()) await one.setInputFiles({ name: "one.pdf", mimeType: "application/pdf", buffer: Buffer.from("ONE") });
  // shown: by a script, and by the component that holds what is typed
  await page.evaluate(() => document.querySelector('[data-secret="page"]')!.setAttribute("type", "text"));
  await page.locator("[data-show]").click();
  const seen = () =>
    page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLInputElement>("main input:not([type=hidden])")].map((el) => [el.dataset.secret ?? el.dataset.upload ?? el.name, el.type === "file" ? el.files!.length : `${el.type} ${el.value}`]).map(([a, b], i, all) => [all.findIndex(([c]) => c === a) === i ? a : a + " file", b])));
  expect(await seen()).toEqual({ note: "text mine", pass: "password secret", file: 1, mine: "password secret", page: "text secret", component: "text secret", given: "password secret", "given file": 1, own: 1 });
  await tab.goes("/forms/own?id=2");
  await expect(page.locator('[data-form="own"] [name=id]')).toHaveValue("2");
  expect(await seen()).toEqual({ note: "text mine", pass: "password ", file: 0, mine: "password ", page: "text ", component: "text ", given: "password ", "given file": 0, own: 1 });
  // (the component knows it, and does not write it back)
  await expect(page.locator("[data-show]")).toHaveText("0");
  await page.locator("[data-show]").click();
  await expect(page.locator('[data-secret="component"]')).toHaveValue("");
  expect(tab.documents).toBe(0);
});
