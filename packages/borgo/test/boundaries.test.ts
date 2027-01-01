// "use client" boundaries: the pure parts of the build step and of what crosses (src/boundaries.ts), on a file
// tree held in memory. No app is built here.
import { describe, expect, test } from "bun:test";
import { parseSync } from "oxc-parser";
import * as React from "react";
import { dirname, posix } from "node:path";
import {
  BoundaryBuildError,
  BoundaryPropError,
  boundaryEntryName,
  boundaryEntrySource,
  ISLANDS_ASK,
  boundaryLayers,
  boundaryRecord,
  boundaryTable,
  boundaryToken,
  classifyPages,
  onceLoaded,
  crossProps,
  ISLANDS_DOOR,
  moduleFacts,
  referenceTable,
  serverManifestSource,
  useClientDirective,
  type GraphIo,
  type ParseSync,
  NAVIGATION,
  WAIT,
} from "../src/boundaries";
import { boundaryTail, scriptJson } from "../src/util";
import { OnlyIfDrawn } from "../src/only-if-drawn";
import { boundariesJoinPages, boundarySourceMaps, forgetBoundaries, indexBoundaries, keepBoundaryMaps, readBoundaryIndex } from "../src/boundaries-build";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const parse = parseSync as unknown as ParseSync;
const client = (source: string, file = "x.tsx") => useClientDirective(parse(file, source), source);

describe("the directive", () => {
  test("is the literal text at the top of the module, before any statement", () => {
    expect(client(`"use client";\nexport const a = 1;`)).toBe(true);
    expect(client(`'use client'\nexport const a = 1;`)).toBe(true);
    expect(client(`#!/usr/bin/env node\n// a comment\n/* another */\n"use strict";\n"use client";\nexport {};`, "x.js")).toBe(true);
    expect(client(`\uFEFF"use client";export default 1`)).toBe(true);
  });
  test("and nothing else is", () => {
    expect(client(`import a from "./a";\n"use client";`)).toBe(false);
    expect(client(`const s = "use client";`)).toBe(false);
    expect(client(`// "use client"\nexport const a = 1;`)).toBe(false);
    expect(client(`/* "use client" */ export const a = 1;`)).toBe(false);
    expect(client(`"use\\x20client";\nexport const a = 1;`)).toBe(false);
    expect(client(`"use client" + "";\nexport const a = 1;`)).toBe(false);
    expect(client(`("use client");\nexport const a = 1;`)).toBe(false);
    expect(client(`"use client"\n(function () {})();`, "x.js")).toBe(false);
    expect(client("`use client`;\nexport const a = 1;")).toBe(false);
    expect(client(`function f() { "use client"; }\nexport default f;`)).toBe(false);
    expect(client(`"use server";\nexport async function a() {}`)).toBe(false);
    expect(client(`"use  client";`)).toBe(false);
  });
});

describe("one module", () => {
  test("what it takes from each module it names, and what it exports", () => {
    const facts = moduleFacts(
      "m.tsx",
      `import React, { useState as s, type T } from "react";
import * as K from "./kit";
import type { X } from "./types";
import "./side";
import D, { a } from "./named";
export { b as c, default as d } from "./re";
export * from "./star";
export * as ns from "./ns";
export default function Page() { return null; }
export const q = 1, [w] = [2];
const l = () => import("./lazy");
const no = (x: string) => import(x);
export type { Y } from "./types2";`,
      parse,
    );
    expect(facts.client).toBe(false);
    expect(facts.esm).toBe(true);
    expect(facts.edges).toEqual([
      { request: "react", names: ["default", "useState"] },
      { request: "./kit", names: "*" },
      { request: "./side", names: [] },
      { request: "./named", names: ["default", "a"] },
      { request: "./re", names: ["b"], as: "c" },
      { request: "./re", names: ["default"], as: "d" },
      { request: "./star", names: "*", as: "*" },
      { request: "./ns", names: "*", as: "ns" },
      { request: "./lazy", names: "*" },
    ]);
    expect(facts.exports).toEqual(["c", "d", "default", "ns", "q", "w"]);
    expect(facts.stars).toEqual(["./star"]);
  });
  test("a CommonJS file has no exports to read, and what it requires is asked of the caller", () => {
    const facts = moduleFacts("m.js", `"use client";\nexports.A = require("./a");`, parse, () => ["./a"]);
    expect(facts).toEqual({ client: true, esm: false, edges: [{ request: "./a", names: "*" }], exports: [], stars: [] });
  });
});

// ---- an app in memory
const files: Record<string, string> = {
  "/app/pages/_layout.tsx": `import Nav from "../components/Nav";\nimport { brand } from "../lib/brand";\nexport default function Layout({ children }) { return <body><Nav brand={brand} />{children}</body>; }`,
  "/app/pages/index.tsx": `import { Counter } from "../components/Counter";\nimport { rows } from "../lib/db";\nimport "../style.css";\nexport const hydrate = false;\nexport default function Page() { return <Counter start={rows.length} />; }`,
  "/app/pages/kit.tsx": `import { Dialog, helper } from "ui-kit";\nimport Card from "../components/Card";\nimport * as Counters from "../components/Counter";\nexport const hydrate = false;\nexport default function Page() { return <Card><Dialog /></Card>; }`,
  "/app/pages/all.tsx": `import * as Kit from "ui-kit";\nexport const hydrate = false;\nexport default function Page() { return <Kit.Tooltip />; }`,
  "/app/pages/plain.tsx": `import { rows } from "../lib/db";\nexport const hydrate = false;\nexport default function Page() { return <p>{rows.length}</p>; }`,
  "/app/components/Nav.tsx": `"use client";\nimport { Link } from "borgo-framework";\nexport default function Nav() { return <Link href="/">home</Link>; }`,
  "/app/components/Counter.tsx": `'use client';\nimport { useState } from "react";\nimport { format } from "../lib/format";\nexport function Counter() { return null; }\nexport function Other() { return null; }\nexport const answer = 42;`,
  "/app/components/Card.tsx": `"use client";\nimport { Counter } from "./Counter";\nexport default function Card({ children }) { return <div>{children}<Counter /></div>; }`,
  "/app/lib/brand.ts": `export const brand = "b";`,
  "/app/lib/db.ts": `import { secret } from "./secret";\nexport const rows = [secret];`,
  "/app/lib/secret.ts": `export const secret = "SERVER-ONLY";`,
  "/app/lib/format.ts": `export const format = (n: number) => String(n);`,
  "/app/style.css": `p { color: red }`,
  // a package: its entry is a server module that hands on what its client modules export
  "/app/node_modules/ui-kit/index.js": `export * from "./dialog.js";\nexport { helper } from "./helper.js";\nexport { Tip as Tooltip } from "./tip.js";`,
  "/app/node_modules/ui-kit/dialog.js": `"use client";\nimport { jsx } from "react/jsx-runtime";\nexport * from "./parts.js";\nexport function Dialog() { return jsx("dialog", {}); }\nexport default Dialog;`,
  "/app/node_modules/ui-kit/parts.js": `import { jsx } from "react/jsx-runtime";\nexport const Title = () => jsx("h2", {});\nexport default Title;`,
  "/app/node_modules/ui-kit/helper.js": `export const helper = () => 1;`,
  "/app/node_modules/ui-kit/tip.js": `"use client";\nexport const Tip = () => null;\nexport const Unused = () => null;`,
};
const io: GraphIo = {
  read: (file) => {
    if (!(file in files)) throw new Error("no file " + file);
    return files[file]!;
  },
  resolve: (request, from) => {
    if (request === "ui-kit") return "/app/node_modules/ui-kit/index.js";
    if (!request.startsWith(".")) return null;
    const base = posix.join(dirname(from).replaceAll("\\", "/"), request);
    return [base, base + ".tsx", base + ".ts", base + ".js"].find((f) => f in files) ?? null;
  },
  parse,
};
const page = (name: string) => ({ file: `${name}.tsx`, roots: [`/app/pages/${name}.tsx`, "/app/pages/_layout.tsx"] });

