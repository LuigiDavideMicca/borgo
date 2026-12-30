// What a kept component holds that its page hydrates: client components, React's
// islands and the islands of other frameworks. A copy is html with them left
// out, and each document puts them in: so each case here is a page with a kept
// component beside the same page with the component drawn in its place, and the
// two are one document but for the values of its ids. In a browser: the kept
// pages of e2e/server-pages.e2e.ts and e2e/adapter-islands.e2e.ts.
import { afterAll, beforeEach, expect, test } from "bun:test";
import * as React from "react";
import { DocumentIslands, adapterServerElement, type AdapterRender } from "../src/adapter-server";
import type { IslandWatch } from "../src/adapter-islands";
import { islandServerElement, PageIslands } from "../src/island-server";
import { boundaryLayers, referenceTable } from "../src/boundaries";
import { Island, useLanguage } from "../src/index";
import { registerCsrf, registerIslands, withI18n, withIslandWatch } from "../src/internal";
import { keep, type KeepSlot } from "../src/keep";
import { keepServer, type KeepWiring } from "../src/keep-server";
import { OnlyIfDrawn } from "../src/only-if-drawn";
import { collect, engine } from "./ssr-string/engine";

const slot = (globalThis as unknown as Record<symbol, KeepSlot>)[Symbol.for("borgo.keep")]!;
slot.host = null;
registerCsrf(React as never);

// --- the client half of the app ------------------------------------------------
const Theme = React.createContext("no theme");
const Like = ({ id, labels = {} }: { id: number; labels?: Record<string, string>; children?: React.ReactNode }) => {
  const at = React.useId();
  return <button id={at} title={React.useContext(Theme)}>{id} {Object.keys(labels).join()}</button>;
};
// (a <title> is the drawing's in an <svg>, and the page's anywhere else)
const Dot = () => <g><title>a dot</title><circle r={1} tabIndex={0} /></g>;
const Choice = () => <option value="b">b</option>;
const table = referenceTable([Like, Dot, Choice]);

const Field = ({ label }: { label: string }) => { const id = React.useId(); return <label htmlFor={id}>{label}<input id={id} /></label>; };
const Tongue = () => <b>{useLanguage().lang}</b>;
let broken = false;
const renders: Record<string, AdapterRender> = {
  Svelte: ((props: { text: string }, { id }: { id: string }) => {
    if (broken) throw new Error("no");
    return { html: `<h2 id="${id}">${props.text}</h2>`, head: `<meta name="${id}">` };
  }) as never,
  Vue: (async (props: { text: string }, { id }: { id: string }) => (await Bun.sleep(1), { html: `<i id="${id}-v">${props.text}</i>` })) as never,
};
const index = { js: "loader.js", preload: [], islands: { Svelte: { js: ["svelte.js"], css: ["svelte.css"] }, Vue: { js: ["vue.js"], css: [] } } };
const Scope = ({ children }: { prefix: string; children?: unknown }) => children as never;
const scoped = islandServerElement(React as never, () => engine.scoping(), Scope);
const Nest = ({ text }: { text: string }) => <div><b>{text}</b><Island name="Svelte" props={{ text }} /></div>;
registerIslands({ Field, Tongue, Nest, Svelte: () => null, Vue: () => null } as never, adapterServerElement(React, { index, renders }, { base: "/assets/", failed: () => {} }, scoped));

