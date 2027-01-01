// What the two client entries make the browser download, asked of the bundler
// itself: a branch that stops folding, or an import that ties two modules
// together, changes nothing a page shows and is paid by every visitor.
//
// Three questions. What must never be in a production bundle is looked for by
// name. What only some apps use - the slots, the intercepted navigations - is
// looked for by name in the bundle of an app without it, and found in the
// bundle of an app with it, so that the names looked for are still the code's.
// And the bytes: client-bundle.budget.json holds what borgo's own code weighed
// when it was last recorded, and what it weighed at 1.7.0, which it may not
// exceed. A feature every page pays for is a number that moves in a diff.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { buildDefine, imageRemoteDefine, mutationsDefine, slotsDefine } from "../src/build";
import { usesDefine } from "../src/client-uses";
import { navigationDefine } from "../src/navigation-build";
import { tenantsDefine } from "../src/tenants-server";

// borgo's sources as the entries name them: from the entry's own folder, which is beside src/ (beforeAll). A full
// path with its slashes turned, C:/.../src/internal, is on Windows another module to the bundler than the
// C:\...\src\internal.ts the sources reach by ./internal: internal.ts was in the bundle twice there, once for
// the entry and once for mount.ts, and the bytes recorded on Windows were not the bytes of any other system
const SRC = "../../src";
const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { sideEffects?: boolean };
// The entries the build generates (build.ts, generateManifest) for an app without runtime images, written out:
// what is registered and what the runtime is handed, with no route and no island. An app with slots hands the
// runtime react's Suspense too
const registries = `import { registerCsrf, registerImageRuntime, registerIslands } from "${SRC}/internal"; registerIslands({}, createElement); registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });`;
const pageEntry = (slots: boolean) =>
  `import { Component, Fragment, ${slots ? "Suspense, " : ""}createContext, createElement, useContext, useSyncExternalStore } from "react"; import { flushSync, preload } from "react-dom"; import { hydrateRoot } from "react-dom/client"; ` +
  `${registries} import { mount } from "${SRC}/runtime"; mount({ createElement, hydrateRoot, Component, ${slots ? "Suspense, " : ""}routes: [], notFound: null, flushSync });`;
// (two files: the page's, and the one with React that it downloads for its first island)
const islandsEntry = `import { mountIslands } from "${SRC}/runtime"; mountIslands({ names: {}, load: () => import("./islands-react") });`;
const islandsReactEntry =
  'import { Fragment, createContext, createElement, useContext, useSyncExternalStore } from "react"; import { preload } from "react-dom"; import { hydrateRoot } from "react-dom/client"; ' +
  `${registries} import { islandsReact } from "${SRC}/runtime"; export const react = islandsReact({ createElement, hydrateRoot, islands: {} });`;

// a page that calls useMutation, in an app that does: what the hook costs it
const mutatingEntry = `${pageEntry(false)} import { useMutation, useShown } from "${SRC}/mutation"; globalThis.__used = [useMutation, useShown];`;

type Weight = { bytes: number; gzip: number };
type Budget = {
  // the bytes are the minifier's: they are held to on the bun they were recorded with
  bun: string;
  tolerance: Weight;
  recorded: Record<string, Weight>;
  // `paid`: what an entry may weigh over that version, for something the app was not asked about
  reference: { version: string; entries: Record<string, Weight>; paid: Record<string, Weight> };
};
const BUDGET = join(import.meta.dir, "client-bundle.budget.json");
const budget = JSON.parse(readFileSync(BUDGET, "utf8")) as Budget;
const line = (version: string) => version.split(".").slice(0, 2).join(".");
const sameBun = line(Bun.version) === line(budget.bun);

let dir: string;
// entry name -> the text of it and of all it imports statically
let ships: Record<string, string>;
// ...and of borgo's own code alone: react is the app's, and another version of it is not a change of borgo's
let own: Record<string, string>;

// the entry and what it imports statically, as one text
async function bundled(entries: string[], define: Record<string, string>, external: string[] = []): Promise<Record<string, string>> {
  const built = await Bun.build({
    entrypoints: entries.map((name) => join(dir, `${name}.ts`)),
    splitting: true,
    minify: true,
    metafile: true,
    naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
    define,
    external,
  });
  const text = new Map<string, string>();
  for (const output of built.outputs) text.set(basename(output.path), await output.text());
  const graph = new Map(Object.entries(built.metafile!.outputs).map(([path, o]) => [basename(path), o.imports]));
  const all = (name: string, seen = new Set<string>()): string => {
    if (seen.has(name)) return "";
    seen.add(name);
    const below = (graph.get(name) ?? []).filter((i) => i.kind === "import-statement").map((i) => all(basename(i.path), seen));
    return [text.get(name) ?? "", ...below].join("\n");
  };
  return Object.fromEntries(entries.map((name) => [name, all(`${name}.js`)]));
}

