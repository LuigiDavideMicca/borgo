// An AsyncLocalStorage answers for whoever runs the code, and a part of a page
// may be run by another visitor's request. Twice a read of one was left in
// borgo's sources that answered with it. So what borgo keeps for a request is
// in a RequestStore, which has no getStore(), and every raw read there is
// stands here, with why it is right. A new one fails this test: use here().
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const src = resolve(import.meta.dir, "../src");
// what reads where the code runs, by any of its names; and what makes a store that could be read so
const RAW = /\bgetStore\b|\brawStore\(|\.ambient\(|\bfillAmbient\(|\bnew (?:\w+\.)?AsyncLocalStorage\b|\bAsyncLocalStorage\s*\(/g;
const ALLOWED: Record<string, [line: string, why: string][]> = {
  "request-store.ts": [
    ["const own = AsyncLocalStorage.prototype.getStore;", "the one door, as it was before keep-watch.ts watches it"],
    ["readonly #store = new AsyncLocalStorage<T>();", "private to RequestStore"],
    ["return home ? home(() => rawStore(this.#store)) : rawStore(this.#store);", "in the page's own context; or where no page of react-dom's is drawn"],
    ["return rawStore(this.#store);", "the same"],
  ],
  "react-contexts.ts": [
    ["const drawn = new AsyncLocalStorage<Part>();", "which part of a page the code was started by: the answer to whose page it is, and no request's"],
    ["const token = rawStore(drawn);", "the same"],
    ["turn = { of: internals, before: was, under: turn, was: part, outside: rawStore(drawn) };", "put back when what draws is done"],
    ["const whose = new AsyncLocalStorage<string>();", "the self-check's own"],
    ["return home === undefined ? \"nothing\" : home === null ? \"nobody\" : home(() => rawStore(whose));", "the self-check's own"],
    ["Object.assign(drawnByReact, { home: homeHere, aside, sees: install, queued: () => (part ?? rawStore(drawn))?.queued !== false });", "by what kind of renderer: no request's"],
  ],
  "keep-watch.ts": [
    ["export const fillAmbient = (): Watching | undefined => filling.ambient();", "to compare"],
    ["export const nothingIn = (store: AsyncLocalStorage<unknown>): unknown => nobody(() => rawStore(store));", "an app's store, in the context of nobody"],
    ["const fill = fillAmbient();", "the fill a render is begun in: marked, and nothing is answered with it"],
    ["AsyncLocalStorage.prototype.getStore = function getStore(this: AsyncLocalStorage<unknown>) {", "the app's own read, which is answered as it would be"],
    ["const value = rawStore(this);", "the same"],
    ["const inside = fillAmbient();", "in a render that is nobody's: whatever fill it is, that one is refused, and nothing is answered with it"],
    ["if (nobodys()) fillAmbient()?.apart();", "the same"],
  ],
  "keep-server.ts": [
    ["if (fillAmbient() !== this) permissionSlot().current?.()?.heard();", "compared: whether the can it was given is asked by the fill itself"],
    ["if (this.outside(() => rawStore(store)) !== nothing) this.record(asyncContext());", "an app's store, in the context the fill was asked for in: compared, and refused if anything is there"],
    ["if (fillAmbient() !== this) this.refuse(\"resumed\", \"waited for something that another request settled, and went on in that one's async context\", \"wait for a promise of its own\");", "compared: another's is refused"],
    ["const fill = (fillAmbient() ?? drawing.fill?.()) as Fill | undefined;", "a can that is another's is refused in whatever fill it is, and nothing is answered with it"],
    ["for (const one of copy.stores as ReadonlySet<AsyncLocalStorage<unknown>>) if (outside(() => rawStore(one)) !== nothingIn(one)) return asyncContext();", "compared, as the first"],
    ["if (asking.ambient() !== at) at.astray = true;", "compared: the page's own, `at`, is what is used"],
  ],
  "second-drawing.ts": [["const here = marks.here() ?? marks.ambient();", "borgo dev: whether it is a drawing that is thrown away; what such a one is answered with was said to the same cookie"]],
  "ssr-string/engine.js": [["if (als && als.ambient() !== r) return als.run(r, withState, r, fn);", "compared, to enter it once"]],
};

test("nothing of borgo's reads an AsyncLocalStorage where the code happens to run, but for what is said here", () => {
  const found: Record<string, string[]> = {};
  for (const file of new Bun.Glob("**/*.{ts,tsx,js,mjs}").scanSync(src)) {
    const lines = readFileSync(join(src, file), "utf8").split(/\r?\n/).map((line) => line.trim()).filter((line) => !/^(\/\/|\*|\/\*)/.test(line) && line.search(RAW) !== -1);
    if (lines.length) found[file.replaceAll("\\", "/")] = lines;
  }
  expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([file, lines]) => [file, lines.map(([line]) => line)])));
});
test("a RequestStore cannot be asked without the page", async () => {
  const { RequestStore } = await import("../src/request-store");
  expect(Object.getOwnPropertyNames(RequestStore.prototype).sort()).toEqual(["ambient", "constructor", "here", "run"]);
  expect(Object.keys(new RequestStore())).toEqual([]);
});
