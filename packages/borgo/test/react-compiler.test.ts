// React Compiler as an option (src/react-compiler.ts, docs/react-compiler.md):
// what a react-compiler.json may say, what is made of a file, and what a build
// does with it. The compiler is a dev dependency of e2e/fixtures/client-entries,
// a member of the workspace; what a browser does with the result is
// e2e/react-compiler.e2e.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { rebuildSides } from "../src/dev";
import { propose } from "../src/react-compiler-cli";
import {
  annotate,
  checkSelection,
  COMPILER_VERSION,
  compilerProblem,
  compilerReport,
  compilerWarnings,
  functionsOf,
  openReactCompiler,
  programOf,
  ReactCompiler,
  readSelection,
  selectionProblems,
  wrapInMemo,
} from "../src/react-compiler";

const repo = join(import.meta.dir, "../../..");
const installed = join(repo, "e2e/fixtures/client-entries/node_modules");
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// under examples/tasks, whose borgo-* folders no gate reads; `packages` false: with react and borgo, and no compiler
function app(files: Record<string, string>, packages = true): string {
  const dir = mkdtempSync(join(repo, "examples/tasks/borgo-react-compiler-"));
  dirs.push(dir);
  if (packages) symlinkSync(installed, join(dir, "node_modules"), "junction");
  put(dir, files);
  return dir;
}
const put = (dir: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};
const found = (source: string, path = "a.tsx") => functionsOf(programOf(source, path)!);

