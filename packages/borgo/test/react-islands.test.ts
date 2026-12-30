// The islands of React on a page nothing hydrates: what mounts one is a row of
// the page's table, and nothing that stands in the page's own markup.
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { Island } from "../src/index";
import { fileKeys, PageIslands } from "../src/island-server";
import { registerCsrf, registerIslands } from "../src/internal";
import { mountIslands } from "../src/islands-runtime";
import { drawnPage, serverElement } from "./island-page";

const h = React.createElement;
const Label = ({ text }: { text?: string }) => h("b", null, text ?? "none");
const Outer = () => h("section", null, h(Island, { name: "Label", props: { text: "inner" } }));
const islands = { Label, Outer };
const isle = (text: string, more: object = {}) => h(Island, { name: "Label", props: { text }, ...more });
const page = (...children: React.ReactNode[]) => drawnPage(h("main", null, ...children), renderToString);
const table = (html: string) => JSON.parse(/<script type="application\/json" data-borgo-islands="k3y">([^<]*)<\/script>/.exec(html)?.[1] ?? "{}") as Record<string, [string, string, Record<string, unknown>]>;

beforeAll(() => {
  registerCsrf({ createElement: h, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore });
  registerIslands(islands, serverElement);
});
afterAll(() => {
  registerCsrf(null);
  registerIslands({}, h);
});