describe("the graph of a server page", () => {
  const found = classifyPages([page("index"), page("kit"), page("plain"), page("all")], io);
  test("is cut at its client modules, the app's and a package's, and each page has its own table", () => {
    expect(found.pages["index.tsx"]).toEqual({
      modules: [
        { file: "/app/components/Counter.tsx", names: ["Counter"] },
        { file: "/app/components/Nav.tsx", names: ["default"] },
      ],
      borgo: true,
    });
    expect(found.pages["kit.tsx"]!.modules).toEqual([
      { file: "/app/components/Card.tsx", names: ["default"] },
      // taken whole (import * as): every export, each a reference
      { file: "/app/components/Counter.tsx", names: ["Counter", "Other", "answer"] },
      { file: "/app/components/Nav.tsx", names: ["default"] },
      // through the package's entry, which is a server module and only hands names on: the one name the page
      // asked for, from the module that has it. The rest of the kit is in no entry of this page
      { file: "/app/node_modules/ui-kit/dialog.js", names: ["Dialog"] },
    ]);
    // the whole kit asked for (import * as): every name its entry hands on - `export *` never the default, the
    // names a client module exports again among them, and a name handed on under another by the one it has there
    expect(found.pages["all.tsx"]!.modules).toEqual([
      { file: "/app/components/Nav.tsx", names: ["default"] },
      { file: "/app/node_modules/ui-kit/dialog.js", names: ["Dialog", "Title"] },
      { file: "/app/node_modules/ui-kit/tip.js", names: ["Tip"] },
    ]);
    // a page whose only client module is its layout's
    expect(found.pages["plain.tsx"]!.modules).toEqual([{ file: "/app/components/Nav.tsx", names: ["default"] }]);
  });
  test("what only server components reach is on the server's side, and no client module is", () => {
    expect(found.server).toEqual([
      "/app/lib/brand.ts",
      "/app/lib/db.ts",
      "/app/lib/secret.ts",
      "/app/node_modules/ui-kit/helper.js",
      "/app/node_modules/ui-kit/index.js",
      "/app/pages/_layout.tsx",
      "/app/pages/all.tsx",
      "/app/pages/index.tsx",
      "/app/pages/kit.tsx",
      "/app/pages/plain.tsx",
    ]);
    expect(found.client).toEqual(["/app/components/Card.tsx", "/app/components/Counter.tsx", "/app/components/Nav.tsx", "/app/node_modules/ui-kit/dialog.js", "/app/node_modules/ui-kit/tip.js"]);
    // what a client module imports is the client's (format.ts, parts.js): never walked as a server module
    expect(found.server).not.toContain("/app/lib/format.ts");
    expect(found.server).not.toContain("/app/node_modules/ui-kit/parts.js");
  });
  test("a page's entry imports its client modules and nothing a server component alone reaches", () => {
    const entry = boundaryEntrySource(found.pages["index.tsx"]!, `import { hydrateRoot } from "react-dom/client";\nexport function boot() {}\n`, (f) => f.replace("/app/", "../"));
    expect(entry).toContain(`import { Counter as c0_0 } from "../components/Counter.tsx";`);
    expect(entry).toContain(`import { default as c1_0 } from "../components/Nav.tsx";`);
    expect(entry).toContain("boot([c0_0, c1_0], wrapBoundary);");
    expect(entry).toContain("\nfunction boot() {}");
    expect(entry).not.toContain("export ");
    for (const file of found.server) expect(entry).not.toContain(file.replace("/app/", "../"));
    expect(entry).not.toContain("secret");
    // a page none of whose client modules asks for borgo-framework registers nothing of it
    const bare = boundaryEntrySource({ modules: [{ file: "/app/components/Counter.tsx", names: ["Counter", "weird-name"] }], borgo: false }, "export function boot() {}", (f) => f);
    expect(bare).not.toContain("borgo-framework");
    expect(bare).toContain(`import { Counter as c0_0, "weird-name" as c0_1 } from "/app/components/Counter.tsx";`);
    expect(bare).toContain("boot([c0_0, c0_1]);");
  });
  test("the server's manifest names the same components in the same order", () => {
    const pageOf = found.pages["kit.tsx"]!;
    expect(boundaryTable(pageOf).map((e) => e.name)).toEqual(["default", "Counter", "Other", "answer", "default", "Dialog"]);
    const source = serverManifestSource({ "kit.tsx": pageOf }, (f) => f);
    expect(source).toContain(`"kit.tsx": () => Promise.all([import("/app/components/Card.tsx").then((m) => [m.default]), import("/app/components/Counter.tsx").then((m) => [m.Counter, m.Other, m.answer]),`);
    expect(source).toContain(`import("/app/node_modules/ui-kit/dialog.js").then((m) => [m.Dialog])]).then((found) => found.flat()),`);
    const entry = boundaryEntrySource(pageOf, "", (f) => f);
    expect(entry).toContain("boot([c0_0, c1_0, c1_1, c1_2, c2_0, c3_0], wrapBoundary);");
  });
  // `export const hydrate = "visible"` in a client component's own file
  const near = (components: Record<string, string>, places = "") => {
    const names = Object.keys(components);
    const more: Record<string, string> = { "/app/pages/n.tsx": `${names.map((name) => `import { ${name} } from "../c/${name}";`).join("\n")}\nexport const hydrate = false;\nexport default () => null;${places}` };
    for (const [name, says] of Object.entries(components)) more[`/app/c/${name}.tsx`] = `"use client";\n${says}\nexport function ${name}() { return null; }`;
    const all = { ...files, ...more };
    const resolve: GraphIo["resolve"] = (request, from) => {
      if (!request.startsWith(".")) return request === "kit" ? "/app/node_modules/kit/index.js" : null;
      const base = posix.join(dirname(from).replaceAll("\\", "/"), request);
      return [base, `${base}.tsx`, `${base}.ts`].find((f) => f in all) ?? null;
    };
    return classifyPages([{ file: "n.tsx", roots: ["/app/pages/n.tsx"] }], { ...io, read: (f) => (all as Record<string, string>)[f] ?? io.read(f), resolve }, (f) => f.slice(5));
  };
  const VISIBLE = 'export const hydrate = "visible";';
  test("a page waits where every client component of it says so, and one that does not is named", () => {
    for (const says of [VISIBLE, "export const hydrate = 'visible' as const;", 'export const hydrate: "visible" = "visible";']) {
      const all = near({ A: says, B: VISIBLE });
      expect([says, all.pages["n.tsx"]!.waits, all.pages["n.tsx"]!.modules.map((m) => m.names), all.warnings]).toEqual([says, true, [["A"], ["B"]], []]);
    }
    const some = near({ A: VISIBLE, B: "", C: VISIBLE });
    expect(some.pages["n.tsx"]!.waits).toBeUndefined();
    expect(some.warnings).toEqual([expect.stringMatching(/^pages\/n\.tsx: its client components do not wait to be near.*c\/B\.tsx does not say export const hydrate = "visible"/)]);
    // (a word that is nearly the one, where no other component says it)
    expect(near({ A: 'export const hydration = "visible";' }).warnings).toEqual([expect.stringMatching(/^c\/A\.tsx begins with "use client" and exports hydration, which borgo does not read: .*export const hydrate = "visible"/)]);
    expect(near({ A: "export const Hydrate = () => null;" }).warnings).toEqual([]);
    // nobody asked to wait: nothing to say, and nothing in the page
    expect([near({ A: "", B: "" }).warnings, near({ A: "" }).pages["n.tsx"]]).toEqual([[], { modules: [{ file: "/app/c/A.tsx", names: ["A"] }], borgo: false }]);
  });
  test("another value of it, or one that is no literal, is an error that names the file: in the app, for a package may export what it likes", () => {
    for (const says of ["export const hydrate = false;", 'export const hydrate = "idle";', 'export let hydrate = "visible";', 'const when = "visible";\nexport const hydrate = when;', 'const hydrate = "visible";\nexport { hydrate };', "export function hydrate() {}", 'export { hydrate } from "../lib/format";', "export const hydrate = `visible`;", "export class hydrate {}"])
      expect(() => near({ A: says }), says).toThrow(/c\/A\.tsx.*hydrate.*"visible".*\[BORGO_E4150\]/s);
    for (const none of ["const hydrate = false;", "export type hydrate = 1;", "export const other = 1;"]) expect(near({ A: none }).pages["n.tsx"]!.waits).toBeUndefined();
    files["/app/node_modules/kit/index.js"] = `"use client";\nexport const hydrate = () => 1;\nexport const K = () => null;`;
    try {
      expect(near({ A: 'import { K } from "kit";' }).pages["n.tsx"]!.waits).toBeUndefined();
      const more: Record<string, string> = { "/app/pages/k.tsx": 'import { K } from "kit";\nexport const hydrate = false;\nexport default () => <K />;' };
      const found = classifyPages([{ file: "k.tsx", roots: ["/app/pages/k.tsx"] }], { ...io, read: (f) => more[f] ?? io.read(f), resolve: (r, from) => (r === "kit" ? "/app/node_modules/kit/index.js" : io.resolve(r, from)) });
      expect(found.pages["k.tsx"]).toEqual({ modules: [{ file: "/app/node_modules/kit/index.js", names: ["K"] }], borgo: false });
    } finally {
      delete files["/app/node_modules/kit/index.js"];
    }
  });
  test("the word is the build's, and is in no table of components: a file that hands others on says it for itself", () => {
    const more: Record<string, string> = {
      "/app/c/A.tsx": `"use client";\n${VISIBLE}\nexport const A = () => null;`,
      "/app/c/B.tsx": `"use client";\n${VISIBLE}\nexport const B = () => null;`,
      "/app/c/all.tsx": '"use client";\nexport * from "./A";\nexport * from "./B";',
      "/app/pages/n.tsx": 'import * as All from "../c/all";\nimport * as Only from "../c/A";\nexport const hydrate = false;\nexport default () => <All.A />;',
    };
    const all = { ...files, ...more };
    const resolve: GraphIo["resolve"] = (r, from) => [`${posix.join(dirname(from).replaceAll("\\", "/"), r)}.tsx`].find((f) => f in all) ?? null;
    const found = classifyPages([{ file: "n.tsx", roots: ["/app/pages/n.tsx"] }], { ...io, read: (f) => (all as Record<string, string>)[f]!, resolve }, (f) => f.slice(5));
    expect(found.pages["n.tsx"]!.modules.map((m) => m.names)).toEqual([["A"], ["A", "B"]]);
    expect(found.pages["n.tsx"]!.waits).toBeUndefined();
    expect(found.warnings.join()).toContain("c/all.tsx does not say");
  });
  test("a page, a layout or a slot that is itself a client module is refused, and so is a client module whose exports cannot be read", () => {
    const withFiles = (more: Record<string, string>): GraphIo => ({ ...io, read: (f) => more[f] ?? io.read(f), resolve: (r, from) => (r === "old-kit" ? "/app/node_modules/old-kit/index.js" : io.resolve(r, from)) });
    expect(() => classifyPages([{ file: "c.tsx", roots: ["/app/pages/c.tsx"] }], withFiles({ "/app/pages/c.tsx": `"use client";\nexport const hydrate = false;\nexport default () => null;` }), (f) => f.slice(5))).toThrow(/pages\/c\.tsx begins with "use client".*\[BORGO_E4150\]/);
    const cjs = withFiles({ "/app/pages/o.tsx": `import { Old } from "old-kit";\nexport default () => <Old />;`, "/app/node_modules/old-kit/index.js": `"use client";\nexports.Old = function () {};` });
    expect(() => classifyPages([{ file: "o.tsx", roots: ["/app/pages/o.tsx"] }], cjs)).toThrow(BoundaryBuildError);
    expect(() => classifyPages([{ file: "o.tsx", roots: ["/app/pages/o.tsx"] }], cjs)).toThrow(/old-kit\/index\.js.*CommonJS/);
  });
  test("a client module that imports <Island> from borgo is refused, its own file named (BORGO_E4156)", () => {
    const withFiles = (more: Record<string, string>): GraphIo => ({ ...io, read: (f) => more[f] ?? io.read(f), resolve: (r, from) => (r in more ? r : r === "other-kit" ? null : [`/app/components/${r.slice(2)}.tsx`].find((f) => r.startsWith("./") && from.startsWith("/app/components/") && f in more) ?? (r.startsWith("../components/") && `/app/components/${r.slice(14)}.tsx` in more ? `/app/components/${r.slice(14)}.tsx` : io.resolve(r, from))) });
    const pageOf = `import { Shell } from "../components/Shell";\nexport const hydrate = false;\nexport default () => <Shell />;`;
    const classify = (more: Record<string, string>) => classifyPages([{ file: "i.tsx", roots: ["/app/pages/i.tsx"] }], withFiles({ "/app/pages/i.tsx": pageOf, ...more }), (f) => f.slice(5));
    // the boundary's own file
    const own = { "/app/components/Shell.tsx": `"use client";\nimport { Island } from "borgo-framework";\nexport const Shell = () => <Island name="Clock" />;` };
    expect(() => classify(own)).toThrow(BoundaryBuildError);
    let thrown: unknown;
    try {
      classify(own);
    } catch (e) {
      thrown = e;
    }
    expect((thrown as BoundaryBuildError).code).toBe("BORGO_E4156");
    expect((thrown as BoundaryBuildError).message).toMatch(/^components\/Shell\.tsx imports Island from borgo-framework.*without <Island>.* \[BORGO_E4156\]$/);
    // a client module the boundary imports, under another local name
    const below = {
      "/app/components/Shell.tsx": `"use client";\nimport { Inner } from "./Inner";\nexport const Shell = () => <Inner />;`,
      "/app/components/Inner.tsx": `import { Island as Alone } from "borgo-framework";\nexport const Inner = () => <Alone name="Clock" />;`,
    };
    expect(() => classify(below)).toThrow(/^components\/Inner\.tsx imports Island from borgo-framework.*\[BORGO_E4156\]$/);
    // the word in a comment or a string, a type, another package's Island, another name of borgo's: not refused
    const fine = {
      "/app/components/Shell.tsx": `"use client";\n// an <Island> would be import { Island } from "borgo-framework"\nimport { Island } from "other-kit";\nimport type { Island as T } from "borgo-framework";\nimport { Link } from "borgo-framework";\nexport const Shell = () => <Island title='import { Island } from "borgo-framework"'><Link href="/" /></Island>;`,
    };
    expect(classify(fine).pages["i.tsx"]).toEqual({ modules: [{ file: "/app/components/Shell.tsx", names: ["Shell"] }], borgo: true });
  });
  test("a component that is a boundary only because a client module exports it again, and that a server module of the page imports from where it is written, is named", () => {
    const more: Record<string, string> = {
      "/app/pages/rows.tsx": `import { UserRow, Badge } from "../components/client";\nimport { UserRow as Row } from "../components/UserRow";\nexport const hydrate = false;\nexport default function Page() { return <><UserRow /><Row user={{}} /><Badge /></>; }`,
      "/app/pages/fine.tsx": `import { UserRow } from "../components/client";\nimport { helper } from "../components/UserRow";\nexport const hydrate = false;\nexport default function Page() { return <UserRow />; }`,
      "/app/components/client.tsx": `"use client";\nexport { UserRow } from "./UserRow";\nexport * from "./Badge";`,
      "/app/components/UserRow.tsx": `export function UserRow() { return null; }\nexport const helper = 1;`,
      "/app/components/Badge.tsx": `export function Badge() { return null; }`,
    };
    const withMore: GraphIo = { ...io, read: (f) => more[f] ?? io.read(f), resolve: (r, from) => { const base = posix.join(dirname(from).replaceAll("\\", "/"), r); return r.startsWith(".") ? ([base, base + ".tsx"].find((f) => f in more) ?? io.resolve(r, from)) : io.resolve(r, from); } };
    const one = (name: string) => classifyPages([{ file: `${name}.tsx`, roots: [`/app/pages/${name}.tsx`] }], withMore, (f) => f.slice(5));
    expect(one("rows").warnings).toEqual([
      `pages/rows.tsx: UserRow of components/UserRow.tsx is a client component of this page because components/client.tsx ("use client") exports it again, and pages/rows.tsx imports it from components/UserRow.tsx as well: it is one value, so there too it is rendered as a boundary and its props are sent to the browser - import it from the client module everywhere, or write "use client" in components/UserRow.tsx [BORGO_E4155]`,
    ]);
    // another name of that module, or no import of it at all: nothing to say
    expect(one("fine").warnings).toEqual([]);
    expect(found.warnings).toEqual([]);
  });
  test("an entry's name is its page's, and no two pages share one", () => {
    const taken = new Set<string>();
    expect(["index.tsx", "blog/[slug].tsx", "blog-slug.tsx", "(shop)/cart.tsx", "[...all].tsx"].map((f) => boundaryEntryName(f, taken))).toEqual(["b-index", "b-blog-slug", "b-blog-slug-2", "b-shop-cart", "b-all"]);
  });
});