describe("react-compiler.json", () => {
  test("is not there: off", () => {
    expect(readSelection(app({}))).toBeNull();
  });

  test("says files from the root, each with names", () => {
    const dir = app({ "react-compiler.json": '\uFEFF{ "compile": { "lib/a.tsx": ["A", "A"] } }' });
    expect(readSelection(dir)).toEqual({ compile: { "lib/a.tsx": ["A"] }, memo: {} });
    expect(checkSelection({})).toEqual({ compile: {}, memo: {} });
  });

  test("anything else is refused, and said", () => {
    const refusals: Array<[unknown, RegExp]> = [
      [[], /is an object/],
      [{ compiles: {} }, /has "compiles", which is neither "compile" nor "memo"/],
      [{ compile: ["lib/a.tsx"] }, /compile is an object of files/],
      [{ memo: { "lib/a.tsx": "Row" } }, /memo\["lib\/a\.tsx"\] is a list of names/],
      [{ memo: { "lib/a.tsx": [""] } }, /is a list of names/],
      ...["./lib/a.tsx", "/lib/a.tsx", "C:/lib/a.tsx", "lib\\a.tsx", "lib/a", "lib/a.js", "lib/a.d.ts", "lib//a.tsx", "lib/../a.tsx"].map((file): [unknown, RegExp] => [{ compile: { [file]: ["A"] } }, /a file is its path from the app's root/]),
    ];
    for (const [value, why] of refusals) expect(() => checkSelection(value), JSON.stringify(value)).toThrow(why);
    expect(() => checkSelection([])).toThrow(/BORGO_E4170/);
    expect(() => readSelection(app({ "react-compiler.json": "{ compile: }" }))).toThrow(/is not JSON.*BORGO_E4170/s);
  });
});

describe("the functions of a file", () => {
  test("every way a component is written at the top of one", () => {
    const all = found(`
      function Plain() { return <b/>; }
      export function Exported<T>(p: T): JSX.Element { return <b/>; }
      export const Arrow = ({ a }: { a: string }) => <b>{a}</b>;
      export const Typed: FC<P> = (({ a }) => { return <b>{a}</b>; }) satisfies FC<P>;
      const Expression = function () { return <b/>; };
      const Memoed = memo(forwardRef<HTMLElement, P>((p, ref) => <b ref={ref}/>));
      const Member = React.memo(function Inner() { return <b/>; });
      function over(a: string): string; function over(a: any) { return a; }
      const Lazy = lazy(() => import("./x"));
      const value = 1;
      function Outer() { function Hidden() {} return Hidden; }
      export default (p) => <i/>;
    `);
    expect([...all.keys()].sort()).toEqual(["Arrow", "Exported", "Expression", "Member", "Memoed", "Outer", "Plain", "Typed", "default", "over"]);
    expect([...all.values()].filter((one) => one.memoed).map((one) => one.name)).toEqual(["Memoed", "Member"]);
    expect([...found("export default function Page() {}").keys()]).toEqual(["Page"]);
    expect([...found("export default function () {}").keys()]).toEqual(["default"]);
  });

  test("a file that does not parse is the bundler's to say", () => {
    expect(programOf("const a = <b>;", "a.tsx")).toBeNull();
  });
});

describe("what a selection names", () => {
  const source = `
    export async function Late() { return <b/>; }
    export function* Gen() { yield <b/>; }
    export function helper() { return 1; }
    export function useThing() { return 1; }
    const cells = { cell: Early };
    type P = ComponentProps<typeof Typed>;
    export { Specified };
    function Early() { return <b/>; }
    function Typed() { return <b/>; }
    function Specified() { return <b/>; }
    function Called() { return <b/>; }
    const x = () => Called();
    const Again = memo(() => <b/>);
    export const Fine = () => <b/>;
  `;
  const dir = app({ "lib/a.tsx": source });
  const why = (how: "compile" | "memo", file: string, ...names: string[]) => selectionProblems(dir, { compile: {}, memo: {}, [how]: { [file]: names } }).map((one) => one.why);

  test("is there, and is a component or a hook", () => {
    expect(why("compile", "lib/a.tsx", "Early", "useThing", "Again", "Fine")).toEqual([]);
    expect(why("compile", "lib/b.tsx", "A")).toEqual(["there is no such file"]);
    expect(why("compile", "lib/a.tsx", "Nobody")[0]).toMatch(/^the file has no function Nobody at its top: it has Late, Gen, useThing/);
    expect(why("compile", "lib/a.tsx", "helper")[0]).toMatch(/neither a component nor a hook/);
    expect(why("compile", "lib/a.tsx", "Late", "Gen")).toEqual(["Late is async, which a component of the browser cannot be", "Gen is a generator, which a component of the browser cannot be"]);
  });

  test("a name in another case is said, on a disk that takes either", () => {
    expect(why("compile", "lib/A.tsx", "Fine")[0]).toMatch(existsSync(join(dir, "lib/A.tsx")) ? /the file is lib\/a\.tsx/ : /no such file/);
  });

  test("memo is for a component that is only drawn", () => {
    expect(why("memo", "lib/a.tsx", "Fine", "Typed", "Specified")).toEqual([]);
    expect(why("memo", "lib/a.tsx", "useThing")[0]).toMatch(/is no component/);
    expect(why("memo", "lib/a.tsx", "Again")[0]).toMatch(/in memo already/);
    expect(why("memo", "lib/a.tsx", "Called")[0]).toMatch(/called as a function in its own file/);
    expect(why("memo", "lib/a.tsx", "Early")[0]).toMatch(/move it up/);
  });

  test("a build is stopped by it, and borgo dev says it and goes on", async () => {
    const wrong = app({ "lib/a.tsx": source, "react-compiler.json": '{ "compile": { "lib/a.tsx": ["Gone"] } }' });
    await expect(openReactCompiler({ dev: false, root: wrong })).rejects.toThrow(/compile lib\/a\.tsx: the file has no function Gone.*borgo compiler.*BORGO_E4171/s);
    const said: string[] = [];
    expect(await openReactCompiler({ dev: true, root: wrong, warn: (line) => said.push(line) })).not.toBeNull();
    expect(said.join()).toContain("BORGO_E4171");
  });
});

describe("the compiler is a package of the app's", () => {
  const selection = '{ "compile": { "a.tsx": ["A"] } }';
  const a = "export const A = () => <b/>;";

  test("missing, or of another minor: the line to run", async () => {
    // an app outside the workspace's folders would find none; this one is told of a folder that has another
    const other = app({ "a.tsx": a, "react-compiler.json": selection, "node_modules/oxc-transform-react/package.json": '{ "version": "0.170.1" }' }, false);
    expect(compilerProblem(other)).toBe(`React Compiler is oxc-transform-react 0.164, and this app has 0.170.1 - bun add -d oxc-transform-react@${COMPILER_VERSION} [BORGO_E4173]`);
    const none = app({ "a.tsx": a, "react-compiler.json": selection }, false);
    expect(compilerProblem(none)).toMatch(/which this app does not have - bun add -d oxc-transform-react@0\.164\.0 \[BORGO_E4173\]/);
    for (const dev of [false, true]) await expect(openReactCompiler({ dev, root: none })).rejects.toThrow(/BORGO_E4173/);
    expect(compilerProblem(app({}))).toBeNull();
  });

  test("memo alone does without it, and so does a file that asks for nothing", async () => {
    const none = app({ "a.tsx": a, "react-compiler.json": '{ "memo": { "a.tsx": ["A"] } }' }, false);
    const compiler = (await openReactCompiler({ dev: false, root: none }))!;
    expect(await compiler.run(join(none, "a.tsx"), a, "a.tsx")).toContain("$borgoMemo(() => <b/>)");
    expect(await compiler.run(join(none, "b.tsx"), "export const B = () => <b/>;", "b.tsx")).toBeNull();
    // a mark is asked of the compiler
    await expect(compiler.run(join(none, "c.tsx"), 'export function C() { "use memo"; return <b/>; }', "c.tsx")).rejects.toThrow(/BORGO_E4173/);
  });
});

describe("a file, compiled", () => {
  const root = app({});
  const make = async (source: string, compile: string[], memo: string[] = [], file = "lib/a.tsx") => {
    const compiler = new ReactCompiler({ compile: { [file]: compile }, memo: { [file]: memo } }, root);
    put(root, { [file]: source });
    const code = await new ReactCompiler({ compile: { [file]: compile }, memo: { [file]: memo } }, root).run(join(root, file), source, file);
    expect(await compiler.run(join(root, file), source, file)).toBe(code);
    return { code, compiler, fates: compiler.fates };
  };
  const caches = (code: string | null) => (code?.match(/= _c\d*\(\d+\)/g) ?? []).length;

  test("the functions that are named, whatever way they are written, and no other", async () => {
    const { code, fates } = await make(
      `// \u{1d4b3} before\nimport { forwardRef, useState } from "react";
export function Declared({ a }: { a: string }) { const [n, set] = useState(0); return <button title={a} onClick={() => set(n + 1)}>{n}</button>; }
export const Arrow = ({ a }: { a: string }) => <b title={a}>{a}</b>;
export const Wrapped = forwardRef<HTMLElement, { a: string }>(({ a }, ref) => (<b ref={ref}>{a}</b>));
export const Other = ({ a }: { a: string }) => <i title={a}>{a}</i>;
export default ({ a }: { a: string }) => <u title={a}>{a}</u>;
`,
      ["Declared", "Arrow", "Wrapped", "default"],
    );
    expect(caches(code)).toBe(4);
    expect(code).toContain("export const Other = ({ a }) => <i title={a}>{a}</i>;");
    expect(code).toContain("onClick");
    expect(code).toContain("useState(0)");
    expect(fates.map((one) => `${one.name}:${one.line} ${one.what}`)).toEqual(["Declared:3 compiled", "Arrow:4 compiled", "Wrapped:5 compiled", "default:7 compiled"]);
    expect(fates.every((one) => one.slots! > 0)).toBe(true);
    // the directive is not shipped
    expect(code).not.toContain("use memo");
  });

  test("a hook in a .ts file", async () => {
    const { code } = await make(`import { useState } from "react";\nexport function useN(): { n: number; add: () => void } { const [n, set] = useState(0); return { n, add: () => set(n + 1) }; }\n`, ["useN"], [], "lib/use-n.ts");
    expect(caches(code)).toBe(1);
  });

  test("what the author marks is honoured, both ways, and text that says so is text", async () => {
    const source = `export function On({ a }: any) { "use memo"; return <code title={a}>{a} "use memo";</code>; }\nexport function Off({ a }: any) { "use no memo"; return <b title={a}>{a}</b>; }\n`;
    const { code, compiler } = await make(source, ["Off"]);
    expect(caches(code)).toBe(1);
    expect(code).toContain('"use memo";</code>');
    expect(code!.match(/use memo/g)).toHaveLength(1);
    expect(compilerWarnings(compiler)).toEqual([`lib/a.tsx:2 Off is not compiled, and stays as it is written: it says "use no memo" [BORGO_E4172]`]);
    // a file that is only talked about is left alone, whole
    expect((await make(`export const text = '"use memo"';`, [])).code).toBeNull();
  });

  test("what the compiler does not take stays as it is written, and is said with its line and why", async () => {
    const source = `import { useRef } from "react";\nexport function Reads() {\n  const at = useRef(0);\n  return <b>{at.current}</b>;\n}\n`;
    const { code, compiler } = await make(source, ["Reads"]);
    expect(code).toBeNull();
    expect(compilerWarnings(compiler)).toEqual(["lib/a.tsx:4 Reads is not compiled, and stays as it is written: Cannot access refs during render [BORGO_E4172]"]);
    expect(compilerReport(compiler)).toEqual({ compiled: 0, memo: 0, left: 1 });
  });

  test("a file nobody bundled is said", async () => {
    const compiler = new ReactCompiler({ compile: { "lib/nobody.tsx": ["A"] }, memo: {} }, root);
    expect(compilerWarnings(compiler)).toEqual(["react-compiler.json names lib/nobody.tsx, which is in no page's, island's or client component's bundle: take it out of the file [BORGO_E4174]"]);
  });

  test("the lines of what is given to the compiler are the source's", () => {
    const source = "const A = () =>\n  // why\n  <b/>;\nfunction B() {\n  return 1;\n}\n";
    const given = annotate(source, [...found(source).values()]);
    expect(given).toBe('const A = () =>\n  // why\n  { "use memo"; return <b/> };\nfunction B() { "use memo";\n  return 1;\n}\n');
  });
});

describe("a component in memo", () => {
  const wrapped = (source: string, ...names: string[]) => wrapInMemo(source, "a.tsx", names);

  test("is written as it is by hand, on the lines that are there", () => {
    expect(wrapped('"use client";\nimport x from "x";\nexport function Row() { return <b/>; }\n', "Row")).toBe(
      '"use client";\nimport { memo as $borgoMemo } from "react"; import x from "x";\nexport const Row = /* @__PURE__ */ $borgoMemo(function Row() { return <b/>; });\n',
    );
    expect(wrapped("const Row = (p) => <b/>, Other = 1;", "Row")).toEndWith("const Row = /* @__PURE__ */ $borgoMemo((p) => <b/>), Other = 1;");
    expect(wrapped("export default function Row() { return <Row/>; }\nRow.x = 1;", "Row")).toEndWith("const Row = /* @__PURE__ */ $borgoMemo(function Row() { return <Row/>; });\nRow.x = 1;\nexport { Row as default };\n");
    expect(wrapped("export default () => <b/>;", "default")).toEndWith("export default /* @__PURE__ */ $borgoMemo(() => <b/>);;");
    // one it is not for is left
    expect(wrapped("const Row = memo(() => <b/>);", "Row")).toBe("const Row = memo(() => <b/>);");
  });

  test("runs, exports what the file exported, and is dropped where nobody uses it", async () => {
    const dir = app({
      "rows.tsx": "export default function Row({ a }: { a: number }) { return <b>{a}</b>; }\nexport const Cell = ({ a }: { a: number }) => <i>{a}</i>;\nexport const only = 'only-this';\n",
    });
    const compiler = new ReactCompiler({ compile: {}, memo: { "rows.tsx": ["Row", "Cell"] } }, dir);
    const code = (await compiler.run(join(dir, "rows.tsx"), readFileSync(join(dir, "rows.tsx"), "utf8"), "rows.tsx"))!;
    put(dir, { "done.tsx": code, "use.ts": 'import { only } from "./done"; console.log(only);' });
    const made = await import(join(dir, "done.tsx"));
    for (const one of [made.default, made.Cell]) expect(one.$$typeof).toBe(Symbol.for("react.memo"));
    expect(renderToString(React.createElement(made.default, { a: 1 }))).toBe("<b>1</b>");
    const out = await Bun.build({ entrypoints: [join(dir, "use.ts")], minify: true, external: ["react", "react/*"] });
    expect(await out.outputs[0]!.text()).not.toMatch(/jsx|createElement|=>|function/);
  });
});

describe("a build", () => {
  // buildAssets in a process of its own, as borgo build has it. No Go: the binary is none of this
  const build = (dir: string, mode: "dev" | "production" = "production", env: Record<string, string> = {}) => {
    const script = `
      const { buildAssets } = await import(${JSON.stringify(join(import.meta.dir, "../src/build.ts"))});
      try {
        const built = await buildAssets(${mode === "dev"});
        console.log("BUILT " + JSON.stringify({ report: built.reactCompiler ?? null, read: Object.keys(require.cache).some((k) => /react-compiler\\.ts|oxc-transform-react/.test(k)) }));
      } catch (error) { console.log("FAILED " + String(error?.message ?? error) + " " + (error?.logs ?? []).map(String).join(" ")); }
      process.exit(0);`;
    const all: Record<string, string | undefined> = { ...process.env, NODE_ENV: mode === "dev" ? "development" : "production", NO_COLOR: "1", ...env };
    if (!env.BORGO_ENGINE) delete all.BORGO_ENGINE;
    const done = Bun.spawnSync([process.execPath, "-e", script], { cwd: dir, env: all, stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 120_000 });
    const out = done.stdout.toString() + done.stderr.toString();
    const built = /^BUILT (.*)$/m.exec(out)?.[1];
    return { out, ...(built ? (JSON.parse(built) as { report: unknown; read: boolean }) : { report: undefined, read: undefined }) };
  };
  const files = (dir: string) => Object.fromEntries(readdirSync(join(dir, "public/assets")).sort().map((name) => [name, Bun.hash(readFileSync(join(dir, "public/assets", name))).toString()]));
  const scripts = (dir: string) => readdirSync(join(dir, "public/assets")).filter((name) => name.endsWith(".js")).map((name) => readFileSync(join(dir, "public/assets", name), "utf8")).join("\n");
  const fixture = (name: string, more: Record<string, string> = {}) => {
    const dir = app({});
    cpSync(join(repo, "e2e/fixtures", name), dir, { recursive: true });
    mkdirSync(join(dir, "public/assets"), { recursive: true });
    put(dir, more);
    return dir;
  };
  // react/compiler-runtime itself, in a bundle only where something was compiled
  const RUNTIME = /\.useMemoCache\(/;
  const cached = (dir: string) => RUNTIME.test(scripts(dir));

  test("without the file: the module is not read, and the output is what an empty selection leaves", () => {
    const dir = fixture("react-compiler");
    rmSync(join(dir, "react-compiler.json"));
    // the one mark of the fixture's: asked for nowhere, it does nothing
    const off = build(dir);
    expect(off.read, off.out).toBe(false);
    expect(off.report).toBeNull();
    const before = files(dir);
    expect(cached(dir)).toBe(false);
    writeFileSync(join(dir, "pages/index.tsx"), readFileSync(join(dir, "pages/index.tsx"), "utf8").replace('  "use memo";\n', "").replace('  "use memo";\r\n', ""));
    build(dir);
    const unmarked = files(dir);
    put(dir, { "react-compiler.json": "{}" });
    const empty = build(dir);
    expect(empty.report).toEqual({ compiled: 0, memo: 0, left: 0 });
    expect(files(dir)).toEqual(unmarked);
    expect(Object.keys(before).length).toBe(Object.keys(unmarked).length);
  }, 200_000);

  test("pages, islands and client components: what is named is compiled, and what the server keeps stays there", () => {
    const dir = fixture("react-compiler");
    const built = build(dir, "production", { BORGO_ENGINE: "2" });
    // Table, useSort, Picker, Board, and Home, which marks itself; Row, Item, Card
    expect(built.report, built.out).toEqual({ compiled: 5, memo: 3, left: 1 });
    expect(built.out).toMatch(/components\/Cleanup\.tsx:8 Cleanup is not compiled, and stays as it is written: `try`\/`finally` without `catch`.*\[BORGO_E4172\]/);
    expect(built.out).not.toContain("BORGO_E4174");
    const js = scripts(dir);
    expect(cached(dir)).toBe(true);
    expect(js).not.toContain("vault-word-of-the-server");
    expect(js).not.toContain("use memo");
  }, 120_000);

  test("without BORGO_ENGINE=2 a client component of a page that ships nothing is sent to nobody, and that is said", () => {
    const built = build(fixture("react-compiler"));
    expect(built.report, built.out).toEqual({ compiled: 4, memo: 2, left: 0 });
    expect(built.out).toMatch(/names components\/Board\.tsx, which is in no page's.*\[BORGO_E4174\]/);
  }, 120_000);

  test("the client components of an app without a hydrated page, which are a bundle of their own", () => {
    const dir = fixture("react-compiler", { "react-compiler.json": '{ "compile": { "components/Board.tsx": ["Board"] }, "memo": { "components/Board.tsx": ["Card"] } }' });
    rmSync(join(dir, "pages/index.tsx"));
    rmSync(join(dir, "islands"), { recursive: true });
    put(dir, { "pages/still.tsx": 'import { Board } from "../components/Board";\nexport const hydrate = false;\nexport default function Still() { return <Board title="t" cards={["a"]} />; }\n' });
    const built = build(dir, "production", { BORGO_ENGINE: "2" });
    expect(built.report, built.out).toEqual({ compiled: 1, memo: 1, left: 0 });
    expect(cached(dir)).toBe(true);
  }, 120_000);

  test("borgo dev: compiled too, and still known to fast refresh", () => {
    const dir = fixture("react-compiler");
    const built = build(dir, "dev");
    expect(built.report, built.out).toEqual({ compiled: 4, memo: 2, left: 0 });
    const js = scripts(dir);
    expect(cached(dir)).toBe(true);
    for (const id of ["lib/table.tsx:Row", "islands/Picker.tsx:Item"]) expect(js).toContain(id);
    expect(js).toMatch(/RefreshReg\$\w*\(Table, /);
    expect(js).toMatch(/_s\d*\(Table, /);
  }, 120_000);

  test("an app of several sites", () => {
    const dir = fixture("sites", { "react-compiler.json": '{ "compile": { "pages/index.tsx": ["Home"] } }' });
    const source = readFileSync(join(dir, "pages/index.tsx"), "utf8");
    const name = /export default function (\w+)/.exec(source)![1]!;
    put(dir, { "react-compiler.json": JSON.stringify({ compile: { "pages/index.tsx": [name] } }) });
    const built = build(dir);
    expect(built.report, built.out).toEqual({ compiled: 1, memo: 0, left: 0 });
  }, 120_000);

  test("a component of a package, named by its path; another of it is not touched", () => {
    const dir = app(
      {
        "pages/index.tsx": 'import { useState } from "react";\nimport { Named, Unnamed } from "ui";\nexport default function Page() { const [n, set] = useState(0); return <main onClick={() => set(n + 1)}><Named a="x" /><Unnamed a="y" /></main>; }\n',
        "index.html": readFileSync(join(repo, "e2e/fixtures/react-compiler/index.html"), "utf8"),
        "package.json": '{ "type": "module" }',
        "node_modules/ui/package.json": '{ "name": "ui", "version": "1.0.0", "type": "module", "exports": "./index.ts" }',
        "node_modules/ui/index.ts": 'export { Named } from "./named";\nexport { Unnamed } from "./unnamed";\n',
        "node_modules/ui/named.tsx": "export const Named = ({ a }: { a: string }) => <b title={a}>{a}</b>;\n",
        "node_modules/ui/unnamed.tsx": 'export const Unnamed = ({ a }: { a: string }) => { "use memo"; return <b title={a}>{a}</b>; };\n',
        "public/assets/.keep": "",
        "react-compiler.json": '{ "compile": { "node_modules/ui/named.tsx": ["Named"] } }',
      },
      false,
    );
    symlinkSync(join(installed, "oxc-transform-react"), join(dir, "node_modules/oxc-transform-react"), "junction");
    for (const mode of ["production", "dev"] as const) {
      const built = build(dir, mode);
      expect(built.report, built.out).toEqual({ compiled: 1, memo: 0, left: 0 });
      expect(cached(dir)).toBe(true);
    }
  }, 200_000);

  test("a page of a package of packages.ts, named by its path", () => {
    const dir = fixture("packages-extra", { "react-compiler.json": '{ "compile": { "notes/pages/index.tsx": ["Notes"] } }' });
    // what an app keeps in its repository, and this fixture has made where it is copied
    const accepted = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), "packages", "accept"], { cwd: dir, stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 60_000 });
    expect(accepted.exitCode, accepted.stdout.toString() + accepted.stderr.toString()).toBe(0);
    const built = build(dir);
    expect(built.report, built.out).toEqual({ compiled: 1, memo: 0, left: 0 });
    expect(cached(dir)).toBe(true);
  }, 120_000);

  test("a component of the workspace beside the app, named by its path", () => {
    const dir = fixture("react-compiler", {
      "pages/index.tsx": 'import { Named } from "../../borgo-react-compiler-beside/named";\nexport default function Page() { return <Named a="x" />; }\n',
      "react-compiler.json": '{ "compile": { "../borgo-react-compiler-beside/named.tsx": ["Named"] } }',
    });
    const beside = join(dir, "../borgo-react-compiler-beside");
    dirs.push(beside);
    put(beside, { "named.tsx": "export const Named = ({ a }: { a: string }) => <b title={a}>{a}</b>;\n" });
    for (const mode of ["production", "dev"] as const) {
      const built = build(dir, mode);
      expect(built.report, built.out).toEqual({ compiled: 1, memo: 0, left: 0 });
      expect(cached(dir)).toBe(true);
    }
  }, 200_000);

  test("what stops a build says its code: a name that is gone, a compiler that is not there", () => {
    expect(build(fixture("react-compiler", { "react-compiler.json": '{ "compile": { "lib/table.tsx": ["Tabel"] } }' })).out).toMatch(/FAILED .*no function Tabel at its top: it has Head, Row, Table.*BORGO_E4171/s);
    const dir = fixture("react-compiler");
    rmSync(join(dir, "node_modules"), { recursive: true, force: true });
    expect(build(dir).out).toMatch(/FAILED .*bun add -d oxc-transform-react@0\.164\.0 \[BORGO_E4173\]/);
  }, 200_000);
});

test("a save of react-compiler.json is one borgo dev builds again for, and no other json of the root's is", () => {
  expect(rebuildSides("react-compiler.json")).toEqual(["app"]);
  expect(rebuildSides("lib/react-compiler.json")).toEqual([]);
});

describe("borgo compiler", () => {
  const files = {
    "pages/index.tsx": `import Panel from "../ui"; import { Nested } from "../lib/nested"; import { useState } from "react"; export default function Home() { useState(0); return <main><Panel items={[]}/><Nested/></main>; }`,
    "pages/still.tsx": `import { Hidden } from "../lib/hidden"; import { Sent } from "../lib/sent"; export const hydrate = false; export default function Still() { return <main><Hidden/><Sent/></main>; }`,
    "ui/index.ts": `export { Panel as default } from "./panel";`,
    "ui/panel.tsx": `import { Fragment } from "react"; import { useFilter } from "../lib/use-filter"; import { Row } from "./row"; import { Loose, Wrapping } from "./row"; import { useActionPending } from "borgo-framework";
export const Panel = ({ items }: { items: string[] }) => { useActionPending(); const { text, set } = useFilter(); return <section><input value={text} onChange={(e) => set(e.target.value)}/>{items.map((one) => <Fragment key={one}><Row one={one}/><Loose onPick={() => set(one)}/><Wrapping>{one}</Wrapping></Fragment>)}</section>; };`,
    "ui/row.tsx": `export function Row({ one }: { one: string }) { return <li>{one}</li>; }\nexport function Loose({ onPick }: any) { return <li onClick={onPick}/>; }\nexport function Wrapping({ children }: any) { return <li>{children}</li>; }`,
    "lib/use-filter.ts": `import { useState } from "react"; import { useInner } from "./use-inner"; export function useFilter() { useInner(); const [text, set] = useState(""); return { text, set }; }`,
    "lib/use-inner.ts": `import { useRef } from "react"; export function useInner() { return useRef(0); }`,
    "lib/nested.tsx": `import { useState } from "react"; import { memo } from "react";
const Cell = memo(({ n }: { n: number }) => <td>{n}</td>);
function Grid({ size }: { size: number }) { return <table>{Array.from({ length: size }, (_, n) => <Cell key={n} n={n}/>)}</table>; }
export function Nested() { const [open, setOpen] = useState(false); return <div onClick={() => setOpen(!open)}><Grid size={9}/></div>; }
export function Alone() { const [n, set] = useState(0); return <button onClick={() => set(n + 1)}>{n}</button>; }
export function Short() { const [n, set] = useState(0); return <ul onClick={() => set(n + 1)}>{[1, 2].map((x) => <li key={x}>{x}</li>)}</ul>; }
export function Stateless({ items }: any) { return <ul>{items.map((x: any) => <Cell n={x}/>)}</ul>; }`,
    "lib/hidden.tsx": `import { useState } from "react"; export function Hidden() { const [n] = useState(0); return <ul>{[1].map((x) => <li><b>{x}</b><i>{n}</i></li>)}</ul>; }`,
    "lib/sent.tsx": `"use client"; import { useReducer } from "react"; export function Sent() { const [n] = useReducer((a: number) => a, 0); return <ul>{[1].map((x) => <li><b>{x}</b><i>{n}</i></li>)}</ul>; }`,
  };
  const cli = (dir: string, ...args: string[]) => {
    const done = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), "compiler", ...args], { cwd: dir, env: { ...process.env, NO_COLOR: "1" }, stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 60_000 });
    return { code: done.exitCode, out: done.stdout.toString() + done.stderr.toString() };
  };

  test("proposes the parent that holds state above a list, its hooks, and memo for its rows", () => {
    const { proposed, passed, still } = propose(app(files));
    expect(proposed.map((one) => `${one.how} ${one.file} ${one.name}`).sort()).toEqual([
      "compile lib/nested.tsx Nested",
      "compile lib/sent.tsx Sent",
      "compile lib/use-filter.ts useFilter",
      "compile lib/use-inner.ts useInner",
      "compile ui/panel.tsx Panel",
      "memo ui/row.tsx Row",
    ]);
    expect(still).toBe(1);
    expect(passed.map((one) => `${one.name}: ${one.why}`)).toEqual([
      expect.stringMatching(/^Loose: drawn in the list with a onPick made for each row/),
      expect.stringMatching(/^Wrapping: drawn in the list with children/),
    ]);
  });

  test("prints it, writes with --write alone, adds to what is there and is then content", () => {
    const dir = app(files);
    const said = cli(dir);
    expect(said.code, said.out).toBe(0);
    expect(said.out).toMatch(/ui\/panel\.tsx Panel - holds state \(useActionPending, useFilter\) above a list \(about \d+ bytes gzipped\)/);
    expect(said.out).toContain("borgo compiler --write");
    expect(existsSync(join(dir, "react-compiler.json"))).toBe(false);
    put(dir, { "react-compiler.json": '{ "compile": { "ui/panel.tsx": ["Mine"] }, "memo": { "ui/mine.tsx": ["Own"] } }' });
    expect(cli(dir, "--write").out).toMatch(/react-compiler\.json: 6 names added/);
    const written = readSelection(dir)!;
    expect(written.compile["ui/panel.tsx"]).toEqual(["Mine", "Panel"]);
    expect(written.memo).toEqual({ "ui/mine.tsx": ["Own"], "ui/row.tsx": ["Row"] });
    expect(cli(dir, "--write").out).toContain("all of it is in react-compiler.json already");
  }, 60_000);

  test("what the compiler does not take is not proposed; without the compiler it says how to have it", () => {
    const page = { "pages/index.tsx": `import { useRef, useState } from "react";\nexport default function Home() { const [n] = useState(0); const at = useRef(1);\n  return <ul title={String(at.current)}>{[1].map((x) => <li key={x}><b>{n}</b><i/></li>)}</ul>; }` };
    const refused = cli(app(page));
    expect(refused.out).toMatch(/not proposed\s+pages\/index\.tsx:3 Home - .*the compiler does not take it: Cannot access refs during render/);
    expect(refused.out).toContain("nothing to propose");
    const without = cli(app(page, false));
    expect(without.out).toMatch(/compile\s+pages\/index\.tsx Home/);
    expect(without.out).toContain("bun add -d oxc-transform-react@0.164.0");
  }, 60_000);

  test("anything else on the line, a folder that is no app and a file that is not json are refused", () => {
    expect(cli(app(files), "--wirte")).toEqual({ code: 1, out: expect.stringContaining("borgo compiler [--write]") });
    expect(cli(app({}))).toEqual({ code: 1, out: expect.stringContaining("no pages/ directory here") });
    expect(cli(app({ ...files, "react-compiler.json": "{" }), "--write")).toEqual({ code: 1, out: expect.stringContaining("BORGO_E4170") });
  }, 60_000);
});
