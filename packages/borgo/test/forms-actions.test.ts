// 1.4: typed form input (defineForm, field), named actions ("?/name"), and
// the pending state of an enhanced form (useActionPending)
import { describe, expect, test } from "bun:test";
import { createContext, createElement, Fragment, useContext, useSyncExternalStore } from "react";
import { preload } from "react-dom";
import { renderToString } from "react-dom/server";
import { DEFAULT_FORM_MESSAGES, defineForm, field, type FormValues } from "../src/forms";
import { useActionPending } from "../src/index";
import {
  IDLE_ACTION,
  actionNameOf,
  actionPendingSnapshot,
  registerCsrf,
  setActionPending,
  subscribeActionPending,
} from "../src/internal";
import type { ActionContext, Route } from "../src/router";
import { runAction, type ActionOptions } from "../src/util";

const formOf = (entries: Array<[string, string | Blob]>) => {
  const data = new FormData();
  for (const [k, v] of entries) data.append(k, v);
  return data;
};

describe("defineForm at once, in the browser", () => {
  const task = defineForm({
    title: field.text({ min: 3, max: 10 }),
    count: field.number({ integer: true }),
    done: field.checkbox(),
    tags: field.choices(["x", "y"], { min: 1 }),
    photo: field.file({ optional: true, maxSize: 3 }),
  });

  test("check says what parse says, without a promise", async () => {
    for (const entries of [[["title", "hello"], ["count", "3"], ["tags", "x"]], [["title", "no"], ["count", "x"]]] as [string, string][][]) {
      const checked = task.check(formOf(entries));
      expect(checked).toEqual(await task.parse(formOf(entries)));
      expect(checked.ok).toBe(entries.length === 3);
    }
    expect(task.check(formOf([["title", "no"]]), { required: "serve", tooShort: (n) => `almeno ${n}` }).failure?.errors).toEqual({ title: "almeno 3", count: "serve", tags: "serve" });
  });

  test("checkField takes what a component holds", () => {
    expect(task.checkField("title", "hello")).toBeNull();
    expect(task.checkField("title", "no")).toBe("Use at least 3 characters.");
    expect(task.checkField("title", undefined, { required: "serve" })).toBe("serve");
    expect(task.checkField("count", 3)).toBeNull();
    expect(task.checkField("count", 3.5)).toBe("Enter a whole number.");
    expect(task.checkField("done", false)).toBeNull();
    expect(task.checkField("tags", ["x", "y"])).toBeNull();
    expect(task.checkField("tags", [])).toBe("This field is required.");
    expect(task.checkField("photo", new File(["four"], "a.txt"))).toBe("The file is larger than 3 bytes.");
    expect(() => task.checkField("toString" as "title", "x")).toThrow('no field "toString"');
  });

  test("the methods need no this", async () => {
    const { parse } = task;
    expect((await parse(formOf([]))).ok).toBe(false);
  });
});