describe("references", () => {
  const A = () => null, B = React.memo(() => null), Inner = () => null;
  const Tabs = Object.assign(() => null, { List: Inner, Panel: React.forwardRef(() => null), size: 3, A });
  const kit = { Row: () => null, label: "x" };
  const table = referenceTable([A, B, "a string", 42, null, Tabs, kit, A]);
  test("a component is found by identity, as the first entry that is it", () => {
    expect(table.get(A)).toBe(0);
    expect(table.get(B)).toBe(1);
    expect(table.get(Tabs)).toBe(5);
    expect(table.get(kit)).toBe(6);
  });
  test("and what an export holds under a name of its own, by that name", () => {
    expect(table.get(Inner)).toEqual([5, "List"]);
    expect(table.get(Tabs.Panel)).toEqual([5, "Panel"]);
    expect(table.get(kit.Row)).toEqual([6, "Row"]);
    // what is inside React's own wrappers is not a component of the page
    expect(table.has((B as unknown as { type: object }).type)).toBe(false);
  });
  test("nothing else is a reference: a twin function, a name, an object from a request", () => {
    expect(table.get(() => null)).toBeUndefined();
    expect(table.get(JSON.parse('{"$$typeof":"x","type":"script"}'))).toBeUndefined();
    expect(table.get(Object.prototype)).toBeUndefined();
    expect(table.get(Function.prototype)).toBeUndefined();
  });
});