describe("what the server says", () => {
  test("the marker holds an id and the key, and the props stand once, in the table", () => {
    const html = page(isle("one"), isle("two", { client: "visible" }));
    expect(html).toContain('<div data-borgo-island="Label" data-borgo-iid="i0" data-borgo-key="k3y"><b>one</b></div>');
    expect(html).not.toContain("data-borgo-props");
    expect(html).not.toContain("data-borgo-client");
    expect(table(html)).toEqual({ i0: ["Label", "load", { text: "one" }], i1: ["Label", "visible", { text: "two" }] });
  });

  test("a page with no island has no key, no table and no tag", () => {
    let minted = 0;
    const told = new PageIslands(() => `${minted++}`);
    told.see(new TextEncoder().encode("<p>plain</p>"));
    expect([told.tail((text) => text), minted]).toEqual([{ table: "", tag: "" }, 0]);
  });

  test("an island in an island has no row, and its marker no key", () => {
    const html = page(h(Island, { name: "Outer" }));
    expect(Object.values(table(html))).toEqual([["Outer", "load", {}]]);
    expect(html).toContain('<section><div data-borgo-island="Label" data-borgo-client="load"><b>inner</b></div></section>');
  });

  test("one that was drawn and not sent is not told, wherever the bytes are cut", () => {
    const said = (cut: number) => {
      const told = new PageIslands(() => "k3y");
      told.row("i0", "Label", "load", '{"text":"sent"}');
      told.row("i1", "Label", "load", '{"text":"secret"}');
      const bytes = new TextEncoder().encode(`<div data-borgo-island="Label" data-borgo-iid="i0" data-borgo-key="${told.key}">é</div>`);
      told.see(bytes.subarray(0, cut));
      told.see(bytes.subarray(cut));
      return [Object.keys(table(told.tail((text) => text).table)), bytes.length] as const;
    };
    const [, length] = said(0);
    for (let cut = 0; cut <= length; cut++) expect(said(cut)[0]).toEqual(["i0"]);
  });

  test("a second row for an id is none for it: neither is written, and it is said", () => {
    const said: string[] = [];
    const quiet = spyOn(console, "error").mockImplementation((...all) => void said.push(all.join(" ")));
    const told = new PageIslands(() => "k3y");
    for (const text of ["one", "SECRET"]) told.row("R1", "Label", "load", JSON.stringify({ text }));
    told.row("R2", "Label", "load", "{}");
    told.see(new TextEncoder().encode(["R1", "R2"].map((id) => `<div data-borgo-iid="${id}" data-borgo-key="${told.key}">`).join("")));
    expect(Object.keys(table(told.tail((text) => text).table))).toEqual(["R2"]);
    expect(said.join()).toContain("two islands were drawn with the id R1");
    quiet.mockRestore();
  });

  test("an id of any length is found wherever the bytes are cut, among markers without the key, and one too long to be is said", () => {
    const ids = ["R" + "a".repeat(260), "R" + "b".repeat(900)];
    const text = `<p data-borgo-iid="x">${"y".repeat(50)}</p>${ids.map((id) => `<div data-borgo-iid="${id}" data-borgo-key="k3y"></div>`).join("")}<p data-borgo-iid="z">data-borgo-iid`;
    const bytes = new TextEncoder().encode(text);
    for (let cut = 0; cut <= bytes.length; cut++) {
      const told = new PageIslands(() => "k3y");
      for (const id of ids) told.row(id, "Label", "load", `{"key":"${told.key}"}`);
      told.see(bytes.subarray(0, cut));
      told.see(bytes.subarray(cut));
      if (Object.keys(table(told.tail((t) => t).table)).length !== 2) throw new Error(`lost at ${cut}`);
    }
    // byte by byte
    const told = new PageIslands(() => "k3y");
    for (const id of ids) told.row(id, "Label", "load", `{"key":"${told.key}"}`);
    for (const one of bytes) told.see(Uint8Array.of(one));
    expect(Object.keys(table(told.tail((t) => t).table))).toEqual(ids);
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    told.row("R" + "c".repeat(5000), "Label", "load", "{}");
    expect(quiet.mock.calls.join()).toContain("stands too deep");
    quiet.mockRestore();
  });

  test("a part of a kept page has the copy's key on its own markers, and nowhere in what it says", () => {
    const key = "76bdecc04e9548da8f1b594394a9ad91";
    const told = new PageIslands(() => "5ec7e7", { key, rows: [["R1", '"R1":["A","load",{}]']] });
    told.row("live0R1", "B", "load", "{}");
    const marker = (id: string, of: string) => `<div data-borgo-iid="${id}" data-borgo-key="${of}">`;
    // (a key in a key: what is left is none)
    const posed = marker("R1", key) + marker("R1", key.slice(0, 5) + key + key.slice(5));
    const html = told.settled(marker("live0R1", told.key) + posed);
    expect(html.split(key).length - 1).toBe(1);
    expect(html).toStartWith(marker("live0R1", key));
    expect(html).not.toContain("5ec7e7");
    expect(told.tail((text) => text).table).toContain(`data-borgo-islands="${key}">{"R1":["A","load",{}],"live0R1":["B","load",{}]}<`);
    // a part with no island of its own too
    expect(new PageIslands(() => "5ec7e7", { key, rows: [] }).settled(posed)).not.toContain(key);
  });

  // (as a parser of html reads it: a digit may be a reference, with any zeros before it and no semicolon after)
  const read = (html: string) => html.replace(/&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/g, (_, hex, ten) => String.fromCodePoint(Math.min(hex ? parseInt(hex, 16) : Number(ten), 0xffff)));
  const KEY = "b6bdecc04e9548da8f1b594394a9ad91";
  const WRITTEN = [(c: string) => `&#${c.charCodeAt(0)};`, (c: string) => `&#x${c.charCodeAt(0).toString(16)};`, (c: string) => `&#X000${c.charCodeAt(0).toString(16).toUpperCase()};`, (c: string, n: number) => (n % 2 ? `&#00${c.charCodeAt(0)};` : c)].map((as) => [...KEY].map(as).join(""));

  test("...not as character references either", () => {
    const bare = [...KEY].map((c) => `&#${c.charCodeAt(0)}`).join("");
    for (const written of [...WRITTEN, bare, bare.slice(0, -4) + "&#49;"]) {
      expect(read(written)).toBe(KEY);
      const told = new PageIslands(() => "5ec7e7", { key: KEY, rows: [] });
      told.row("live0R1", "B", "load", "{}");
      const html = told.settled(`<i data-borgo-key="${told.key}"></i><i data-borgo-key="${written}"></i>`);
      expect([written, html, read(html).split(KEY).length - 1]).toEqual([written, `<i data-borgo-key="${KEY}"></i><i data-borgo-key="-"></i>`, 1]);
    }
    // what is not the key stays as it was written
    for (const other of ["&#49;&#x31;", KEY.slice(1), "&#980;" + KEY.slice(1), "&amp;#98;" + KEY.slice(1)]) expect(new PageIslands(() => "5ec7e7", { key: KEY, rows: [] }).settled(other)).toBe(other);
  });

  test("...nor in the props of a part's rows, its own and those of a kept component in it, which stay JSON", () => {
    // (what an escape of JSON ends with may be how the key begins)
    const said = [KEY, ...WRITTEN, `\b${KEY.slice(1)}`, `\\${KEY}`, `\u000b${KEY.slice(1)}`, `"${KEY}"`];
    const told = new PageIslands(() => "5ec7e7", { key: KEY, rows: [] });
    told.row("live0R1", "B", "load", JSON.stringify({ said }));
    told.copied([["hole", `"hole":["B","load",${JSON.stringify({ said })}]`]], (text) => text.replace("hole", "live0R2"));
    told.settled(["live0R1", "live0R2"].map((id) => `<div data-borgo-iid="${id}" data-borgo-key="${told.key}">`).join(""));
    const { table: written } = told.tail((text) => text);
    const rows = JSON.parse(/>([^<]*)</.exec(written)![1]!) as Record<string, [string, string, { said: string[] }]>;
    const clean = ["-", "-", "-", "-", "-", `\b${KEY.slice(1)}`, "\\-", `\u000b${KEY.slice(1)}`, '"-"'];
    expect(Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, row[2].said]))).toEqual({ live0R1: clean, live0R2: clean });
  });

  test("...and a long text made to be slow to read is read at once", () => {
    const n = 1 << 20;
    const hostile = ["&#" + "0".repeat(n), "&#x" + "0".repeat(n), "&#000".repeat(n / 5), "&#0098;".repeat(n / 7), ("&#98;" + "&#" + "0".repeat(1000)).repeat(n / 1000), KEY.slice(0, -1).repeat(n / 31), WRITTEN[0]!.slice(0, -5).repeat(n / 160), "\\".repeat(n), "b".repeat(n)];
    for (const text of hostile) {
      const told = new PageIslands(() => "5ec7e7", { key: KEY, rows: [] });
      const began = performance.now();
      told.settled(text);
      told.row("live0R1", "B", "load", JSON.stringify({ text }));
      expect([text.slice(0, 20), performance.now() - began < 1500]).toEqual([text.slice(0, 20), true]);
    }
  });

  test("a page written to a file has the key its own bytes make, everywhere the key was", () => {
    const page = (key: string, text = "a") => `<div data-borgo-iid="i0" data-borgo-key="${key}">${text}</div><p>${"0".repeat(32)}</p><script>x({"data-borgo-key":"${key}"})</script><script type="application/json" data-borgo-islands="${key}">{"i0":["A","load",{}]}</script><script type="module" src="/a.js" data-borgo-loader="${key}"></script></body>`;
    const [a, b] = ["1".repeat(32), "2".repeat(32)];
    const made = fileKeys(page(a));
    expect(made).toBe(fileKeys(page(b)));
    const key = /data-borgo-islands="([0-9a-f]{32})"/.exec(made)![1]!;
    expect(made).toBe(page(key));
    expect([a, b]).not.toContain(key);
    // another page, another key
    expect(fileKeys(page(a, "b"))).not.toContain(key);
    // a table of a stranger's, before borgo's: the last is the page's
    expect(fileKeys(`${page(b)}${page(a)}`)).toContain(b);
    // nothing of borgo's to change
    for (const none of ["<p>x</p>", `<script type="application/json" data-borgo-islands="${a}"></script>`]) expect(fileKeys(none)).toBe(none);
  });

  test("...and so has the token of its boundaries, with the key and without, in a literal and in a text of one", () => {
    const key = (of: string) => (of ? `<div data-borgo-key="${of}"></div><script type="application/json" data-borgo-islands="${of}">{}</script><script type="module" src="/a.js" data-borgo-loader="${of}"></script>` : "");
    const page = (token: string, of: string, deep: boolean, text = "a") => `<!--~p1.${token}--><!--~l0.${token}--><template data-b=~l0.${token}></template>${text}<!--~/p1.${token}--><script>self.__b=${deep ? `JSON.parse("[\\"${token}\\",[]]")` : `["${token}",[]]`}</script>${key(of)}`;
    for (const deep of [false, true]) for (const [one, two] of [["", ""], ["1".repeat(32), "2".repeat(32)]] as const) {
      const made = fileKeys(page("aaaaaaaa", one, deep));
      expect(made).toBe(fileKeys(page("bbbbbbbb", two, deep)));
      const token = /<!--~p1\.([0-9a-f]{32})-->/.exec(made)![1]!;
      const named = /data-borgo-islands="([0-9a-f]{32})"/.exec(made)?.[1] ?? "";
      expect([made, token === named, named === one && one !== ""]).toEqual([page(token, named, deep), false, false]);
      expect(fileKeys(page("aaaaaaaa", one, deep, "b"))).not.toContain(token);
      // a script of a stranger's before it
      expect(fileKeys(`<script>self.__b=["cccccccc",[]]</script>${page("aaaaaaaa", one, deep)}`)).toStartWith('<script>self.__b=["cccccccc",[]]');
    }
    for (const none of ['<script>self.__b=["aaaaaaaa"]</script>', "<!--~p1.aaaaaaaa-->"]) expect(fileKeys(none)).toBe(none);
  });

  // (server children a client component has not shown are data of the page's script, and past a depth a text in it: util.ts, recordsLiteral)
  test("a marker is sent as markup, as data, or as a text of data", () => {
    const marker = { "data-borgo-island": "Label", "data-borgo-iid": "R2", "data-borgo-key": "k3y" };
    for (const sent of ['<div data-borgo-iid="R2" data-borgo-key="k3y">', JSON.stringify(marker), JSON.stringify(JSON.stringify(marker))]) {
      const told = new PageIslands(() => "k3y");
      told.row("R2", "Label", "load", `{"key":"${told.key}"}`);
      told.see(new TextEncoder().encode(sent));
      expect([sent, Object.keys(table(told.tail((text) => text).table))]).toEqual([sent, ["R2"]]);
    }
  });

  test("props a stranger shaped are data: they end no script, and come back as they were", () => {
    const hostile = { "</script>": "</script><script>alert(1)</script>", comment: "<!--<script>", lines: "\u2028\u2029", constructor: "x", toString: 1, big: "x".repeat(1 << 20) };
    const own = JSON.parse('{"in":{"__proto__":{"polluted":1}}}') as Record<string, unknown>;
    const html = page(h(Island, { name: "Label", props: hostile }), h(Island, { name: "Label", props: own }));
    const tail = html.slice(html.indexOf('<script type="application/json"'));
    expect(tail.match(/<\/script/g)!.length).toBe(2);
    expect(tail).not.toContain("<!--");
    expect(tail).not.toMatch(/[\u2028\u2029]/);
    expect(table(html).i0![2]).toEqual(hostile);
    expect(JSON.stringify(table(html).i1![2])).toBe('{"in":{"__proto__":{"polluted":1}}}');
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
  });

  test("the same props twice are two islands, each with its own", () => {
    expect(table(page(isle("same"), isle("same")))).toEqual({ i0: ["Label", "load", { text: "same" }], i1: ["Label", "load", { text: "same" }] });
  });
});