describe("defineForm", () => {
  const task = defineForm({
    title: field.text({ min: 3, max: 10 }),
    note: field.text({ optional: true }),
    count: field.number({ integer: true, min: 0, max: 5 }),
    done: field.checkbox(),
    kind: field.choice(["a", "b"]),
    tags: field.choices(["x", "y", "z"], { max: 2 }),
    due: field.date({ optional: true }),
    email: field.email({ optional: true }),
    site: field.url({ optional: true }),
  });

  test("a form that is right parses to its typed values, and drops what the schema does not name", async () => {
    const r = await task.parse(
      formOf([
        ["title", "  hello "],
        ["count", "3"],
        ["done", "on"],
        ["kind", "b"],
        ["tags", "x"],
        ["tags", "z"],
        ["tags", "x"],
        ["due", "2024-02-29"],
        ["email", "a@b.co"],
        ["site", "https://example.com/x"],
        ["__borgo_csrf", "token"],
        ["extra", "dropped"],
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toEqual({ title: "hello", note: undefined, count: 3, done: true, kind: "b", tags: ["x", "z"], due: "2024-02-29", email: "a@b.co", site: "https://example.com/x" });
    // the types follow the schema: an optional field may be undefined, a required one may not
    const values: FormValues<typeof task.schema> = r.data;
    const title: string = values.title;
    const note: string | undefined = values.note;
    const kind: "a" | "b" = values.kind;
    const tags: ("x" | "y" | "z")[] = values.tags;
    void [title, note, kind, tags];
  });

  test("each field that is wrong has its error, and what was sent comes back as text", async () => {
    const r = await task.parse(
      formOf([
        ["title", "ab"],
        ["count", "1e3"],
        ["kind", "c"],
        ["tags", "x"],
        ["tags", "y"],
        ["tags", "z"],
        ["due", "2023-02-29"],
        ["email", "not-an-email"],
        ["site", "javascript:alert(1)"],
        ["note", new Blob(["a file where text goes"])],
      ]),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.failure.errors).toEqual({
      title: DEFAULT_FORM_MESSAGES.tooShort(3),
      count: DEFAULT_FORM_MESSAGES.notNumber,
      kind: DEFAULT_FORM_MESSAGES.notOption,
      tags: DEFAULT_FORM_MESSAGES.tooMany(2),
      due: DEFAULT_FORM_MESSAGES.notDate,
      email: DEFAULT_FORM_MESSAGES.notEmail,
      site: DEFAULT_FORM_MESSAGES.notUrl,
    });
    // a file is never sent back as a value
    expect(r.failure.values).toEqual({ title: "ab", count: "1e3", kind: "c", tags: ["x", "y", "z"], due: "2023-02-29", email: "not-an-email", site: "javascript:alert(1)" });
  });

  test("a required field left empty says so; numbers refuse what a number input never sends", async () => {
    const r = await task.parse(formOf([["title", "   "], ["count", "Infinity"]]));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.failure.errors.title).toBe(DEFAULT_FORM_MESSAGES.required);
    expect(r.failure.errors.count).toBe(DEFAULT_FORM_MESSAGES.notNumber);
    expect(r.failure.errors.kind).toBe(DEFAULT_FORM_MESSAGES.required);
    for (const [raw, error] of [["0x10", "notNumber"], ["2.5", "notWhole"], ["9", "tooLarge"], ["-1", "tooSmall"], ["", "required"]] as const) {
      const one = await defineForm({ n: field.number({ integer: true, min: 0, max: 5 }) }).parse(formOf([["n", raw]]));
      expect(one.ok).toBe(false);
      const want = DEFAULT_FORM_MESSAGES[error];
      expect(one.failure!.errors.n).toBe(typeof want === "function" ? (want as (n: number) => string)(error === "tooLarge" ? 5 : 0) : want);
    }
  });

  // found in the attack round of 1.4.2: the number's pattern could match a run
  // of digits in many ways, so a long one with a letter at its end took the
  // render service seconds to refuse - one post, every page waiting
  // I10 of the attack round of 1.5.0: a NUL reached Postgres and answered 500
  test("a text field refuses a NUL, as Go's Bind does", async () => {
    const f = defineForm({ title: field.text(), body: field.text({ optional: true, trim: false }), mail: field.email({ optional: true }) });
    for (const [name, raw] of [["title", "a\u0000b"], ["body", "\u0000"], ["mail", "a\u0000@b.co"]] as const) {
      const r = await f.parse(formOf(name === "title" ? [[name, raw]] : [["title", "fine"], [name, raw]]));
      expect(r.ok).toBe(false);
      expect(r.failure!.errors[name]).toBeTruthy();
    }
    const fine = await f.parse(formOf([["title", "tab\there é"]]));
    expect(fine.ok).toBe(true);
  });

  test("a number field refuses a megabyte of digits at once, not after seconds", async () => {
    const n = defineForm({ n: field.number() });
    for (const raw of ["1".repeat(1 << 20) + "x", "1".repeat(1 << 20), "-" + "9".repeat(80_000) + ".", "." + "5".repeat(80_000) + "e"]) {
      const start = performance.now();
      const r = await n.parse(formOf([["n", raw]]));
      expect(performance.now() - start).toBeLessThan(50);
      expect(r.ok).toBe(false);
      expect(r.failure!.errors.n).toBe(DEFAULT_FORM_MESSAGES.notNumber);
    }
    for (const [raw, want] of [["12", 12], ["-3.5", -3.5], [".25", 0.25], ["7.", 7], ["0.000001", 0.000001]] as const) {
      const r = await n.parse(formOf([["n", raw]]));
      expect(r.ok).toBe(true);
      expect(r.ok && r.data.n).toBe(want);
    }
  });

  test("a pattern with the g or the y flag judges every form alike", async () => {
    const f = defineForm({ code: field.text({ pattern: /^[a-z]+$/g }) });
    for (let i = 0; i < 4; i++) {
      const data = new FormData();
      data.set("code", "abc");
      expect((await f.parse(data)).ok).toBe(true);
    }
  });

  test("a line break counts as one, as maxLength counts it in the browser", async () => {
    const f = defineForm({ note: field.text({ max: 5, min: 5 }) });
    const data = new FormData();
    // "ab\ncd" of a textarea, as a browser posts it
    data.set("note", "ab\r\ncd");
    const read = await f.parse(data);
    expect(read.ok && read.data.note).toBe("ab\r\ncd");
  });

  test("the words can be the site's own", async () => {
    const r = await defineForm({ title: field.text() }).parse(formOf([]), { required: "Obbligatorio." });
    expect(r.failure?.errors.title).toBe("Obbligatorio.");
  });

  test("a file is a File, checked against its size and the type the browser said", async () => {
    const form = defineForm({ photo: field.file({ maxSize: 10, types: ["image/png"] }), extra: field.file({ optional: true }) });
    const png = new File([new Uint8Array(8)], "a.png", { type: "image/png" });
    const ok = await form.parse(formOf([["photo", png], ["extra", new File([], "", { type: "application/octet-stream" })]]));
    expect(ok.ok).toBe(true);
    expect(ok.data!.photo).toBeInstanceOf(File);
    expect(ok.data!.extra).toBeUndefined();
    const big = await form.parse(formOf([["photo", new File([new Uint8Array(11)], "b.png", { type: "image/png" })]]));
    expect(big.failure!.errors.photo).toBe(DEFAULT_FORM_MESSAGES.fileTooLarge(10));
    const text = await form.parse(formOf([["photo", new File(["x"], "c.txt", { type: "text/plain" })]]));
    expect(text.failure!.errors.photo).toBe(DEFAULT_FORM_MESSAGES.fileType(["image/png"]));
    const none = await form.parse(formOf([["photo", "not a file"]]));
    expect(none.failure!.errors.photo).toBe(DEFAULT_FORM_MESSAGES.required);
  });

  test("parse reads a request's form too", async () => {
    const req = new Request("http://x/notes?/add", { method: "POST", body: new URLSearchParams({ title: "hello" }) });
    const r = await defineForm({ title: field.text() }).parse(req);
    expect(r.data).toEqual({ title: "hello" });
  });

  test("a schema that is not one is refused where it is written", () => {
    expect(() => defineForm({ title: "text" } as never)).toThrow(/"title" is not a field/);
    expect(() => field.text({ min: -1 })).toThrow(/whole number/);
    expect(() => field.choice([])).toThrow(/list of the values/);
    expect(() => field.file({ maxSize: 0 })).toThrow(/bytes above 0/);
  });
});

describe("actionNameOf", () => {
  test("names the action of a post's address", () => {
    expect(actionNameOf("")).toBe("default");
    expect(actionNameOf("?page=2")).toBe("default");
    expect(actionNameOf("?/delete")).toBe("delete");
    expect(actionNameOf("?/delete&id=4")).toBe("delete");
    expect(actionNameOf("?/add_note-2")).toBe("add_note-2");
    for (const bad of ["?/", "?/%3Cscript%3E", "?/a b", "?/../x", "?/%E0%A4%A", "?/" + "a".repeat(65), "?/1abc"]) {
      expect(actionNameOf(bad)).toBeNull();
    }
  });
});

const page = (module: Partial<Route["module"]>): Route => ({ pattern: "/notes", file: "notes.tsx", module: { default: () => null, ...module }, layouts: [] });

function options(overrides: Partial<ActionOptions> = {}): ActionOptions {
  return {
    dev: false,
    apiUrl: "http://api.test",
    serverError: null,
    csrfRejects: async () => false,
    maxBody: 1 << 20,
    apiFor: () => ({}) as never,
    runLoader: async () => ({ loaded: true }),
    renderPage: async (_req, _route, _params, status, extra) => Response.json({ rendered: true, extra }, { status }),
    sendJson: (_req, value, init) => Response.json(value, init),
    renderOverlay: () => "overlay",
    onError: () => {},
    ...overrides,
  };
}

const post = (url: string, enhanced = false) =>
  new Request(url, { method: "POST", body: new URLSearchParams({ title: "x" }), headers: enhanced ? { "X-Borgo-Action": "1" } : {} });

describe("named actions", () => {
  test("?/name runs actions[name], told its name, and an address without one runs action or actions.default", async () => {
    const seen: string[] = [];
    const run = (tag: string) => async (ctx: ActionContext) => (seen.push(`${tag}:${ctx.action}`), { ran: tag });
    const route = page({ action: run("default"), actions: { add: run("add"), remove: run("remove") } });
    await runAction(post("http://app/notes?/add"), { route, params: {} }, options());
    await runAction(post("http://app/notes?/remove&id=3"), { route, params: {} }, options());
    await runAction(post("http://app/notes"), { route, params: {} }, options());
    const onlyNamed = page({ actions: { default: run("named-default") } });
    await runAction(post("http://app/notes"), { route: onlyNamed, params: {} }, options());
    expect(seen).toEqual(["add:add", "remove:remove", "default:default", "named-default:default"]);
  });

  test("a name the page has no action for is a 404, and an enhanced post of it goes native", async () => {
    const route = page({ actions: { add: async () => ({}) } });
    for (const url of ["http://app/notes?/publish", "http://app/notes?/constructor", "http://app/notes?/__proto__", "http://app/notes?/%3Cb%3E", "http://app/notes"]) {
      const res = (await runAction(post(url), { route, params: {} }, options()))!;
      expect(res.status).toBe(404);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const enhanced = (await runAction(post(url, true), { route, params: {} }, options()))!;
      expect(enhanced.status).toBe(405);
      expect(await enhanced.json()).toEqual({ unsupported: true });
    }
    // the refusal names no more than the page and the name, escaped as text
    const said = await (await runAction(post("http://app/notes?/publish"), { route, params: {} }, options()))!.text();
    expect(said).toBe('pages/notes.tsx has no action named "publish"\n');
  });

  test("the csrf check runs before a named action, as before any action", async () => {
    let ran = false;
    const route = page({ actions: { add: async () => ((ran = true), {}) } });
    const res = (await runAction(post("http://app/notes?/add"), { route, params: {} }, options({ csrfRejects: async () => true })))!;
    expect(res.status).toBe(403);
    expect(ran).toBe(false);
  });

  test("a page with action and actions.default, or actions that is no object, is the app's mistake", async () => {
    const both = page({ action: async () => ({}), actions: { default: async () => ({}) } });
    await expect(runAction(post("http://app/notes"), { route: both, params: {} }, options())).rejects.toThrow(/one default action/);
    const wrong = page({ actions: [] as never });
    await expect(runAction(post("http://app/notes"), { route: wrong, params: {} }, options())).rejects.toThrow(/object of functions/);
  });

  test("a page without any action is left to the 405 it always got", async () => {
    expect(await runAction(post("http://app/notes?/add"), { route: page({}), params: {} }, options())).toBeNull();
  });
});

describe("useActionPending", () => {
  registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });

  test("is idle on the server, whatever the store says", () => {
    setActionPending({ pending: true, action: "add", formData: new FormData(), form: null });
    function Button() {
      const { pending } = useActionPending();
      return createElement("button", null, pending ? "Saving" : "Save");
    }
    expect(renderToString(createElement(Button))).toBe("<button>Save</button>");
    setActionPending(IDLE_ACTION);
  });

  test("the store tells its listeners, and a name filters it", () => {
    const calls: string[] = [];
    const stop = subscribeActionPending(() => calls.push(actionPendingSnapshot().action ?? "idle"));
    setActionPending({ pending: true, action: "add", formData: null, form: null });
    setActionPending(IDLE_ACTION);
    stop();
    setActionPending({ pending: true, action: "late", formData: null, form: null });
    expect(calls).toEqual(["add", "idle"]);
    setActionPending(IDLE_ACTION);
  });
});