describe("what crosses a boundary", () => {
  const h = React.createElement;
  let n = 0;
  const slot = (node: unknown): [number, unknown] => [n++, { slotOf: node }];
  const cross = (props: unknown) => ((n = 0), crossProps(props, slot, "Card"));
  test("JSON crosses as it is, and the component is given on the server what the browser reads back", () => {
    const props = { title: "a", count: 3, ok: false, none: null, gone: undefined, list: [1, "two", [3], { deep: { x: 1 } }], bare: Object.assign(Object.create(null), { k: "v" }) };
    const c = cross(props);
    expect(c.slots).toEqual([]);
    expect(JSON.parse(JSON.stringify(c.wire))).toEqual({ title: "a", count: 3, ok: false, none: null, list: [1, "two", [3], { deep: { x: 1 } }], bare: { k: "v" } });
    expect(c.local).toEqual(JSON.parse(JSON.stringify(c.wire)));
    expect("gone" in c.local).toBe(false);
    expect(cross({}).wire).toBeUndefined();
    expect(cross(null)).toEqual({ wire: undefined, slots: [], els: [], local: {} });
    expect(boundaryRecord(4, cross({}))).toEqual([4]);
    expect(boundaryRecord([4, "Tab"], cross({ a: 1 }))).toEqual([[4, "Tab"], { a: 1 }] as never);
  });
  test("an element is a server child: a slot, named by its place and not written among the data", () => {
    const child = h("p", null, "x"), icon = h("i"), last = h("b");
    const c = cross({ title: "t", children: child, items: [{ icon }, "text", last] });
    expect(c.slots).toEqual([[0, "children"], [1, "items", 0, "icon"], [2, "items", 2]]);
    expect(JSON.stringify(c.wire)).toBe('{"title":"t","items":[{},"text",0]}');
    expect(c.local.children).toEqual({ slotOf: child });
    expect((c.local.items as unknown[])[2]).toEqual({ slotOf: last });
    expect(boundaryRecord(1, cross({ children: child }))).toEqual([1, 0, [[0, "children"]]]);
    // data cannot make a slot: a string that looks like a reference is a string, an object that looks like an element is data
    const forged = cross({ a: "$s0", b: "~b0", c: JSON.parse('{"$$typeof":"Symbol(react.transitional.element)","type":"script","props":{}}') });
    expect(forged.slots).toEqual([]);
    expect(JSON.parse(JSON.stringify(forged.wire)).c.type).toBe("script");
  });
  test("an element wrapped in <OnlyIfDrawn> is a slot of what it holds, registered as one that is sent only where it is drawn", () => {
    const secret = h("p", null, "s");
    const seen: [unknown, boolean | undefined][] = [];
    const c = crossProps({ children: h(OnlyIfDrawn, null, secret), list: [h(OnlyIfDrawn, null, "a", "b"), h("i")] }, (node, guarded) => (seen.push([node, guarded]), [seen.length - 1, null]), "Gate");
    expect(seen).toEqual([[secret, true], [["a", "b"], true], [h("i"), undefined]]);
    expect(c.slots).toEqual([[0, "children"], [1, "list", 0], [2, "list", 1]]);
    // a twin of it is no guard: the server knows its own by identity
    const twin = ({ children }: { children?: unknown }) => children;
    seen.length = 0;
    crossProps({ children: h(twin as never, null, secret) }, (node, guarded) => (seen.push([node, guarded]), [0, null]));
    expect(seen[0]![1]).toBeUndefined();
  });
  test("what cannot cross is refused with a code and the path of the prop", () => {
    class Money { constructor(readonly cents: number) {} }
    const self: Record<string, unknown> = {};
    self.me = self;
    const refused: [unknown, RegExp][] = [
      [{ onSave() {} }, /^a function \(onSave\) cannot be passed from a server component to a client component: props\.onSave of <Card> \[BORGO_E4151\]$/],
      [{ on: () => {} }, /a function \(on\) cannot.*props\.on of/],
      [{ items: [{ label: "a" }, { run: function () {} }] }, /a function \(run\).*props\.items\[1\]\.run of <Card>/],
      [{ "first name": Symbol("s") }, /a symbol cannot.*props\["first name"\] of/],
      [{ big: 10n }, /a bigint.*props\.big/],
      [{ price: new Money(1) }, /an instance of Money.*props\.price/],
      [{ when: new Date(0) }, /an instance of Date.*props\.when/],
      [{ set: new Map() }, /an instance of Map.*props\.set/],
      [{ later: Promise.resolve(1) }, /an instance of Promise.*props\.later/],
      [{ re: /x/ }, /an instance of RegExp.*props\.re/],
      [{ n: NaN }, /NaN \(a number JSON cannot write\).*props\.n/],
      [{ n: [1, Infinity] }, /Infinity.*props\.n\[1\]/],
      [{ list: [1, undefined] }, /undefined in a list.*props\.list\[1\]/],
      [{ list: [, 1] }, /undefined in a list.*props\.list\[0\]/],
      [{ self }, /an object that holds itself.*props\.self\.me/],
    ];
    for (const [props, message] of refused) {
      let thrown: unknown;
      try { cross(props); } catch (e) { thrown = e; }
      expect(thrown).toBeInstanceOf(BoundaryPropError);
      expect((thrown as BoundaryPropError).message).toMatch(message);
      expect((thrown as BoundaryPropError).code).toBe("BORGO_E4151");
    }
    // A KEY NAMED __proto__ IN DATA IS DROPPED, on both sides (S4-1: it was refused, and a page whose data held
    // one - JSON.parse('{"__proto__":{}}') - answered 500). It is what React's own server components do: their
    // client never assigns that key. Not written, not handed to the component on the server, and nothing is
    // given a prototype by it
    for (const props of [{ row: JSON.parse('{"__proto__":{"dangerouslySetInnerHTML":{"__html":"x"}},"a":1}') }, JSON.parse('{"__proto__":{"x":1},"row":{"a":1}}')]) {
      const crossed = cross(props);
      expect(JSON.stringify(crossed.wire)).toBe('{"row":{"a":1}}');
      expect(JSON.stringify(crossed.wire)).not.toContain("__proto__");
      const row = crossed.local.row as Record<string, unknown>;
      expect(Object.keys(row)).toEqual(["a"]);
      expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
      expect(Object.getPrototypeOf(crossed.local)).toBe(Object.prototype);
      expect((crossed.local as { x?: unknown }).x).toBeUndefined();
      expect((row as { dangerouslySetInnerHTML?: unknown }).dangerouslySetInnerHTML).toBeUndefined();
    }
    // depth: far above what a component is given, far below what the walk's own stack holds. Data a request can
    // shape (parsed JSON) is refused as this request's error, whatever its depth, and never as the renderer's
    const nest = (levels: number) => JSON.parse("[".repeat(levels) + "]".repeat(levels));
    // (S4-1: 64 it was, and a page whose data was 65 deep answered 500. 128 it is: what a script may hold is not
    // without end - Chromium refuses a script whose literal nests 988 deep, Firefox near there - and the
    // record is one literal for the page, with the elements written around the data)
    expect(JSON.stringify(cross({ d: nest(128) }).wire)).toBe(`{"d":${JSON.stringify(nest(128))}}`);
    for (const levels of [129, 5_000, 200_000]) {
      let thrown: unknown;
      try { cross({ d: nest(levels) }); } catch (e) { thrown = e; }
      expect(thrown).toBeInstanceOf(BoundaryPropError);
      expect((thrown as BoundaryPropError).message).toMatch(/^a value nested more than 128 levels deep cannot be passed.*props\.d(\[0\]){128} of <Card> \[BORGO_E4151\]$/);
    }
    const deepObject: Record<string, unknown> = {};
    let at = deepObject;
    for (let i = 0; i < 140; i++) at = at.k = {};
    expect(() => cross({ deepObject })).toThrow(BoundaryPropError);
    // the same object twice is not an object that holds itself
    const shared = { a: 1 };
    expect(JSON.stringify(cross({ x: shared, y: shared }).wire)).toBe('{"x":{"a":1},"y":{"a":1}}');
  });
  test("what is written is escaped as the page's own props script is, and read back whole", () => {
    const hostile = { text: "</script><script>alert(1)</script>", comment: "<!--~b0--><!--~/-->", sep: "a\u2028b\u2029c", key: { "</script>": 1, "constructor": "c", "toString": "t" }, quote: `"'\\` };
    const script = scriptJson([boundaryRecord(0, cross(hostile))]);
    expect(script).not.toContain("<");
    expect(script).not.toContain("\u2028");
    expect(script).not.toContain("\u2029");
    const back = (0, eval)(`(${script})`);
    expect(back[0][1]).toEqual(hostile);
  });
});

describe("a page's table", () => {
  test("is loaded once, and a load that failed is tried again by the next request, not remembered until a restart", async () => {
    let calls = 0;
    const table = onceLoaded(async () => {
      if (++calls === 1) throw new Error("a module of the page threw as it was imported");
      return [calls];
    });
    await expect(table()).rejects.toThrow("as it was imported");
    expect(await table()).toEqual([2]);
    expect(await table()).toEqual([2]);
    expect(table()).toBe(table());
    expect(calls).toBe(2);
  });
});

describe("the token of a document's markers", () => {
  test("is 8 characters a comment and a script can carry as they are, and another for each render", () => {
    const drawn = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const token = boundaryToken();
      expect(token).toMatch(/^[0-9a-z]{8}$/);
      drawn.add(token);
    }
    expect(drawn.size).toBe(200);
  });
});

