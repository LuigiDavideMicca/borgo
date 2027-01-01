// What a form keeps of what was typed where the page stays and its address does not (docs/design/navigation-format.md,
// decision 53): every way a form can say its record, in every place a form can stand, by every road from one to the next.
// BORGO_E2E_OVER=<folder>: the app of navigation-over.e2e.ts, already built
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { FORMS, PLACES } from "../packages/borgo/test/fixtures/navigation-forms";

const program = fileURLToPath(new URL("../packages/borgo/test/navigation-client/served.ts", import.meta.url));
const given = process.env.BORGO_E2E_OVER;
let server: ChildProcess | undefined;
let app: { base: string };
const holds = mkdtempSync(join(tmpdir(), "borgo-e2e-hold-"));
const hold = join(holds, "late");
// the late parts wait for what is done here
const meanwhile = async (what: () => Promise<void>) => {
  writeFileSync(hold, "");
  try {
    await what();
  } finally {
    rmSync(hold, { force: true });
  }
};

base.beforeAll(async () => {
  base.setTimeout(240_000);
  server = spawn("bun", [program, ...(given ? [given] : [])], { env: { ...process.env, BORGO_SERVED_APP: "over", NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_E2E_HOLD: hold }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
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
  rmSync(holds, { recursive: true, force: true });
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
  test(`at another address a form that posts holds nothing of what was typed, and one that asks, or that the app says is the same, holds it: ${place}`, async ({ tab }) => {
    const times = place === "twice" ? 2 : 1;
    const late = place === "whole" || place === "waits";
    // (what a form without an action does to a part that is still to come has a test of its own)
    const each = (of: (name: string) => string) => Object.fromEntries(FORMS.filter((name) => !late || name !== "bare").map((name) => [name, Array(times).fill(of(name))]));
    const full = each(() => "ntpfs");
    const next = each((name) => (!late && ["get", "keep"].includes(name) ? "nts" : ""));
    const to = place === "over" ? "/forms/over/one" : `/forms/${place}`;
    await tab.comes(...(place === "over" ? ["/forms/over"] : []), `${to}?id=1`);
    await tab.is("1");
    await tab.fill();
    expect(await tab.holds()).toEqual(full);
    // read again, the address is the same
    const again = async () => {
      const asked = tab.data;
      await tab.page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-go]")].at(-1)!.click());
      await expect.poll(() => tab.data).toBeGreaterThan(asked);
      await tab.page.waitForTimeout(500);
      expect(await tab.holds()).toEqual(full);
    };
    await again();
    for (const [how, go, id] of [["a link", () => tab.goes(`${to}?id=2`), "2"], ["back", () => tab.page.goBack(), "1"], ["forward", () => tab.page.goForward(), "2"]] as const) {
      await go();
      await tab.is(id);
      expect(await tab.holds(), how).toEqual(next);
      expect(await tab.page.locator("[role=dialog]").count()).toBe(["dialog", "read", "waits"].includes(place) ? 1 : place === "over" ? 4 : 0);
      expect(await tab.page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>("[data-form=token] [name=__borgo_csrf]")].map((el) => el.value))).toEqual(Array(times).fill("0123456789abcdef0123456789abcdef"));
      await tab.fill();
      expect(await tab.holds()).toEqual(full);
    }
    await again();
    expect(tab.documents).toBe(0);
  });

test("what is typed before a late part of the form comes stays, on the first visit and at another record", async ({ tab }) => {
  await tab.comes();
  for (const id of ["1", "2"]) {
    await meanwhile(async () => {
      await tab.goes(`/forms/slow?id=${id}`);
      await expect(tab.page.locator("[data-id]")).toHaveText(id);
      await tab.page.locator('[data-form="late"] [name=note]').fill("early " + id);
      expect(await tab.page.locator("[data-late]").count()).toBe(0);
    });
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
  await meanwhile(async () => {
    await tab.goes("/forms/bare?id=2");
    await expect(tab.page.locator("main i")).toHaveText("waits");
    await expect(tab.page.locator("[data-form]")).toHaveCount(0);
  });
  await tab.is("2");
  expect(await tab.holds()).toEqual({ bare: [""], same: [""] });
  expect(tab.documents).toBe(0);
});

test("a part that waits with nothing in it that posts goes on showing what it has, and what was typed stays when it comes", async ({ tab }) => {
  await tab.comes("/forms/asks?id=1");
  await tab.is("1");
  await tab.fill();
  await meanwhile(async () => {
    await tab.goes("/forms/asks?id=2");
    await expect(tab.page.locator("[data-id]")).toHaveText("1");
  });
  await tab.is("2");
  expect(await tab.holds()).toEqual({ get: ["nts"], keep: ["nts"] });
  expect(tab.documents).toBe(0);
});

test("a late form is of the next record when that comes, whatever was read in between", async ({ tab }) => {
  await tab.comes("/forms/slowly?id=1");
  await tab.is("1");
  await tab.fill();
  // (the part of 2 is given up for a reading of the same address, which brings it)
  await meanwhile(async () => {
    await tab.goes("/forms/slowly?id=2");
    await expect(tab.page.locator("main i")).toHaveText("waits");
    await tab.page.evaluate(() => document.querySelector<HTMLElement>("[data-go]")!.click());
  });
  await tab.is("2");
  expect(await tab.holds()).toMatchObject({ hidden: [""], text: [""], same: [""], get: [""] });
  expect(tab.documents).toBe(0);
});

test("a component's own form is React's, but for a file and a password; a password goes wherever it is, shown or not, unless a component holds its value, and a file unless a component asked for it in no form", async ({ tab }) => {
  await tab.comes("/forms/own?id=1");
  const { page } = tab;
  await expect(page.locator("main")).toHaveAttribute("data-page", "own");
  await page.locator('[data-form="own"] [name=note]').fill("mine");
  for (const one of await page.locator("[type=password]").all()) await one.fill("secret");
  for (const one of await page.locator("[type=file]").all()) await one.setInputFiles({ name: "one.pdf", mimeType: "application/pdf", buffer: Buffer.from("ONE") });
  // shown: by a script, and by the component that holds what is typed
  await page.evaluate(() => document.querySelector('[data-secret="page"]')!.setAttribute("type", "text"));
  await page.locator("[data-show=component]").click();
  const seen = () =>
    page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLInputElement>("main input:not([type=hidden])")].map((el) => [el.dataset.secret ?? el.dataset.upload ?? el.name, el.type === "file" ? el.files!.length : `${el.type} ${el.value}`]).map(([a, b], i, all) => [all.findIndex(([c]) => c === a) === i ? a : a + " file", b])));
  expect(await seen()).toEqual({ note: "text mine", pass: "password secret", file: 1, mine: "password secret", page: "text secret", component: "text secret", still: "password secret", given: "password secret", "given file": 1, own: 1 });
  await tab.goes("/forms/own?id=2");
  await expect(page.locator('[data-form="own"] [name=id]')).toHaveValue("2");
  expect(await seen()).toEqual({ note: "text mine", pass: "password ", file: 0, mine: "password ", page: "text ", component: "text secret", still: "password secret", given: "password ", "given file": 0, own: 1 });
  // (what a component holds is its own: the field and the component say one thing)
  await expect(page.locator("[data-show=component]")).toHaveText("6");
  expect(tab.documents).toBe(0);
});