// a chunk is named by a hash of what it holds, and the files that import it say the name and the hash: weighed
// under one name, or the gzip of a file moves by a byte or two with a change that is not in it
const weigh = (text: string): Weight => {
  const named = text.replace(/-[a-z0-9]{8}\.js/g, "-00000000.js").replace(/"[a-z0-9]{8}"/g, '"00000000"');
  return { bytes: Buffer.byteLength(named), gzip: Bun.gzipSync(Buffer.from(named)).length };
};

beforeAll(async () => {
  dir = mkdtempSync(join(import.meta.dir, ".bundle-"));
  writeFileSync(join(dir, "page.ts"), pageEntry(false));
  writeFileSync(join(dir, "islands.ts"), islandsEntry);
  writeFileSync(join(dir, "islands-react.ts"), islandsReactEntry);
  // both, as a page has them whose island is live
  writeFileSync(join(dir, "islandsLive.ts"), `import { react } from "./islands-react"; ${islandsEntry.replace('import("./islands-react")', "Promise.resolve({ react })")}`);
  writeFileSync(join(dir, "slotted.ts"), pageEntry(true));
  writeFileSync(join(dir, "mutating.ts"), mutatingEntry);
  writeFileSync(join(dir, "navigating.ts"), pageEntry(false).replace("hydrateRoot }", "createRoot, hydrateRoot }").replace("mount({", "mount({ createRoot,"));
  // the build's own answers, for an app without slots and for one with them
  const plain = { ...buildDefine(false, {}), ...slotsDefine(false), ...mutationsDefine(false), ...tenantsDefine(false), ...navigationDefine(false), ...usesDefine(false, dir), ...imageRemoteDefine(false) };
  const reactItself = ["react", "react-dom", "react-dom/client"];
  ships = await bundled(["page", "islands", "islandsLive"], plain);
  own = {
    ...(await bundled(["page", "islands"], plain, reactItself)),
    ...(await bundled(["islandsLive"], plain, reactItself)),
    ...(await bundled(["slotted"], { ...buildDefine(false, {}), ...mutationsDefine(false), ...tenantsDefine(false), ...navigationDefine(false), ...slotsDefine(true) }, reactItself)),
    ...(await bundled(["mutating"], { ...plain, ...mutationsDefine(true) }, reactItself)),
    // with BORGO_NAVIGATION: the same page, that hands the tab to a page by data and takes it back
    ...(await bundled(["navigating"], { ...plain, ...navigationDefine(true) }, reactItself)),
  };
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// what the slots and the intercepted navigations are known by in a bundle: the
// entry of history, the parameter of the props, the keys the data rides under, the notice
const SLOTS = ["__borgo_over", "__borgo_from", "borgo:slots", "borgo:slot-error", "data-borgo-slot-error"];

describe("the client entries of a production build", () => {
  test("hold nothing of the dev channel", () => {
    expect(ships.page).toContain("borgo:scroll:");
    for (const said of ["borgo:devstamp", "/__borgo/dev", "unhandled rejection"]) expect(ships.page).not.toContain(said);
    // nor of the error overlay: its panel, its buttons, the doors they knock on
    for (const entry of ["page", "islands"]) {
      for (const said of ["data-borgo-open", "data-borgo-copy", "X-Borgo-Dev", "errors.json", "copy for an agent", "open in editor", ".borgo-ov"]) {
        expect(ships[entry]).not.toContain(said);
      }
    }
  });

  test("hold nothing that is the server's or the command line's", () => {
    // the table of error codes and a code said in a message, the words of borgo doctor and borgo upgrade, the engine
    for (const entry of ["page", "islands", "slotted"]) {
      for (const said of ["BORGO_E", "borgo doctor", "borgo upgrade", "BORGO_ENGINE", "X-Borgo-Internal", "node:fs"]) {
        expect(own[entry], `${entry}: ${said}`).not.toContain(said);
      }
    }
  });

  // the bundler follows a name through a list of exports to the module that
  // holds it only where package.json says the modules have no side effects
  test.if(pkg.sideEffects === false)("a page of islands does not ship the navigation, nor a page without messages t()", () => {
    for (const entry of ["islands", "islandsLive"]) {
      expect(ships[entry]).toContain("data-borgo-island");
      for (const said of ["borgo:scroll:", "data-borgo-native", "borgo-announcer"]) expect(ships[entry]).not.toContain(said);
    }
    // nor React, which comes with the first island that is to live
    expect(ships.islandsLive).toContain("Minified React error");
    expect(ships.islands).not.toContain("Minified React error");
    for (const entry of ["page", "islands"]) expect(ships[entry]).not.toContain("PluralRules");
  });

  test("an app without slots ships nothing of them, and an app with slots ships them", () => {
    for (const entry of ["page", "islands"]) {
      for (const said of SLOTS) expect(ships[entry], `${entry}: ${said}`).not.toContain(said);
      expect(ships[entry]).not.toContain("__BORGO_SLOTS__");
    }
    for (const said of SLOTS) expect(own.slotted, said).toContain(said);
  });

  test("an app that does not import borgo-framework/mutation ships nothing of it, and one that does ships it", () => {
    // the two headers, and the method of the runtime that only the hook calls
    for (const said of ["X-Borgo-Held", "X-Borgo-Stale", "patterns"]) {
      for (const entry of ["page", "islands", "slotted"]) expect(own[entry], `${entry}: ${said}`).not.toContain(said);
      expect(own.mutating, said).toContain(said);
    }
    for (const entry of ["page", "islands", "slotted", "mutating"]) expect(own[entry]).not.toContain("__BORGO_MUTATIONS__");
    // nor of tenants, in an app without: not a byte
    for (const entry of ["page", "islands", "slotted", "mutating"]) expect(own[entry]).not.toMatch(/tenant/i);
    // nor, without BORGO_NAVIGATION, of the way to a page by data
    for (const entry of ["page", "islands", "slotted", "mutating"]) expect(own[entry]).not.toMatch(/__bt|__BORGO_NAV/);
  });
});

// BORGO_RECORD_BUDGET=1 bun test test/client-bundle.test.ts writes what it measured as the recorded numbers
describe.if(sameBun)("the weight of borgo's own code in the client entries", () => {
  test("is what client-bundle.budget.json recorded", () => {
    const measured = Object.fromEntries(Object.entries(own).map(([entry, text]) => [entry, weigh(text)]));
    if (process.env.BORGO_RECORD_BUDGET === "1") {
      writeFileSync(BUDGET, `${JSON.stringify({ ...budget, bun: Bun.version, recorded: measured }, null, 2)}\n`);
      return;
    }
    for (const [entry, now] of Object.entries(measured)) {
      const was = budget.recorded[entry]!;
      for (const unit of ["bytes", "gzip"] as const) {
        const said = `${entry}: ${now[unit]} ${unit}, recorded ${was[unit]} - if the change is meant, record it with BORGO_RECORD_BUDGET=1 and say in the commit what every page now pays for`;
        expect(now[unit], said).toBeLessThanOrEqual(was[unit] + budget.tolerance[unit]);
        // a saving is recorded too: left unrecorded, it is room the next change grows into unseen
        expect(now[unit], said).toBeGreaterThanOrEqual(was[unit] - budget.tolerance[unit]);
      }
    }
  });

  // the rule of 2.0: the same source ships no more JavaScript than under 1.7.0.
  // The two entries as that tag generated them (they registered the runtime
  // images of an app without any), bundled the same way from its sources
  // (a page of islands was one file there, with React in it. `paid`: what an entry may weigh over it, and why.
  // islandsLive, 23 B since 31/12: a download of React that fails while another island comes near is asked for once more -
  // that island stayed dead - and is not reported to a visitor who is leaving the page.
  // 10 B more: a table written for two keys at once is refused, or the html of a visitor could mount an island of the app)
  test(`an app that uses nothing newer ships no more of it than under ${budget.reference.version}`, () => {
    for (const [entry, was] of Object.entries(budget.reference.entries)) {
      const paid = budget.reference.paid[entry] ?? { bytes: 0, gzip: 0 };
      const then = { bytes: was.bytes + paid.bytes, gzip: was.gzip + paid.gzip };
      const now = weigh(own[entry]!);
      expect(now.bytes, `${entry}: ${now.bytes} bytes, ${then.bytes} at ${budget.reference.version}`).toBeLessThanOrEqual(then.bytes);
      expect(now.gzip, `${entry}: ${now.gzip} gzip, ${then.gzip} at ${budget.reference.version}`).toBeLessThanOrEqual(then.gzip);
    }
  });
});