// --- each case, kept and in its place ----------------------------------------
let drawn = 0;
const pair = (name: string, draw: (props: any) => React.ReactNode) => ({ Kept: keep(name, { revalidate: 60 }, (props: any) => (drawn++, draw(props))) as React.ComponentType<any>, Plain: draw as React.ComponentType<any> });
const cases = {
  client: pair("h.client", () => <ul><li>one <Like id={1} labels={{ z: "1", a: "2" }} /> after</li><li><Like key="k" id={2} /></li></ul>),
  svg: pair("h.svg", () => <svg><g><Dot /></g></svg>),
  island: pair("h.island", () => <section>before <Island name="Field" props={{ label: "a & b" }} /> after<Island name="Field" props={{ label: "two" }} client="visible" /></section>),
  adapter: pair("h.adapter", () => <section>before<Island name="Svelte" props={{ text: "sv" }} /> after<Island name="Vue" props={{ text: "vu" }} client="visible" /></section>),
  all: pair("h.all", async () => (await Bun.sleep(1), <div><Like id={1} /><Island name="Svelte" props={{ text: "sv" }} /><p><Island name="Field" props={{ label: "x" }} /></p><Like id={2} /></div>)),
};
const Says = keep("h.says", { revalidate: 60 }, () => <Island name="Tongue" />);
const Rows = keep("h.rows", { revalidate: 60 }, () => {
  const at = React.useId();
  return <section id={at}><Island name="Field" props={{ label: "one", at } as never} /><Island name="Svelte" props={{ text: "two", at } as never} /></section>;
});
const Boom = async (): Promise<never> => {
  await Bun.sleep(5);
  throw new Error("denied");
};
const Thrown = keep("h.thrown", { revalidate: 60 }, () => <React.Suspense fallback={<Island name="Field" props={{ label: "skeleton" }} />}><Island name="Field" props={{ label: "SECRET" }} /><Boom /></React.Suspense>);
const Outer = keep("h.outer", { revalidate: 60 }, () => <article><cases.client.Kept /></article>);
const deep = Array.from({ length: 20 }).reduce<object>((in_) => ({ in_ }), {}) as Record<string, string>;
const refusals: [string, React.ComponentType<any>, string][] = [
  ["server children", keep("h.children", { revalidate: 60 }, () => <Like id={1}><b>x</b></Like>), "the client component Like is given server children"],
  ["a list of them", keep("h.list", { revalidate: 60 }, () => <Like id={1}>{[<b key="1">x</b>]}</Like>), "the client component Like is given server children"],
  ["props of twenty levels", keep("h.deep", { revalidate: 60 }, () => <Like id={1} labels={deep} />), "a copy cannot hold: props.labels"],
  ["a client component in a Suspense", keep("h.suspense", { revalidate: 60 }, () => <React.Suspense fallback="wait"><Like id={1} /></React.Suspense>), "the client component Like stands inside a <Suspense>"],
  ["a client component in a <select>", keep("h.select", { revalidate: 60 }, () => <select defaultValue="b"><Choice /></select>), "the client component Choice stands inside a <select>"],
  ["<OnlyIfDrawn>", keep("h.guard", { revalidate: 60 }, () => <OnlyIfDrawn><b>x</b></OnlyIfDrawn>), "it holds an <OnlyIfDrawn>"],
  ["an island of another framework in one of React's", keep("h.nested", { revalidate: 60 }, () => <section>one<Island name="Nest" props={{ text: "in" }} /></section>), "an <Island> of another framework stands inside one of React's"],
  ["an island that failed", keep("h.fails", { revalidate: 60 }, () => <Island name="Svelte" props={{ text: "sv" }} />), "the server half of an <Island> in it failed"],
];

let lines: string[] = [];
const wiring: KeepWiring = {
  asked: true, React, renderToReadableStream: (() => {}) as never, dev: false, renderer: { engine: () => engine },
  layers: () => ({ ref: (type: unknown) => (type === Scope ? "island" : undefined), plain: true }),
  tenantOf: null, siteId: null, siteFor: () => null, languages: null, look: null, render: true, api: "http://127.0.0.1:9", apiDefaults: {}, retries: 0,
  apiFor: (() => () => {}) as never,
  log: (line) => void lines.push(line),
};
const server = keepServer(slot, wiring);
const host = slot.host;
afterAll(() => {
  slot.host = null;
});
beforeEach(() => {
  slot.host = host;
  lines = [];
  drawn = 0;
  broken = false;
});