test("a control that stands outside its form goes with it: the form is another one, late, a layout's, or not there yet", async ({ tab }) => {
  await tab.comes("/forms/outside?id=1");
  const { page } = tab;
  const seen = () => page.evaluate(() => [...document.querySelectorAll<HTMLTextAreaElement>("main textarea, #above textarea")].map((el) => `${el.getAttribute("form") ?? el.form?.getAttribute("id")}=${el.value}`).concat([...document.querySelectorAll<HTMLInputElement>("main [type=checkbox]")].filter((el) => el.checked).map((el) => el.getAttribute("form")!)));
  const empty = ["above=", "stays=", "keyed=", "waited=", "asks=mine", "held=mine", "nowhere=", "keyed=", "asks=mine", "keyed=", "stays=", "asks", "held"];
  for (const id of ["2", "1"]) {
    // (one that is a form's at the second address and no form's at the first: there it goes with the form it had)
    empty[10] = id === "2" ? "stays=" : "undefined=";
    const waited = page.locator("#waited [name=id]");
    await expect(waited).toHaveValue(id === "2" ? "1" : "2");
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLTextAreaElement>("textarea")) el.value = "mine";
      for (const el of document.querySelectorAll<HTMLInputElement>("[type=checkbox]")) el.checked = true;
    });
    await meanwhile(async () => {
      await tab.goes(`/forms/outside?id=${id}`);
      // before the late form is there, and after: what is typed in between stays
      await expect(page.locator("[data-id]")).toHaveText(id);
      expect(await seen()).toEqual(empty);
      // (what a component of the new form writes in it is of this address, and stays)
      await expect(page.locator("[name=draft]")).toHaveValue("draft of " + id);
      expect(await page.evaluate(() => (self as any).drafts)).toBe(id === "2" ? 2 : 3);
      await page.locator("textarea[form=waited]").fill("early");
      expect(await waited.count()).toBe(0);
    });
    await expect(waited).toHaveValue(id);
    expect(await seen()).toEqual(empty.map((one) => (one === "waited=" ? "waited=early" : one)));
    expect(await page.evaluate(() => ["above", "keyed", "waited", "stays"].map((one) => String(new FormData(document.getElementById(one) as HTMLFormElement).get("id"))))).toEqual(Array(4).fill(id));
  }
  expect(tab.documents).toBe(0);
});