describe("what the build records and the document says", () => {
  const plan = { classified: { pages: {}, server: [], client: [], warnings: [] }, entries: new Map([["index.tsx", ".borgo/b-index.tsx"], ["blog/[slug].tsx", ".borgo/b-blog-slug.tsx"]]) };
  const metafile = {
    outputs: {
      "./b-index-aaaa1111.js": { entryPoint: ".borgo/b-index.tsx", imports: [{ path: "./b-cccc3333.js", kind: "import-statement" }, { path: "./b-lazy4444.js", kind: "dynamic-import" }] },
      "./b-blog-slug-bbbb2222.js": { entryPoint: "./.borgo\\b-blog-slug.tsx", imports: [{ path: "./b-cccc3333.js", kind: "import-statement" }] },
      "./b-cccc3333.js": { imports: [{ path: "./b-dddd5555.js", kind: "import-statement" }] },
      "./b-dddd5555.js": { imports: [] },
      "./b-lazy4444.js": { imports: [] },
    },
  };
  test("each page's entry and the chunks it imports statically, through other chunks too, and none it only may ask for later", () => {
    expect(indexBoundaries(plan, metafile)).toEqual({
      "index.tsx": { entry: "b-index-aaaa1111.js", preload: ["b-cccc3333.js", "b-dddd5555.js"] },
      "blog/[slug].tsx": { entry: "b-blog-slug-bbbb2222.js", preload: ["b-cccc3333.js", "b-dddd5555.js"] },
    });
    // built with the pages' bundle (an app that has hydrated pages or islands too): the chunk that holds React is
    // the one the pages' entry imports, under whatever name the bundler gave it, and what only the pages use is
    // not a boundary page's to fetch
    const joined = {
      outputs: {
        "./client-eeee1111.js": { entryPoint: ".borgo/client.tsx", imports: [{ path: "./client-react222.js", kind: "import-statement" }, { path: "./client-rest3333.js", kind: "import-statement" }, { path: "./[...all]-ffff4444.js", kind: "dynamic-import" }] },
        "./b-index-aaaa1111.js": { entryPoint: ".borgo/b-index.tsx", imports: [{ path: "./client-react222.js", kind: "import-statement" }, { path: "./[shared]-5555aaaa.js", kind: "import-statement" }] },
        "./client-react222.js": { imports: [] },
        "./client-rest3333.js": { imports: [{ path: "./client-react222.js", kind: "import-statement" }] },
        "./[shared]-5555aaaa.js": { imports: [{ path: "./client-react222.js", kind: "import-statement" }] },
      },
    };
    expect(indexBoundaries({ entries: new Map([["index.tsx", ".borgo/b-index.tsx"]]) }, joined, (name) => name.replace(/[[\]]/g, ""))).toEqual({
      "index.tsx": { entry: "b-index-aaaa1111.js", preload: ["client-react222.js", "shared-5555aaaa.js"] },
    });
    expect(() => indexBoundaries({ ...plan, entries: new Map([["x.tsx", ".borgo/b-x.tsx"]]) }, metafile)).toThrow(/no file for \.borgo\/b-x\.tsx.*BORGO_E4150/);
  });
  test("a page that waits is marked, and the script that waits is one of its own; read back as data", () => {
    const waiting = { ...plan, entries: new Map([...plan.entries, [WAIT, ".borgo/b-wait.tsx"]]), classified: { ...plan.classified, pages: { "index.tsx": { modules: [], borgo: false, waits: true as const }, "blog/[slug].tsx": { modules: [], borgo: false } } } };
    const outputs = { ...metafile.outputs, "./b-wait-eeee5555.js": { entryPoint: ".borgo/b-wait.tsx", imports: [] } };
    const index = indexBoundaries(waiting, { outputs });
    expect([index["index.tsx"]!.waits, index["blog/[slug].tsx"]!.waits, index[WAIT]]).toEqual([true, undefined, { entry: "b-wait-eeee5555.js", preload: [] }]);
    const dir = mkdtempSync(join(tmpdir(), "borgo-boundaries-"));
    try {
      writeFileSync(join(dir, "boundaries.json"), JSON.stringify({ ...index, "x.tsx": { entry: "b-x.js", preload: [], waits: "yes" } }));
      expect(readBoundaryIndex(dir)).toEqual({ ...index, "x.tsx": { entry: "b-x.js", preload: [] } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("the end of a document that waits names its files in the records' script, asks for none of them, and has the tag of the one that waits", () => {
    const tail = boundaryTail({ records: ["t", [0]], entry: "https://cdn.test/assets/b-index-aaaa1111.js", preload: ["/assets/</script>.js"], wait: "/assets/b-wait-eeee5555.js", nav: ";self.x=1" }, ' nonce="n1"');
    expect(tail).toBe('<script nonce="n1">self.__b=["t",[0]];self.__bw=["https://cdn.test/assets/b-index-aaaa1111.js","/assets/\\u003c/script>.js"];self.x=1</script><script type="module" src="/assets/b-wait-eeee5555.js" nonce="n1"></script>');
  });
  test("the end of a document that is kept gives its markers another word, as the last thing its script does", () => {
    const of = { records: ["t", [0]], entry: "/assets/b-index-aaaa1111.js", preload: [], nav: ";self.x=1" };
    const [alone, kept] = [boundaryTail(of, ""), boundaryTail({ ...of, kept: true }, "")];
    expect(boundaryTail({ ...of, kept: false }, "")).toBe(alone);
    expect(kept).toMatch(/^<script>self\.__b=\["t",\[0\]\];self\.x=1;\(\(b,o\)=>[^<]*\(self\.__b,"\."\+self\.__b\[0\]\)<\/script>/);
    // what a page pays that is kept, and no other: before it is compressed with the rest
    expect(kept.length - alone.length).toBeLessThanOrEqual(480);
    expect(kept.replace(/;\(\(b,o\).*?(?=<\/script>)/, "")).toBe(alone);
  });
  test("the record is read as data: an address that is not a plain script name is not written into a document", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-boundaries-"));
    try {
      expect(readBoundaryIndex(dir)).toEqual({});
      writeFileSync(join(dir, "boundaries.json"), JSON.stringify({ "a.tsx": { entry: "b-a-1234.js", preload: ["b-5678.js", '"><script>', "../x.js", 7], nest: "//evil.test/n.js" }, "b.tsx": { entry: "//evil.test/x.js" }, "c.tsx": { entry: 'x" onload="y.js' }, "d.tsx": null, "e.tsx": { entry: "b-e-1234.js", nest: "b-9abc.js" } }));
      expect(readBoundaryIndex(dir)).toEqual({ "a.tsx": { entry: "b-a-1234.js", preload: ["b-5678.js"] }, "e.tsx": { entry: "b-e-1234.js", preload: [] } });
      writeFileSync(join(dir, "boundaries.json"), "{");
      expect(readBoundaryIndex(dir)).toEqual({});
      // and a build without the switch leaves nothing of one that had it
      writeFileSync(join(dir, "boundaries.json"), "{}");
      writeFileSync(join(dir, "boundaries.gen.ts"), "");
      writeFileSync(join(dir, "b-index.tsx"), "");
      writeFileSync(join(dir, "client.tsx"), "");
      forgetBoundaries(dir);
      expect(readdirSync(dir)).toEqual(["client.tsx"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("the end of the document: the records in a script under the page's nonce, then the chunks, then the entry", () => {
    const tail = boundaryTail({ records: [[0, { text: "</script><!--" }]], entry: "/assets/b-index-aaaa1111.js", preload: ["/assets/b-cccc3333.js"] }, ' nonce="n1"', (text) => text.replaceAll("/home/me", "[path]"));
    expect(tail).toBe(
      '<script nonce="n1">self.__b=[[0,{"text":"\\u003c/script>\\u003c!--"}]]</script>' +
        '<link rel="modulepreload" href="/assets/b-cccc3333.js" nonce="n1">' +
        '<script type="module" src="/assets/b-index-aaaa1111.js" nonce="n1"></script>',
    );
    expect(boundaryTail({ records: [[0, { at: "/home/me/app" }]], entry: "e.js", preload: [] }, "", (text) => text.replaceAll("/home/me", "[path]"))).toContain('"at":"[path]/app"');
    expect(boundaryTail({ records: ["t"], entry: "/assets/e.js", preload: [] }, "")).not.toContain("modulepreload");
  });
});

describe("a page's entry is everything the browser runs for its boundaries", () => {
  const src = join(dirname(import.meta.dir), "src");
  test("one file: the runtime is one tree and reads nothing of React's own records, and the entry asks for no file later, in a development bundle or a production one", async () => {
    const runtime = (await Bun.file(join(src, "boundary-runtime.js")).text()).replaceAll("\r\n", "\n");
    // (what bridged contexts between roots, when each boundary was a root, read a class component's fiber)
    expect(runtime).not.toContain("_reactInternals");
    // (with BORGO_NAVIGATION it asks for the router of pages by data: navigation-client.test.ts weighs that)
    expect(runtime.replace(NAVIGATION, "")).not.toMatch(/\bimport\(/);
    expect(existsSync(join(src, "boundary-nest.js"))).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), "borgo-boundaries-dev-"));
    try {
      writeFileSync(join(dir, "Counter.tsx"), `"use client";\nimport { useState } from "react";\nexport function Counter() { const [n] = useState(0); return n; }\n`);
      writeFileSync(join(dir, "b-index.tsx"), boundaryEntrySource({ modules: [{ file: join(dir, "Counter.tsx"), names: ["Counter"] }], borgo: false }, runtime, () => "./Counter.tsx"));
      for (const development of [true, false]) {
        const built = await Bun.build({ entrypoints: [join(dir, "b-index.tsx")], splitting: true, development, minify: !development, target: "browser", external: ["react", "react-dom", "react-dom/client"], throw: false });
        expect(built.logs.map(String)).toEqual([]);
        expect(built.outputs.length).toBe(1);
        const text = await built.outputs[0]!.text();
        expect(text).not.toMatch(/\bimport\(/);
        // nothing of the bundler's own loader for imports it follows
        expect(text).not.toContain("modulepreload");
        expect(text).toMatch(/from\s*"react-dom\/client"/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("under borgo dev an entry's bundle is written with its source map, as the pages' bundle is: external, kept out of what is served, naming the client component's own file - and in production, unasked, there is none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-boundaries-maps-"));
    try {
      writeFileSync(join(dir, "Counter.tsx"), `"use client";\nimport { useState } from "react";\nexport function Counter() { const [n] = useState(0); return n; }\n`);
      const runtime = (await Bun.file(join(src, "boundary-runtime.js")).text()).replaceAll("\r\n", "\n");
      writeFileSync(join(dir, "b-index.tsx"), boundaryEntrySource({ modules: [{ file: join(dir, "Counter.tsx"), names: ["Counter"] }], borgo: false }, runtime, () => "./Counter.tsx"));
      expect(boundarySourceMaps(true, false)).toEqual({ sourcemap: "external" });
      expect(boundarySourceMaps(false, true)).toEqual({ sourcemap: "external" });
      expect(boundarySourceMaps(false, false)).toEqual({});
      for (const development of [true, false]) {
        const outdir = join(dir, development ? "dev" : "production");
        const kept = join(outdir, "kept");
        mkdirSync(outdir, { recursive: true });
        const built = await Bun.build({ entrypoints: [join(dir, "b-index.tsx")], outdir, splitting: true, development, minify: !development, target: "browser", external: ["react", "react-dom", "react-dom/client"], ...boundarySourceMaps(development, false), throw: false });
        expect(built.logs.map(String)).toEqual([]);
        const served = keepBoundaryMaps(built.outputs, kept);
        expect(served.map((o) => o.path.replaceAll("\\", "/").split("/").pop())).toEqual(["b-index.js"]);
        // what is served names no map, and none is left beside it
        expect(readFileSync(served[0]!.path, "utf8")).not.toContain("sourceMappingURL");
        expect(readdirSync(outdir).filter((name) => name.endsWith(".map"))).toEqual([]);
        if (!development) {
          expect(existsSync(kept)).toBe(false);
          continue;
        }
        expect(readdirSync(kept)).toEqual(["b-index.js.map"]);
        const map = JSON.parse(readFileSync(join(kept, "b-index.js.map"), "utf8")) as { sources: string[] };
        expect(map.sources.some((source) => source.replaceAll("\\", "/").endsWith("Counter.tsx"))).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("a Suspense or a StrictMode of the server's takes a number among the boundaries, and its record is blank", () => {
    const A = () => null;
    const records: (string | [unknown, unknown, unknown] | 0)[] = [];
    const layers = boundaryLayers(referenceTable([A]), records as never);
    const slot = (): [number, unknown] => [0, null];
    expect(layers.bound(A, {}, slot)!.n).toBe(1);
    expect(layers.place()).toBe(2);
    expect(layers.bound(A, {}, slot)!.n).toBe(3);
    expect(records.length).toBe(4);
    expect([Array.isArray(records[1]), records[2], Array.isArray(records[3])]).toEqual([true, 0, true]);
    // a server component among server children is no boundary
    expect(layers.bound(() => null, {}, slot)).toBeNull();
  });
});

describe("an app with islands beside its boundaries", () => {
  test("has one React in /assets/ - its boundary entries are built with the pages' bundle - in a production build, and nowhere the pages' bundle is not theirs to join", () => {
    const app = { dev: false, entries: 2, islands: true, hydratedPages: false, shared: false, islandPlugins: false };
    expect(boundariesJoinPages(app)).toBe(true);
    expect(boundariesJoinPages({ ...app, islands: false, hydratedPages: true })).toBe(true);
    // server pages alone: no second React to save
    expect(boundariesJoinPages({ ...app, islands: false })).toBe(false);
    // no boundary: the pages' bundle is given nothing, and is what it was
    expect(boundariesJoinPages({ ...app, entries: 0 })).toBe(false);
    // borgo dev, and client.config.ts's shared files or plugins for the islands: a bundle apart
    expect(boundariesJoinPages({ ...app, dev: true })).toBe(false);
    expect(boundariesJoinPages({ ...app, shared: true })).toBe(false);
    expect(boundariesJoinPages({ ...app, islandPlugins: true })).toBe(false);
  });

  test("its islands' entry leaves the page's runtime a way to ask for the islands shown later, by the name the runtime asks", async () => {
    // the answer of its one call of mountIslands: what that returns looks again, and hydrates no island twice
    expect(new Bun.Transpiler({ loader: "ts" }).transformSync(`${ISLANDS_DOOR}mountIslands(of);`)).toMatch(/self\.__bi = mountIslands\(of\);/);
    const runtime = await Bun.file(join(dirname(import.meta.dir), "src/boundary-runtime.js")).text();
    expect(runtime).toContain("self.__bi?.()");
    // ...and nothing of it is in what every app with islands is sent
    for (const file of ["islands-runtime.ts", "islands-react.ts", "runtime.ts", "internal.ts"]) expect(await Bun.file(join(dirname(import.meta.dir), "src", file)).text()).not.toContain("__bi");
  });

  test("the entry of a page asks the islands' entry only in an app that has islands: in an app without any the call is not in the entry at all", async () => {
    const runtime = await Bun.file(join(dirname(import.meta.dir), "src/boundary-runtime.js")).text();
    // the call the build takes away is in the runtime as it is named, once: a runtime rewritten around it is refused
    expect(runtime.split(ISLANDS_ASK).length).toBe(2);
    const page = { modules: [{ file: "/app/components/Counter.tsx", names: ["Counter"] }], borgo: false };
    const specifier = (f: string) => f.replace("/app/", "../");
    const withIslands = boundaryEntrySource(page, runtime, specifier, { islands: true });
    const without = boundaryEntrySource(page, runtime, specifier, { islands: false });
    expect(withIslands).toContain("self.__bi?.()");
    // (a comment of the runtime names it, and comments are not sent: what is looked at is the code)
    const code = (source: string) => new Bun.Transpiler({ loader: "js", minifyWhitespace: true }).transformSync(source);
    expect(code(withIslands)).toContain("__bi");
    expect(code(without)).not.toContain("__bi");
    // nothing else of the entry is different
    expect(withIslands.replace(ISLANDS_ASK, "")).toBe(without);
    // and an entry made without being told is the one that asks
    expect(boundaryEntrySource(page, runtime, specifier)).toBe(withIslands);
    expect(() => boundaryEntrySource(page, "export function boot() {}", specifier, { islands: false })).toThrow(/__bi/);
  });
});

describe("a build without the switch", () => {
  // Measured: one more `export ... from` in index.ts, of a module no browser is sent, gave two top-level names of
  // every app's shared chunk each other's letter - the same sizes, every file another name and another hash.
  // So what the boundaries add for an app to import has an address of its own
  test("the root entry names no module of the boundaries, and <OnlyIfDrawn> is borgo-framework/only-if-drawn", async () => {
    const root = dirname(import.meta.dir);
    const index = await Bun.file(join(root, "src/index.ts")).text();
    expect(/from "\.\/(only-if-drawn|boundar[^"]*)"/.test(index)).toBe(false);
    const exports = (await Bun.file(join(root, "package.json")).json()).exports as Record<string, string>;
    expect(exports["./only-if-drawn"]).toBe("./src/only-if-drawn.ts");
    expect(Object.keys(await import("../src/only-if-drawn"))).toEqual(["OnlyIfDrawn"]);
    // ...and <Kept> is borgo-framework/kept, a module of its own the same way
    expect(/from "\.\/kept"/.test(index)).toBe(false);
    expect(exports["./kept"]).toBe("./src/kept.ts");
    expect(Object.keys(await import("../src/kept"))).toEqual(["Kept"]);
  });
});

describe("server children as elements", () => {
  const h = React.createElement;
  function Wrap(_: { children?: unknown }) { return null; }
  function Tab(_: { name: string; children?: unknown }) { return null; }
  const table = referenceTable([Wrap, Tab]);
  // what is recorded of <Wrap {...props}/>, and what Wrap is given on the server; slots are numbered from 0
  // (who.component: whether a component's own code is what reads an element now, as a renderer would say)
  const given = (props: unknown, depth?: number) => {
    const records: unknown[] = [];
    const slotted: unknown[] = [];
    const who = { component: false };
    const r = boundaryLayers(table, records as never, {}, { React, depth }).bound(Wrap, props, (node) => [slotted.push(node) - 1, { slotOf: node }], false, () => who.component)!;
    // (children that are a list are written as one list: `els` is that list child by child, each with its place,
    // which is how the tests below name them; `written` is the record's own)
    const written = (records[r.n] as unknown[])[3] as unknown[][];
    const els = (written ?? []).flatMap((e) => (e.length === 2 && e[1] === "children" && Array.isArray(e[0]) && e[0][0] === 0 ? (e[0][1] as unknown[]).map((w, i) => [w, "children", i]) : [e]));
    return { record: records[r.n] as unknown[], els, written, local: r.props as { children?: unknown }, slotted, who, own: r.own };
  };

  test("a host element crosses as an element: its tag, key and props; text is written in place, and what it holds below the first level is one slot", () => {
    const deep = [h("b", { key: 1 }, "bold"), " tail"];
    const g = given({ title: "t", children: [h("a", { href: "/x", className: "cta", key: "k" }, "See ", 3), "text", 7, null, false, h("p", null, deep), h("br")] });
    // (the children are one list, written beside the props: the props hold what is no child)
    expect(g.record.slice(0, 3)).toEqual([0, { title: "t" }, 0]);
    expect(g.written.length).toBe(1);
    expect(g.els).toEqual([
      [["a", "k", { href: "/x", className: "cta" }, [0, ["See ", 3]]], "children", 0],
      ["text", "children", 1],
      [7, "children", 2],
      [null, "children", 3],
      [false, "children", 4],
      // (beside the slot, what its nodes do not say: a key - and 1 for the text, which its node says)
      [["p", 0, 0, [2, 0], [[0, [["b", "1", 0, [9]], 1]]]], "children", 5],
      [["br"], "children", 6],
    ]);
    // (no slot that holds nothing: a list with a slot in it is told of by that slot - the children that crossed
    // whole beside it are not watched one by one any more, now that the list is one description)
    expect(g.slotted).toEqual([deep]);
    // the component is given real elements on the server: what it clones, counts and reads is what the browser will
    const local = g.local.children as { type: unknown; key: unknown; props: Record<string, unknown> }[];
    expect(React.Children.count(local)).toBe(7);
    expect([local[0]!.type, local[0]!.key, local[0]!.props.href, local[0]!.props.children]).toEqual(["a", "k", "/x", ["See ", 3]]);
    expect([local[5]!.type, (local[5]!.props.children as { slotOf: unknown }).slotOf]).toEqual(["p", deep]);
    // without the switch nothing is described: the record of today
    const records: unknown[] = [];
    boundaryLayers(table, records as never).bound(Wrap, { children: h("a") }, () => [0, null]);
    expect(records[1]).toEqual([0, 0, [[0, "children"]]]);
  });

  test("what a child holds is looked into when the component reads it, and only then: the renderer's read is handed the slot and nothing more is written; the component's is handed the elements, to any depth, and they are in the record for the browser", () => {
    const tree = () => h("ul", { className: "l" }, h("li", { key: "a" }, h("b", null, h("i", null, "x"), "y")), "t", null, h(Tab, { name: "deep" }, h("em", null, h("u", null, "z"))));
    const g = given({ children: tree() });
    const child = g.local.children as { props: { className: string; children: unknown } };
    expect(typeof g.own).toBe("function");
    // the renderer reads: the slot, and the record of before
    expect(child.props.children).toEqual({ slotOf: (tree() as unknown as { props: { children: unknown } }).props.children });
    expect(child.props.className).toBe("l");
    expect(Object.keys(child.props)).toEqual(["className", "children"]);
    expect(g.els).toEqual([[["ul", 0, { className: "l" }, [2, 0], [[0, [["li", "a", 0, [9]], 1, null, 1]]]], "children"]]);
    // the component reads: what React would hand it there
    g.who.component = true;
    const kids = child.props.children as [{ type: string; key: string; props: { children: unknown } }, string, null, { type: unknown; props: { name: string; children: { type: string; props: { children: unknown } } } }];
    expect(React.Children.count(kids)).toBe(4);
    expect([kids[0].type, kids[0].key, kids[1], kids[2], kids[3].type, kids[3].props.name]).toEqual(["li", "a", "t", null, Tab, "deep"]);
    expect(g.els).toEqual([[["ul", 0, { className: "l" }, [0, [["li", "a", 0, [2, 1]], "t", null, [3, 0, 1, { name: "deep" }, 0, [[["em", 0, 0, [2, 2]], "children"]]]]]], "children"]]);
    // the same list every time it is read, by whoever reads
    g.who.component = false;
    expect(child.props.children).toBe(kids);
    // ...and each of those in the same way, as far down as the component goes
    expect((kids[0].props.children as { slotOf?: unknown }).slotOf).toBeDefined();
    g.who.component = true;
    const b = kids[0].props.children as { type: string; props: { children: unknown } };
    expect(b.type).toBe("b");
    expect((b.props.children as unknown[]).length).toBe(2);
    const u = kids[3].props.children.props.children as { type: string; props: { children: unknown } };
    expect([u.type, u.props.children]).toEqual(["u", "z"]);
    expect(g.els).toEqual([[["ul", 0, { className: "l" }, [0, [["li", "a", 0, ["b", 0, 0, [0, [["i", 0, 0, "x"], "y"]]]], "t", null, [3, 0, 1, { name: "deep" }, 0, [[["em", 0, 0, ["u", 0, 0, "z"]], "children"]]]]]], "children"]]);
    // a renderer that does not say who reads: every read is the component's
    const records: unknown[] = [];
    const r = boundaryLayers(table, records as never, {}, { React }).bound(Wrap, { children: h("p", null, h("b", null, "x")) }, (node) => [0, { slotOf: node }])!;
    expect(((r.props.children as { props: { children: { type: string } } }).props.children).type).toBe("b");
    expect((records[1] as unknown[])[3]).toEqual([[["p", 0, 0, ["b", 0, 0, "x"]], "children"]]);
  });

  test("a list holds undefined where React's holds it, and what can be gone through crosses as what it is: a Set a Set, a generator's result something gone through once - each member written as any child is, data and never markup", () => {
    function* gen() {
      yield h("b", { key: "g" }, "</script><script>x()</script>");
      yield undefined;
    }
    const g = given({ children: [undefined, "a", [undefined, null], new Set([h("i", { key: "s" }, "s"), "-->"]), gen()], rows: [1, undefined, { deep: [undefined] }] });
    expect(g.record[1]).toEqual({ rows: [1, 0, { deep: [0] }] });
    expect(g.els).toEqual([
      [[5], "children", 0],
      ["a", "children", 1],
      [[0, [[5], null]], "children", 2],
      [[6, [["i", "s", 0, "s"], "-->"]], "children", 3],
      [[7, [["b", "g", 0, "</script><script>x()</script>"], [5]]], "children", 4],
      [[5], "rows", 1],
      [[5], "rows", 2, "deep", 0],
    ]);
    const local = g.local as unknown as { children: unknown[]; rows: unknown[] };
    expect(local.children.length).toBe(5);
    expect(0 in local.children && local.children[0] === undefined).toBe(true);
    expect(local.children[3]).toBeInstanceOf(Set);
    expect(React.Children.count(local.children)).toBe(React.Children.count([undefined, "a", [undefined, null], new Set([h("i", { key: "s" }, "s"), "-->"]), gen()]));
    expect(local.rows).toEqual([1, undefined, { deep: [undefined] }]);
    // a Set that is no child is data, and data is JSON: refused by name as before
    expect(() => given({ tags: new Set(["a"]) })).toThrow("an instance of Set");
    // a Map is a Map on both sides, each of its list a key and its value; a thing of the app's own that is gone
    // through is one still, and no list
    const own = { *[Symbol.iterator]() { yield "</script>"; yield h("b", { key: "o" }); } };
    const kinds = given({ children: [new Map<unknown, unknown>([["__proto__", h("u", { key: "m" }, "v")], [2, "-->"]]), own] });
    expect(kinds.els).toEqual([
      [[10, [[0, ["__proto__", ["u", "m", 0, "v"]]], [0, [2, "-->"]]]], "children", 0],
      [[11, ["</script>", ["b", "o"]]], "children", 1],
    ]);
    const handed = (kinds.local.children as unknown[]) as [Map<unknown, unknown>, Iterable<unknown>];
    expect(handed[0]).toBeInstanceOf(Map);
    expect([...handed[0].keys()]).toEqual(["__proto__", 2]);
    expect(Array.isArray(handed[1])).toBe(false);
    expect([...handed[1]].length).toBe(2);
    expect([...handed[1]].length).toBe(2);
    expect(() => given({ tags: new Map([["a", 1]]) })).toThrow("an instance of Map");
    // ...and where no element crosses as one, undefined in a list has no word
    expect(() => boundaryLayers(table, [] as never, {}).bound(Wrap, { rows: [undefined] }, () => [0, null])).toThrow("undefined in a list");
  });

  test("how deep is a number: at 2 the children of a child are elements too", () => {
    const g = given({ children: h("ul", null, h("li", null, "1"), h("li", null, h("b", null, h("i", null, "x")))) }, 2);
    expect(g.els).toEqual([[["ul", 0, 0, [0, [["li", 0, 0, "1"], ["li", 0, 0, [2, 0]]]]], "children"]]);
    expect(given({ children: h("ul", null, h("li", null, h("b", null, h("i", null, "x")))) }, 3).els).toEqual([[["ul", 0, 0, ["li", 0, 0, ["b", 0, 0, [2, 0]]]], "children"]]);
    expect(given({ children: h("ul", null, h("li", null, h("b", null, h("i", null, "x")))) }, Infinity).els).toEqual([[["ul", 0, 0, ["li", 0, 0, ["b", 0, 0, ["i", 0, 0, "x"]]]], "children"]]);
  });

  test("a Fragment, a list, a Suspense and a client component of the page each cross as what they are", () => {
    const g = given({ children: [h(React.Fragment, { key: "f" }, h("i"), "t"), h(React.Suspense, { fallback: h("u", null, "wait") }, h("p", null, "in")), h(Tab, { name: "one", key: "k1" }, h("em", null, "x"), h(Tab, { name: "inner" }))] });
    expect(g.els.map((e) => e[0])).toEqual([
      [1, "f", [0, [["i"], "t"]]],
      [4, 0, ["u", 0, 0, "wait"], ["p", 0, 0, "in"]],
      [3, "k1", 1, { name: "one" }, 0, [[[0, [["em", 0, 0, "x"], [3, 0, 1, { name: "inner" }]]], "children"]]],
    ]);
    const local = g.local.children as { type: unknown; key: unknown; props: { name?: string; children?: unknown } }[];
    expect([local[2]!.type, local[2]!.key, local[2]!.props.name]).toEqual([Tab, "k1", "one"]);
  });

  test("a server component among them is called, and what it draws stands in its place - under its key", () => {
    const Row = ({ n }: { n: number }) => h("li", { className: "row" }, "row " + n);
    const List = () => [1, 2].map((n) => h(Row, { key: n, n }));
    const Static = Object.assign((props: { f: () => unknown }) => props.f(), {});
    const g = given({ children: [h(Row, { n: 0 }), h(List), h(Static as never, { html: "<q>s</q>", f: () => h("q", null, "s") })] });
    expect(g.els.map((e) => e[0])).toEqual([
      ["li", 0, { className: "row" }, "row 0"],
      // (a key that follows the one before it in its list is the mark 1)
      [0, [["li", "1", { className: "row" }, "row 1"], ["li", 1, { className: "row" }, "row 2"]]],
      ["q", 0, 0, "s"],
    ]);
  });

  test("a server component that waits is waited for: its promise is thrown to the renderer, and described again when it has settled the boundary has the number of where it stood, what the component drew is an element, and neither it nor the one before it was called again", async () => {
    const calls = { before: 0, waits: 0 };
    const Before = () => (calls.before++, h("b", null, "before"));
    const Waits = async () => (calls.waits++, h("a", { href: "/x" }, "drew"));
    const records: unknown[] = [];
    const layers = boundaryLayers(table, records as never, {}, { React });
    const props = { children: [h(Before, { key: "b" }), h(Waits, { key: "w" }), h("div", { key: "d" }, h("p", null, h(Waits)))] };
    const slot = (node: unknown): [number, unknown] => [0, { slotOf: node }];
    let thrown: unknown;
    try {
      layers.bound(Wrap, props, slot);
    } catch (x) {
      thrown = x;
    }
    expect(typeof (thrown as { then?: unknown })?.then).toBe("function");
    // (its place is kept: what the renderer goes on with meanwhile is numbered after it)
    const other = layers.bound(Tab, { name: "t" }, slot)!.n;
    await thrown;
    // (the third waits too, and is another element: one more round)
    let r: { n: number } | undefined;
    for (let round = 0; round < 3 && !r; round++) {
      try {
        r = layers.bound(Wrap, props, slot)!;
      } catch (x) {
        await x;
      }
    }
    expect([r!.n, other]).toEqual([1, 2]);
    expect(calls).toEqual({ before: 1, waits: 2 });
    expect(JSON.stringify((records[1] as unknown[])[3])).toBe('[[[0,[["b","b",0,"before"],["a","w",{"href":"/x"},"drew"],["div","d",0,[2,0],[["p",0,0,["a",0,{"href":"/x"},[9]]]]]]],"children"]]');
  });

  test("what cannot be called outside the renderer is one slot, as it was: one that uses a hook, one that throws, a class, a provider, <OnlyIfDrawn>; an async component that stands under a Suspense of the server's is not waited for", () => {
    const Ctx = React.createContext(0);
    const Async = async () => h("p");
    const Hooked = () => h("p", null, React.useId());
    const Reads = () => h("p", null, React.useContext(Ctx));
    const Throws = () => { throw new Error("no"); };
    const Thenable = () => ({ then() {} });
    class Old extends React.Component { render() { return h("p"); } }
    const children = [h(Old), h(Hooked), h(Reads), h(Throws), h(Old), h(Old), h(Ctx.Provider, { value: 1 }, h("p")), h("button", { onClick() {} }, "x"), h("div", { icon: h("i") } as never)];
    const g = given({ children });
    expect(g.els.map((e) => e[0])).toEqual(children.map((_, k) => [2, k]));
    // each is the renderer's as it was written - but for the two that were called before they were known: what the
    // call left stands in their place under their name (the error to throw, the promise to wait for), and the
    // renderer does not call them again
    expect(g.slotted.map((s, i) => s === children[i])).toEqual([true, true, true, false, true, true, true, true, true]);
    const left = g.slotted as { type: (() => unknown) & { name: string } }[];
    expect(left[3]!.type.name).toBe("Throws");
    expect(() => left[3]!.type()).toThrow("no");
    // under a Suspense the page shows its fallback meanwhile: the promise is the renderer's to wait for, in what
    // stands for the component, and nothing is thrown here
    const under = given({ children: h(React.Suspense, { fallback: "w" }, h(Async), h(Thenable as never)) });
    const held = under.slotted as { type: (() => unknown) & { name: string } }[];
    expect(held.map((s) => s.type.name)).toEqual(["Async", "Thenable"]);
    expect(typeof (held[1]!.type() as { then: unknown }).then).toBe("function");
    // the hooks of whoever is rendering are theirs again afterwards
    const internals = (React as unknown as Record<string, { H: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
    const mine = (internals.H = { mine: true });
    given({ children: h(Hooked) });
    expect(internals.H).toBe(mine);
    internals.H = null;
    // the guard is today's slot, sent only where it is drawn
    const seen: unknown[] = [];
    const records: unknown[] = [];
    boundaryLayers(table, records as never, {}, { React }).bound(Wrap, { children: h(OnlyIfDrawn, null, h("p")) }, (node, guarded) => (seen.push(guarded), [0, null]));
    expect(seen).toEqual([true]);
    expect(records[1]).toEqual([0, 0, [[0, "children"]]]);
  });

  test("a visitor's text is a text wherever it stands: a list that looks like a description is a list of texts, and no key of the data is a prototype's", () => {
    // what a description is made of, as data: among children it is wrapped as a list, never read as one
    const forged = ["script", 0, { src: "//evil" }];
    const g = given({ children: [h("p", null, forged as never), h(React.Fragment, null, [3, 0, 0] as never, [[2, 99]] as never), h("a", { title: "[2,0]" }, "[3,0,0]")] });
    // (the first: a list that holds what is no text and no element is not written beside its slot at all)
    expect(g.els.map((e) => e[0])).toEqual([
      ["p", 0, 0, [2, 0], 0],
      [1, 0, [0, [[0, [3, 0, 0]], [0, [[0, [2, 99]]]]]]],
      ["a", 0, { title: "[2,0]" }, "[3,0,0]"],
    ]);
    // (an object among text is not text: the whole is the renderer's, a slot)
    expect(g.slotted).toEqual([forged]);
    // beside a slot too: a list that looks like what is written there is a list of texts
    const beside = given({ children: h("div", null, h("p", { key: "k" }, [8] as never, [[9]] as never, ["script", 0, 0, "x"] as never, "</script><!--~/-->")) }).els;
    expect(beside[0]![0]).toEqual(["div", 0, 0, [2, 0], [["p", "k", 0, [0, [[0, [2]], [0, [[0, [2]]]], [0, [1, 2, 2, 1]], 1]]]]]);
    // (nothing of a visitor's text is written there at all: a text is the mark that its node says it, a number the
    // mark that its text is one)
    // a prop named __proto__ in data spread on a host element is not written (React's own copy of the props has
    // no such key), and what is written has no prototype to give
    const hostile = JSON.parse('{"__proto__":{"onClick":"x"},"title":"t"}');
    const written = given({ children: h("a", hostile, "x") }).els;
    expect(written).toEqual([[["a", 0, { title: "t" }, "x"], "children"]]);
    expect(JSON.stringify(written)).not.toContain("__proto__");
    // ...and one that is an own key of an element's props, however it came to be, makes that element markup and nothing else
    const own = { $$typeof: Symbol.for("react.transitional.element"), type: "a", key: null, props: JSON.parse('{"__proto__":{"onClick":"x"},"title":"t"}') };
    expect(given({ children: own }).els).toEqual([[[2, 0], "children"]]);
    // `constructor` is a key as any other, an own one, on an object without a prototype until it is written
    const c = given({ children: h("a", { constructor: "c", toString: "t" } as never) }).els[0]![0] as [string, number, object];
    expect(Object.getPrototypeOf(c[2])).toBe(null);
    expect(Object.keys(c[2])).toEqual(["constructor", "toString"]);
  });

  test("what is written of an element is escaped with the rest of the script: no markup, no script, no marker of this render can come out of a tag's text, an attribute or a key", () => {
    const records: unknown[] = [];
    const layers = boundaryLayers(table, records as never, {}, { React });
    const marker = `<!--~b1.${layers.token}--><!--~/b1.${layers.token}--><!--~/e1.${layers.token}-->`;
    const bad = `</script><script>alert(1)</script>${marker}\u2028`;
    layers.bound(Wrap, { children: [h("a", { key: bad, title: bad, [bad]: bad } as never, bad), h("p", null, bad, h("b"))] }, () => [0, null]);
    const script = scriptJson(records);
    expect(script).not.toContain("<");
    expect(script).not.toContain("\u2028");
    const back = (0, eval)(`(${script})`);
    // (the text of the <a> is longer than what is written twice: it is the element's slot, in the markup alone)
    expect(back[1][3][0][0][1][0]).toEqual(["a", bad, { title: bad, [bad]: bad }, [2, 0]]);
  });

  test("the entry holds what makes elements of them only when it is asked to: without, it is the entry of before", async () => {
    const runtime = (await Bun.file(join(dirname(import.meta.dir), "src/boundary-runtime.js")).text()).replaceAll("\r\n", "\n");
    const page = { modules: [{ file: "/app/components/Counter.tsx", names: ["Counter"] }], borgo: false };
    const specifier = (f: string) => f.replace("/app/", "../");
    const code = (source: string) => new Bun.Transpiler({ loader: "js", minifyWhitespace: true }).transformSync(source);
    const without = boundaryEntrySource(page, runtime, specifier);
    const withThem = boundaryEntrySource(page, runtime, specifier, { elements: true });
    expect(without).not.toContain("<elements>");
    expect(code(without)).not.toContain("function build(");
    expect(code(without)).not.toContain("record[3]");
    expect(code(withThem)).toContain("function build(");
    expect(code(withThem)).toContain("record[3]");
    // the marks are two pairs, and nothing but whole lines goes with them
    expect(runtime.match(/^\s*\/\/ <elements>$/gm)!.length).toBe(2);
    expect(withThem.split("\n").filter((line) => !without.split("\n").includes(line)).length).toBeGreaterThan(20);
    expect(without.split("\n").filter((line) => !withThem.split("\n").includes(line))).toEqual([]);
    expect(() => boundaryEntrySource(page, "export function boot() {}\n" + ISLANDS_ASK, specifier, { elements: true })).toThrow(/elements/);
  });
});

test("the entry a build writes renders the page in the boundary of a hydrated page, reached by its file, and tells the app's onClientError where the page may have set one and the overlay only under borgo dev", () => {
  const page = { modules: [], borgo: false };
  const bare = boundaryEntrySource(page, "export function boot() {}", (f) => f);
  expect(bare).toContain("boot([]);");
  expect(bare).not.toContain("makeRouteBoundary");
  const built = boundaryEntrySource(page, "export function boot() {}", (f) => f, { stopped: "/x/router.ts" });
  expect(built).toContain('import { makeRouteBoundary } from "/x/router.ts";');
  expect(built).toContain("boot([], undefined, makeRouteBoundary);");
  expect(built).not.toContain("reportBoundaryError");
  expect(built).not.toContain("attachDevOverlay");
  const dev = boundaryEntrySource(page, "export function boot() {}", (f) => f, { stopped: "/x/router.ts", devReport: "/x/dev-report.ts" });
  expect(dev).toContain('import { attachDevOverlay, reportBoundaryError } from "/x/dev-report.ts";');
  expect(dev).toContain("if (window.__BORGO_DEV__) attachDevOverlay();");
  expect(dev).toContain("boot([], undefined, makeRouteBoundary, (e, i) => void (window.__BORGO_DEV__ && reportBoundaryError(e, i)));");
  // where a client module of the page imports borgo-framework, and so may have called onClientError, the handler
  // it set is told, as on a hydrated page - and in dev the overlay after it
  const borgo = boundaryEntrySource({ modules: [], borgo: true }, "export function boot() {}", (f) => f, { stopped: "/x/router.ts" });
  expect(borgo).toContain('import { registerCsrf, reportClientError } from "borgo-framework/internal";');
  // what images.ts turned on is registered as a hydrated page has it, and what it did not is not in the entry
  expect(borgo).not.toContain("images-runtime");
  const pictures = (remote: boolean) => boundaryEntrySource({ modules: [], borgo: true }, "export function boot() {}", (f) => f, { images: { runtime: true, remote } });
  expect(pictures(false)).toContain("registerImageRuntime(imagesRuntime);");
  expect(pictures(false)).not.toContain("registerImageRemote");
  expect(pictures(true)).toMatch(/registerImageRuntime\(imagesRuntime\);\nregisterImageRemote\(imagesRuntime\);/);
  expect(borgo).toContain("boot([], wrapBoundary, makeRouteBoundary, (e, i) => void (reportClientError(e, i)));");
  expect(boundaryEntrySource({ modules: [], borgo: true }, "export function boot() {}", (f) => f, { stopped: "/x/router.ts", devReport: "/x/dev-report.ts" })).toContain("boot([], wrapBoundary, makeRouteBoundary, (e, i) => void (reportClientError(e, i), window.__BORGO_DEV__ && reportBoundaryError(e, i)));");
  expect(boundaryEntrySource({ modules: [], borgo: true }, "export function boot() {}", (f) => f)).not.toContain("reportClientError");
});

// BUILT OR KEPT (boundaries.ts): the browser makes elements of a server child only where what the server wrote of
// it is complete. The renderer is told of each slot (b), and draws a boundary inside a built one where it stands
test("a slot is built in the browser only where what is written of it is complete - its nodes say all, or the rest stands beside it; what a server component the renderer renders drew, and a child that holds a Suspense, is kept", async () => {
  const { describer } = await import("../src/boundaries");
  const h = React.createElement;
  const slots: { k: number; b?: boolean; r: boolean }[] = [];
  const SlotOut = () => null;
  const slot = (node: unknown): [number, unknown] => {
    const s = { k: slots.length, node, r: false };
    slots.push(s);
    return [s.k, h(SlotOut, { s } as never)];
  };
  const written = describer(new WeakMap(), React as never, 1);
  const Hooked = () => React.useId();
  const wires = [
    // its nodes say all of it: nothing is written beside the slot
    h("div", null, h("b", null, "x"), " text"),
    // a link's href is no attribute a node gives back: it stands beside the slot
    h("div", null, h("a", { href: "/x", style: { color: "red" } }, "x")),
    // a Suspense in it: nothing can be written of what it holds
    h("div", null, h(React.Suspense, { fallback: "w" }, h("a", { href: "/s" }, "s"))),
    // a server component the renderer renders - it calls a hook - in a child and as the child
    h("div", null, h(Hooked)),
    h(Hooked),
  ].map((node) => JSON.stringify(written(node, slot as never).w));
  expect(wires).toEqual(['["div",0,0,[2,0]]', '["div",0,0,[2,1],[["a",0,{"href":"/x","style":{"color":"red"}},[9]]]]', '["div",0,0,[2,2],0]', '["div",0,0,[2,3],0]', "[2,4]"]);
  expect(slots.map((s) => s.b === true)).toEqual([true, true, false, false, false]);
});