// a document, as server.ts and util.ts have it: its body, what it says of its boundaries and what of its islands
async function page(tree: React.ReactNode, early = true) {
  const records: any[] = [];
  const islands = { rendered: 0 };
  const told = new PageIslands(() => "thekey");
  const adapters = new DocumentIslands(index as never, "/assets/", told);
  if (!early) adapters.headHtml("", (text) => text);
  const watch: IslandWatch = () => void islands.rendered++;
  watch.react = told;
  watch.adapter = adapters;
  const res = await server.around(async () => {
    const owner = server.page({ module: {}, layouts: [], pattern: "/", file: "p.tsx" } as never, table);
    const layers = { ...wiring.layers(), ...boundaryLayers(table, records, {}, { React }) };
    return new Response((await collect(engine.renderToHtml(withIslandWatch(<main>{tree}</main>, watch), { layers, owner }))).html);
  })(new Request("http://localhost/", { headers: { "X-Borgo-Purged": "e.0" } }));
  const [token, ...said] = records;
  let body = (await res.text()).replaceAll(token, "T");
  const head = adapters.headHtml("", (text) => text);
  told.see(new TextEncoder().encode(body));
  const { table: rows, tag } = told.tail((text) => text);
  const tail = rows + adapters.tail("", tag);
  // the ids of the page, by the order it has them in
  const ids: string[] = [];
  for (const [, id] of body.matchAll(/ (?:id|data-borgo-iid)="(\w+)"/g)) if (!ids.includes(id!)) ids.push(id!);
  // (a component that waits, kept or not, is numbered when it is drawn: by the order of the document too)
  const order = [...body.matchAll(/<!--~b(\d+)\.T-->/g)].map((m) => Number(m[1]));
  body = body.replace(/<!--~(\/?)b(\d+)\.T-->/g, (_, over, n) => `<!--~${over}b${order.indexOf(Number(n)) + 1}.T-->`);

  const settle = (text: string) => ids.map((id, i) => [id, `ID${i}`] as const).sort(([a], [b]) => b.length - a.length).reduce((all, [id, as]) => all.replaceAll(id, as), text);
  return { body: settle(body), said: order.map((n) => said[n - 1]), head: settle(head), tail: settle(tail).replace(/\{.*\}(?=<)/, (rows) => rows.slice(1, -1).split(/,(?="ID\d+":)/).sort().join()), reacts: islands.rendered - adapters.count, ids, raw: body, end: tail };
}
const facts = ({ body, said, head, tail, reacts }: Awaited<ReturnType<typeof page>>) => ({ body, said, head, tail, reacts });
const settled = async () => server.around(async () => new Response())(new Request("http://localhost/", { headers: { "X-Borgo-Purged": "e.0" } }));
await settled();

for (const [name, { Kept, Plain }] of Object.entries(cases)) {
  test(`${name}: one document with the component drawn in its place, twice on a page and from the copy`, async () => {
    const tree = (One: React.ComponentType<any>) => <><p>x</p><One />text<div><One /></div><Like id={9} /></>;
    const inPlace = await page(tree(Plain));
    expect(inPlace.body.length).toBeGreaterThan(100);
    expect(facts(await page(tree(Kept)))).toEqual(facts(inPlace));
    const again = await page(tree(Kept));
    expect(facts(again)).toEqual(facts(inPlace));
    expect(lines).toEqual([]);
    expect(drawn).toBe(1);
    // no two of one page's are the same, and none is the fill's
    expect(new Set(again.ids).size).toBe(again.ids.length);
    expect(again.raw).not.toMatch(/k[0-9a-f]{32}/);
  });
}

// what the browser reads: by the id of each marker, what it is mounted with
const mounted = (raw: string, tail: string) => {
  const rows = JSON.parse(/data-borgo-islands="thekey">([^<]*)</.exec(tail)?.[1] ?? "{}") as Record<string, [string, string, Record<string, unknown>]>;
  const markers = [...raw.matchAll(/data-borgo-iid="(\w+)" data-borgo-key="thekey"/g)].map(([, id]) => id!);
  return { markers, rows, told: markers.map((id) => rows[id]) };
};

test("the islands of a kept component have a row on every page it stands on, for the ids and the key it has there", async () => {
  for (let i = 0; i < 2; i++) {
    const { raw, end: tail, body } = await page(<><Rows /><Rows /></>);
    const { markers, rows, told } = mounted(raw, tail);
    expect(new Set(markers).size).toBe(4);
    expect(Object.keys(rows).sort()).toEqual([...markers].sort());
    expect(told.map((row) => [row![0], row![2].label ?? row![2].text])).toEqual([["Field", "one"], ["Svelte", "two"], ["Field", "one"], ["Svelte", "two"]]);
    // an id it was given is the one that is in the page
    const sections = [...raw.matchAll(/<section id="([^"]+)"/g)].map(([, id]) => id);
    expect(told.map((row) => row![2].at)).toEqual([sections[0], sections[0], sections[1], sections[1]]);
    expect(raw + tail).not.toMatch(/[0-9a-f]{32}/);
    expect(body.split('data-borgo-key="').length).toBe(5);
  }
  expect(lines).toEqual([]);
});