test("a part shows that it waits when a control of a form outside is in it, though a component draws that", async ({ tab }) => {
  await tab.comes("/forms/far?id=1");
  await tab.is("1");
  const sends = () => tab.page.evaluate(() => [...new FormData(document.getElementById("far") as HTMLFormElement)].join(" "));
  await tab.page.locator("#far textarea").fill("mine");
  expect(await sends()).toBe("note,mine id,1");
  await meanwhile(async () => {
    await tab.goes("/forms/far?id=2");
    await expect(tab.page.locator("main i")).toHaveText("waits");
    expect(await sends()).toBe("note,");
  });
  await tab.is("2");
  expect(await sends()).toBe("note, id,2");
  expect(tab.documents).toBe(0);
});

// what each form of a root that is not the document says, by its name: its record, and what is the visitor's
const apart = (tab: Tab, fill = false) =>
  tab.page.evaluate((fill) => {
    const files = new DataTransfer();
    files.items.add(new File(["ONE"], "one.pdf"));
    const roots: ParentNode[] = [document, ...((self as any).roots ?? [])];
    return Object.fromEntries(roots.flatMap((root) => [...root.querySelectorAll<HTMLFormElement>("[data-apart]")]).map((form) => {
      const el = (name: string) => form.querySelector<HTMLInputElement>(`[name=${name}]`);
      if (fill) {
        el("note")!.value = "mine";
        if (el("pass")) (el("pass")!.value = "secret"), (el("file")!.files = files.files);
      }
      return [form.dataset.apart!, [el("id")!.value, el("note")!.value, el("pass")?.value || "", el("file")?.files!.length ? "file" : ""].join("")];
    }));
  }, fill);

test("what is in no document is drawn anew whole: a shadow root, open, closed or in another, a frame, and what a component does not show", async ({ tab }) => {
  await tab.comes("/forms/apart?id=1");
  const { page } = tab;
  const each = (says: string, asks = says) => Object.fromEntries(["open", "closed", "nested", "read", "frame", "shut", "shut read", "deep", "frame deep", "shut deep"].flatMap((name) => [[name, says], [name + " asks", asks]]));
  await expect.poll(() => apart(tab)).toEqual(each("1"));
  for (const id of ["2", "1"]) {
    const was = id === "2" ? "1" : "2";
    await apart(tab, true);
    expect(await apart(tab)).toEqual(each(was + "minesecretfile", was + "mine"));
    for (const one of await page.locator("[data-shut]").all()) await one.click();
    await tab.goes(`/forms/apart?id=${id}`);
    await expect(page.locator("[data-id]")).toHaveText(id);
    for (const one of await page.locator("[data-shut]").all()) await one.click();
    expect(await apart(tab)).toEqual(each(id));
  }
  // read again at the same address nothing of it is touched
  await apart(tab, true);
  const asked = tab.data;
  await page.locator("[data-go]").click();
  await expect.poll(() => tab.data).toBeGreaterThan(asked);
  await page.waitForTimeout(500);
  expect(await apart(tab)).toEqual(each("1minesecretfile", "1mine"));
  expect(tab.documents).toBe(0);
});

