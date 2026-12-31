// What the router of pages by data (src/navigation-router.ts) shares and weighs. What it does is e2e/navigation-router.e2e.ts's
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { csrfCookieValue } from "../src/client-api";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

test("the token it asks with is the one csrfCookieValue reads", async () => {
  const had = { window: globalThis.window, document: globalThis.document, Node: globalThis.Node, Element: globalThis.Element, MutationObserver: globalThis.MutationObserver };
  const page = { cookie: "", getElementById: () => null };
  Object.assign(globalThis, { window: {}, document: page, Node: class { get nextSibling() { return null; } get parentNode() { return null; } }, Element: class {}, MutationObserver: class { observe() {} } });
  try {
    const { csrf } = (await import("../src/navigation-router")) as unknown as { csrf: () => string };
    const names = ["borgo_csrf", "__Host-borgo_csrf", "x_borgo_csrf", "borgo_csrf2", "other"];
    const values = ["a", "b", "", "a=b"];
    const ones = names.flatMap((name) => values.map((value) => `${name}=${value}`));
    const all = ["", "borgo_csrf", " borgo_csrf = a ; other=1", "borgo_csrf=a;borgo_csrf=a", "borgo_csrf=a; borgo_csrf=b; borgo_csrf=a"];
    for (const one of ones) for (const two of ones) all.push(one, `${one}; ${two}`, `x=1; ${one}; y; ${two}; __Host-borgo_csrf=a`);
    for (page.cookie of all) expect([page.cookie, csrf()]).toEqual([page.cookie, csrfCookieValue(page.cookie)]);
  } finally {
    Object.assign(globalThis, had);
  }
});

// (docs/design/navigation-format.md, section 10. Decision 53: 790 B of it are the forms of a page whose address changes. Decision 56: 330 are what a page is made of, that must not break the tab. Decision 47: 415 B of it are what puts a page on screen before all of it is laid out. Decision 61: 78 B are the rows of React's islands. 11 B: the first island of a tab may come in a late part, and its entry is there before it is drawn)
// (and 6 for the names the minifier chooses: a line of router.ts that is in no browser moved them, and the same code by a byte)
const BUDGET = 14_569 + 6;
test(`the reader, the applier and the router are within ${BUDGET} B gzip`, async () => {
  const { navigationDefine } = await import("../src/navigation-build");
  const weighs = async (entries: boolean, overs = "false", adapters = false) => {
    const built = await Bun.build({ entrypoints: [at("../src/navigation-router.ts")], minify: true, target: "browser", define: { ...navigationDefine(true), "globalThis.__BORGO_SLOTS__": `${overs !== "false"}`, "globalThis.__BORGO_OVERS__": overs, "globalThis.__BORGO_ENTRIES__": `${entries}`, "globalThis.__BORGO_ADAPTERS__": `${adapters}`, "process.env.NODE_ENV": '"production"' } });
    return Bun.gzipSync(Buffer.from(await built.outputs[0]!.text()), { level: 9 }).length;
  };
  expect(await weighs(false)).toBeLessThanOrEqual(BUDGET);
  // (in an app that has a client entry that stays, and in no other: section 10, decision 45)
  expect(await weighs(true)).toBeLessThanOrEqual(BUDGET + 300);
  // (in an app that has a page shown over another, and in no other: decision 50. It has a file of its own beside)
  expect(await weighs(false, '"nav-over-abcdefgh.js"')).toBeLessThanOrEqual(BUDGET + 1000);
  // (in an app that has islands of other frameworks, and in no other: decision 58)
  expect(await weighs(false, "false", true)).toBeLessThanOrEqual(BUDGET + 201);
});