test("an island of another framework that waits keeps the id its html was made with", async () => {
  for (const One of [cases.adapter.Plain, cases.adapter.Kept]) {
    const { raw } = await page(<><One /><One /></>);
    const own = [...raw.matchAll(/data-borgo-iid="(\w+)"[^>]*><i id="(\w+)-v">/g)].map(([, id, inner]) => [id, inner]);
    expect(own.length).toBe(2);
    for (const [id, inner] of own) expect(inner).toBe(id!);
  }
});

test("a copy in a skeleton and in the content it stands for is two islands", async () => {
  const { Kept } = cases.island;
  await page(<Kept />);
  const Late = async () => (await Bun.sleep(5), <Kept />);
  const { raw, end: tail } = await page(<React.Suspense fallback={<Kept />}><Late /></React.Suspense>);
  const { markers, told } = mounted(raw, tail);
  expect(markers.length).toBe(4);
  expect(new Set(markers).size).toBe(4);
  expect(told.map((row) => row![2].label)).toEqual(["a & b", "two", "a & b", "two"]);
  expect(lines).toEqual([]);
});

test("an island of a kept component that was thrown away is told to nobody", async () => {
  const { raw, end: tail } = await page(<Thrown />);
  expect(raw).toContain("skeleton");
  expect(raw + tail).not.toContain("SECRET");
});

test("an island drawn after the head has left brings its stylesheet with it", async () => {
  const { Kept, Plain } = cases.adapter;
  await page(<Kept />);
  const [kept, plain] = [await page(<Kept />, false), await page(<Plain />, false)];
  expect(kept.body).toContain('<link rel="stylesheet" href="/assets/svelte.css"><div data-borgo-at>');
  expect(facts(kept)).toEqual(facts(plain));
});

test("a client component is drawn in the page it is on, and not in the fill", async () => {
  const { Kept } = cases.client;
  for (const theme of ["dark", "light"]) expect((await page(<Theme.Provider value={theme}><Kept /></Theme.Provider>)).body).toContain(`title="${theme}"`);
  expect(lines).toEqual([]);
});

test("one inside another kept component, and in a Suspense of the page", async () => {
  const { Plain } = cases.client;
  const inPlace = await page(<React.Suspense fallback="wait"><article><Plain /></article></React.Suspense>);
  // (the first draws it, and is streamed)
  const kept = () => page(<React.Suspense fallback="wait"><Outer /></React.Suspense>);
  expect((await kept()).body).toContain("<!--$?-->");
  expect(facts(await kept())).toEqual(facts(inPlace));
  expect(lines).toEqual([]);
});

test("an island's own reading falls under the rule of the fill", async () => {
  const { body } = await page(withI18n(<Says />, { lang: "it", messages: {} }));
  expect(body).toContain("<b>it</b>");
  expect(lines).toEqual([expect.stringMatching(/<h\.says> .*: read the language, and does not declare it/)]);
});

for (const [name, Kept, says] of refusals) {
  test(`${name}: drawn in its place, and said once`, async () => {
    broken = name === "an island that failed";
    for (let i = 0; i < 2; i++) await page(<Kept />).catch((error: Error) => expect([name, error.name]).toEqual(["<OnlyIfDrawn>", "BoundaryGuardError"]));
    expect(lines).toEqual([expect.stringContaining(says)]);
  });
}

test("what is in a copy is counted as it weighs", async () => {
  const { KeepStore } = await import("../src/keep-store");
  const store = new KeepStore(0);
  const copy = { html: [["a"], ["b"]], holes: [{ type: Like, props: "x".repeat(1000), fmt: {} }], islands: 0, token: "k", tenant: "", name: "n", tags: [], until: Infinity, contexts: new Set<object>(), stores: new Set<object>() };
  store.set("k", copy);
  expect(store.bytes).toBeGreaterThan(2000);
  store.set("k", { ...copy, holes: [{ island: { put: () => null, chars: 5000 }, fmt: {} }] });
  expect(store.bytes).toBeGreaterThan(10_000);
});