test("a part with a shadow root in it waits at another address", async ({ tab }) => {
  await tab.comes("/forms/rooted?id=1");
  await tab.is("1");
  await expect.poll(async () => Object.keys(await apart(tab)).length).toBe(4);
  await apart(tab, true);
  await meanwhile(async () => {
    await tab.goes("/forms/rooted?id=2");
    await expect(tab.page.locator("main i")).toHaveText("waits");
  });
  await tab.is("2");
  await expect.poll(async () => Object.values(await apart(tab)).filter((one) => one !== "1minesecretfile" && one !== "1mine")).toEqual(["2", "2", "2", "2"]);
  expect(tab.documents).toBe(0);
});

test("a page whose HTML declares a shadow root is a document, at each address", async ({ tab }) => {
  await tab.comes();
  await tab.page.goto(app.base + "/forms/declared?id=1", { waitUntil: "load" });
  const at = tab.page.locator("[data-declared] [name=note]");
  await at.fill("mine");
  tab.documents = 0;
  await tab.page.evaluate(() => void setTimeout(() => document.querySelector<HTMLElement>('[data-to="/forms/declared?id=2"]')!.click()));
  await tab.page.waitForURL("**/forms/declared?id=2", { waitUntil: "load" });
  await expect(tab.page.locator("[data-declared] [name=id]")).toHaveValue("2");
  await expect(at).toHaveValue("");
  expect(tab.documents).toBe(1);
});

test("a dialog at the end of the document is of the page over the page or of the one under it, and goes with its own", async ({ tab }) => {
  await tab.comes("/forms/over", "/forms/over/one?id=1");
  await tab.is("1");
  const { page } = tab;
  const all = page.locator("[data-dialog]");
  await expect(all).toHaveCount(4);
  for (const one of await all.all()) await one.locator("input").fill("mine");
  await tab.goes("/forms/over/one?id=2");
  await tab.is("2");
  expect(await page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-dialog]")].map((one) => [one.dataset.dialog, one.querySelector("input")!.value])))).toEqual({ under: "mine", "under read": "mine", over: "", "over read": "" });
  expect(tab.documents).toBe(0);
});

test("a component that sends a form as soon as something in it changes sends nothing when the page goes to another address", async ({ tab }) => {
  await tab.comes("/forms/sends?id=1");
  const { page } = tab;
  await tab.is("1");
  await page.evaluate(() => {
    (self as any).sent = [];
    addEventListener("submit", (e) => (e.preventDefault(), e.stopImmediatePropagation(), (self as any).sent.push("sent")), true);
  });
  const fill = async () => {
    for (const one of await page.locator("main textarea").all()) await one.fill("mine");
    for (const one of await page.locator("main [type=password]").all()) await one.fill("secret");
    for (const one of await page.locator("main [type=file]").all()) await one.setInputFiles({ name: "one.pdf", mimeType: "application/pdf", buffer: Buffer.from("ONE") });
    await page.locator("[data-go]").focus();
    return page.evaluate(() => (self as any).sent.splice(0).length);
  };
  // (it does send, when the visitor chooses)
  expect(await fill()).toBeGreaterThan(4);
  for (const id of ["2", "1"]) {
    await tab.goes(`/forms/sends?id=${id}`);
    await tab.is(id);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (self as any).sent)).toEqual([]);
    expect(await page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>("main textarea, main input:not([type=hidden])")].map((el) => el.value))).toEqual(["", "", "", "", "", "", "", "", "secret", ""]);
    await fill();
    // (the keyboard stays in a field that goes, with what was typed in it)
    await page.locator("[name=leaves]").pressSequentially("mine");
    await page.evaluate(() => (self as any).sent.splice(0));
  }
  // (and what the visitor resets is heard as before)
  expect(await page.evaluate(() => { let heard = 0; addEventListener("reset", () => heard++); (document.querySelector("form[data-sends]") as HTMLFormElement).reset(); return heard; })).toBe(1);
  expect(tab.documents).toBe(0);
});