describe("what the browser mounts", () => {
  let quiet: ReturnType<typeof spyOn>;
  const said: string[] = [];
  beforeAll(() => {
    GlobalRegistrator.register({ url: "https://app.test/" });
    quiet = spyOn(console, "error").mockImplementation((...all) => void said.push(all.join(" ")));
  });
  afterAll(async () => {
    quiet.mockRestore();
    await GlobalRegistrator.unregister();
  });
  afterEach(() => {
    for (const name of ["__BORGO_ROUTE__", "__bq"]) delete (self as never as Record<string, unknown>)[name];
    said.length = 0;
  });
  // (no React root: which elements it is asked for, and with what)
  const mounted = (body: string, known: object = islands) => {
    document.body.innerHTML = body;
    const asked: string[] = [];
    const makes = ((type: unknown, props: { text?: string } | null) => ({ type, props })) as never;
    const hydrateRoot = ((el: Element, tree: unknown) => void asked.push(`${el.id || el.getAttribute("data-borgo-iid")} ${/"text":"(\w+)"/.exec(JSON.stringify(tree))?.[1]}`)) as never;
    const look = mountIslands({ createElement: makes, hydrateRoot, islands: known as never });
    return { asked, look };
  };
  const forged = (more = "") => `<div id="forged" data-borgo-island="Label" data-borgo-client="load" data-borgo-props='{"text":"evil"}'${more}></div>`;
  // (the trees are looked at, not drawn: no provider around them)
  beforeAll(() => registerCsrf(null));

  test("the islands the server drew, each once, however often it looks", () => {
    const { asked, look } = mounted(ours);
    expect(asked).toEqual(["i0 one"]);
    look();
    expect(asked).toEqual(["i0 one"]);
  });

  test("a marker in the page's markup mounts nothing: with no key, another key, an id with no row, or props of its own", () => {
    for (const more of ["", ' data-borgo-iid="i0"', ' data-borgo-iid="i0" data-borgo-key="x"', ' data-borgo-iid="i7" data-borgo-key="k3y"', ' data-borgo-iid="toString" data-borgo-key="k3y"', ' data-borgo-iid="__proto__" data-borgo-key="k3y"', ' data-borgo-key="k3y"']) {
      expect([more, mounted(forged(more) + ours).asked]).toEqual([more, ["i0 one"]]);
    }
    expect(mounted(forged()).asked).toEqual([]);
  });

  test("two markers of one id: neither", () => {
    expect(mounted(forged(' data-borgo-iid="i0" data-borgo-key="k3y"') + ours).asked).toEqual([]);
  });

  test("a second marker of an id that is taken stays what it is", () => {
    const { asked, look } = mounted(ours);
    document.querySelector("[data-borgo-iid]")!.removeAttribute("data-borgo-key");
    document.body.insertAdjacentHTML("beforeend", forged(' data-borgo-iid="i0" data-borgo-key="k3y"'));
    look();
    expect(asked).toEqual(["i0 one"]);
  });

  test("a table in the page's markup is nobody's, and a second one of the key is none", () => {
    const theirs = (key: string) => `<script type="application/json" data-borgo-islands="${key}">{"i0":["Label","load",{"text":"evil"}]}</script>`;
    expect(mounted(forged(' data-borgo-iid="i0" data-borgo-key="x"') + theirs("x") + ours).asked).toEqual(["i0 one"]);
    expect(mounted(theirs("k3y") + ours).asked).toEqual([]);
    expect(said.join()).toContain("the page holds 2 tables");
    expect(mounted(forged(' data-borgo-iid="i0" data-borgo-key="x"') + theirs("x") + '<script type="text/plain" data-borgo-loader="x"></script>' + ours).asked).toEqual([]);
  });

  test("a name the app has no island of is not looked up on the object's prototype", () => {
    expect(mounted(ours.replace('["Label"', '["constructor"')).asked).toEqual([]);
  });

  test("on a page React hydrates whole, and in one a navigation came to, no table is read", () => {
    for (const name of ["__BORGO_ROUTE__", "__bq"]) {
      (self as never as Record<string, unknown>)[name] = "x";
      expect([name, mounted(ours).asked]).toEqual([name, []]);
      delete (self as never as Record<string, unknown>)[name];
    }
  });
});

registerCsrf({ createElement: h, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore });
registerIslands(islands, serverElement);
const ours = page(isle("one"));

// (the token of a navigation has letters past f, whose number in hex has a letter of its own: j is 6a)
test("a word is taken out in whichever case its references are written", async () => {
  const { unsaid } = await import("../src/island-server");
  for (const written of ["jz0", "&#x6a;z0", "&#x6A;&#X7A;0", "&#x006A&#x7a;&#48;"]) expect(unsaid("jz0")(`a${written}b`)).toBe("a-b");
});
