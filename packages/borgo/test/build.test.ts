import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { basename, dirname, join } from "node:path";
import { buildAssetIndex, findAsset, serveAsset, serveIndexed } from "../src/compress";
import { serviceWorker } from "../src/pwa";
import { prepareShell } from "../src/util";

// an app with react installed, so a real bundle can resolve its imports
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
import {
  assetChannelFaults,
  AssetChannelRefused,
  assetsBuildMode,
  buildAssets,
  channelLines,
  metaPathConcats,
  buildLeftUnfinished,
  buildReasons,
  BundleFailed,
  caseOnlyMismatches,
  collectAssetRefs,
  compileCss,
  importsTailwind,
  stylesheetPipeline,
  tailwindFlagNotice,
  cssSource,
  emittedStylesheet,
  entryOutputNames,
  generateManifest,
  hashedOutputNames,
  isSweepable,
  miscasedConventions,
  miscasedImport,
  miscasedImports,
  missingBuiltAssets,
  nameCarriesHash,
  needsBuild,
  parseHydrate,
  precacheStamp,
  publicAssetUrls,
  readAssetNames,
  readBuildClientEnv,
  readBuildInventory,
  readBuildMode,
  readBuildOutputs,
  rebuildBeforeServing,
  recordedOutputSizes,
  codeMask,
  fixRefreshRedeclare,
  hocRegistrations,
  nameDefaultHoc,
  renameUnsafeChunks,
  reservedRoutes,
  reportBuildFailure,
  bundledAssetNames,
  bundleSources,
  runtimeUrlRefs,
  scanAssetRefs,
  scanCode,
  scanImportSpecifiers,
  sweepBuildOutput,
  unservedRuntimeUrls,
  unusableBuiltAssets,
  warnAssetCase,
  warnDeadRoutes,
  writeBuildInventory,
} from "../src/build";

describe("parseHydrate", () => {
  const cases: Array<[string, string, ReturnType<typeof parseHydrate>]> = [
    ["no export", "export default function P() {}", "true"],
    ["false", "export const hydrate = false;", "false"],
    ["true", "export const hydrate = true;", "true"],
    ["visible double quotes", 'export const hydrate = "visible";', '"visible"'],
    ["visible single quotes", "export const hydrate = 'visible';", '"visible"'],
    ["typed export", "export const hydrate: HydrateMode = false;", "false"],
    // (a statement begins where the one before it ends: security review, note 54, R4-10e)
    ["after another statement on its line", "import { x } from './x'; export const hydrate = false;", "false"],
    ["after a function on its line", "function a() {} export const hydrate = false;", "false"],
    ["in a jsx text", "export default () => <p>export const hydrate = false</p>;", "true"],
  ];
  test("an export that is there and cannot be read is told", () => {
    const told = (source: string) => {
      let n = 0;
      expect(parseHydrate(source, () => void n++)).toBe("true");
      return n;
    };
    for (const source of ["export let hydrate = false;", "const hydrate = false;\nexport { hydrate };", "export const a = 1, hydrate = false;", "export const hydrate = !1;"]) expect([source, told(source)]).toEqual([source, 1]);
    for (const source of ["export default function P() {}", "const s = `\nexport let hydrate = false`;", "// export { hydrate }", "export const hydrated = 1;", "export { a } from './hydrate';"]) expect([source, told(source)]).toEqual([source, 0]);
  });
  for (const [name, source, want] of cases) {
    test(name, () => {
      expect(parseHydrate(source)).toBe(want);
    });
  }
});

// the export is read, never executed, so the text is all there is - and the
// text lies. Commenting the line out is the most obvious way to re-enable
// hydration, and it did the opposite: the page kept shipping no JS, kept
// server-rendering, and nothing warned. PROVED against the real parser.
describe("parseHydrate ignores what is not code", () => {
  const page = (head: string) =>
    `${head}\nexport default function P() { return null; }\n`;

  const cases: Array<[string, string, ReturnType<typeof parseHydrate>]> = [
    [
      "a commented-out false above a real true",
      "// export const hydrate = false;\nexport const hydrate = true;",
      "true",
    ],
    [
      "a commented-out false with no other export at all",
      "// export const hydrate = false;",
      "true",
    ],
    [
      "a trailing comment on another line",
      "const x = 1; // export const hydrate = false;\nexport const hydrate = 'visible';",
      '"visible"',
    ],
    [
      "a block comment",
      "/* export const hydrate = false; */\nexport const hydrate = true;",
      "true",
    ],
    [
      "a doc comment",
      "/**\n * export const hydrate = false;\n */\nexport const hydrate = true;",
      "true",
    ],
    [
      "a template string quoting the line",
      "const snippet = `\nexport const hydrate = false;\n`;\nexport const hydrate = true;",
      "true",
    ],
    [
      "a plain string quoting the line",
      'const snippet = "export const hydrate = false;";\nexport const hydrate = true;',
      "true",
    ],
    // and the other direction: a real export must still be found through
    // everything above it
    [
      "a real false under a comment that mentions it",
      "// hydrate is off here: see docs\nexport const hydrate = false;",
      "false",
    ],
    [
      "a real false under a block comment holding a quote",
      "/* it's off: \"why\" is in the docs */\nexport const hydrate = false;",
      "false",
    ],
    [
      "a real false under jsx text holding an apostrophe",
      "const label = <p>don't panic</p>;\nexport const hydrate = false;",
      "false",
    ],
    [
      "a real false under a regex literal full of quotes and slashes",
      "const re = /[\"'\\/]/g;\nexport const hydrate = false;",
      "false",
    ],
  ];

  for (const [name, head, want] of cases) {
    test(name, () => {
      expect(parseHydrate(page(head))).toBe(want);
    });
  }

  test("scanCode blanks comments in place and keeps every offset", () => {
    const source = "const a = 1; // gone\nconst b = 2;\n";
    const { code } = scanCode(source);
    expect(code.length).toBe(source.length);
    expect(code).not.toContain("gone");
    expect(code).toContain("const a = 1;");
    expect(code.split("\n")[1]).toBe("const b = 2;");
  });

  test("scanCode reports the literals a match can hide inside", () => {
    const source = 'const s = "hydrate";\n';
    const { strings } = scanCode(source);
    expect(strings).toHaveLength(1);
    expect(source.slice(strings[0][0], strings[0][1])).toBe('"hydrate"');
  });
});

// a page filtered out of the client manifest ships no js and never hydrates,
// so what parseHydrate decides has to survive the whole generator
describe("a commented-out hydrate export reaches the client manifest", () => {
  test("the page is still a client route", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-hydrate-comment-"));
    const cwd = process.cwd();
    try {
      mkdirSync(join(dir, "pages"), { recursive: true });
      writeFileSync(
        join(dir, "pages/index.tsx"),
        "// export const hydrate = false;\nexport const hydrate = true;\nexport default function P() { return null; }\n",
      );
      process.chdir(dir);
      await generateManifest();
      const manifest = readFileSync(join(dir, ".borgo/client-routes.gen.ts"), "utf8");
      expect(manifest).toContain('file: "index.tsx", hydrate: true');
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
    // generateManifest is 20ms idle and 5.9s at 1.5x oversubscription
  }, 30_000);
});

// the dev refresh pipeline as it ships: flatten with the transpiler, hand the
// js back under the jsx loader, let bun's fast-refresh pass emit the
// registrations, and append borgo's memo/forwardRef complement. these tests
// double as the sentinel for reactFastRefresh: if a bun upgrade changes what it
// emits, they go red by name instead of hmr dying mute
describe("the bun refresh pipeline", () => {
  async function refreshBundle(source: string, file: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "borgo-refresh-"));
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
    const flat = new Bun.Transpiler({
      loader: file.endsWith(".tsx") ? "tsx" : "ts",
      autoImportJSX: true,
    }).transformSync(source);
    const result = await Bun.build({
      entrypoints: [path],
      external: ["*"],
      development: true,
      reactFastRefresh: true,
      plugins: [
        {
          name: "like-dev",
          setup(b) {
            b.onLoad({ filter: /\.tsx?$/ }, () => ({
              contents: flat + hocRegistrations(flat, file),
              loader: "jsx",
            }));
          },
        },
      ],
      throw: false,
    });
    if (!result.success) throw new Error(String(result.logs[0]));
    return result.outputs[0].text();
  }

  test("bun's pass registers components with the module baked into the id", async () => {
    const out = await refreshBundle(
      'import { useState } from "react";\nexport default function Home() { const [n] = useState(0); return <p>{n}</p>; }\nfunction helper() { return 1; }',
      "index.tsx",
    );
    expect(out).toContain("$RefreshReg$");
    // the id carries the module, so one pair of global Reg/Sig serves every file
    expect(out).toMatch(/\$RefreshReg\$\(Home, "[^"]*index\.tsx:default"\)/);
    // a plain function is not a component and is not registered
    expect(out).not.toMatch(/\$RefreshReg\$\(helper/);
  }, 30_000);

  test("hook signatures change when the hooks change, which is what remounts", async () => {
    const one = await refreshBundle(
      'import { useState } from "react";\nexport default function P() { const [a] = useState(1); return <i>{a}</i>; }',
      "p.tsx",
    );
    const two = await refreshBundle(
      'import { useState } from "react";\nexport default function P() { const [a] = useState(1); const [b] = useState(2); return <i>{a + b}</i>; }',
      "p.tsx",
    );
    const sigOf = (code: string) => code.match(/_s\d*\(\s*(?:function\s+)?P[\s\S]*?"([^"]+)"\)/)?.[1];
    expect(sigOf(one)).toBeTruthy();
    expect(sigOf(two)).toBeTruthy();
    expect(sigOf(one)).not.toBe(sigOf(two));
  }, 30_000);

  test("custom hooks in .ts files carry signatures too", async () => {
    const out = await refreshBundle(
      'import { useState } from "react";\nexport function useCounter() { const [n, setN] = useState(0); return [n, setN]; }',
      "use-counter.ts",
    );
    expect(out).toContain("$RefreshSig$");
    expect(out).toContain("useCounter");
  }, 30_000);

  test("a module with no components gets no refresh machinery", async () => {
    const out = await refreshBundle("export const x = 1;\n", "util.ts");
    expect(out).not.toContain("$RefreshReg$(");
    expect(out).not.toContain("$RefreshSig$()");
  }, 30_000);
});

// the two emit defects of bun 1.4.0's fast-refresh pass, patched after the
// bundle with invariants that cannot break working code: the redeclare pair
// is illegal js (the file could not have parsed), and the renamed global is
// rewritten only when nothing declares it (the reference was about to throw).
// when a bun upgrade stops emitting either shape, the pipeline tests above
// keep passing with removed=0 - that is the signal this pass can be deleted
describe("fixRefreshRedeclare", () => {
  test("drops the var rebinding that follows a const _s wrap", () => {
    const js = 'const Home = _s(function Home() {});\nvar Home = Home;\n$RefreshReg$(Home, "x:default");\n';
    const { code, removed } = fixRefreshRedeclare(js);
    expect(removed).toBe(1);
    expect(code).not.toContain("var Home = Home;");
    expect(code).toContain("const Home = _s(function Home() {});");
    expect(code).toContain("$RefreshReg$(Home");
  });

  test("a legal rebinding after a function declaration is left alone", () => {
    const js = "function Home() {}\nvar Home = Home;\n";
    const { code, removed } = fixRefreshRedeclare(js);
    expect(removed).toBe(0);
    expect(code).toBe(js);
  });

  test("a renamed refresh global is pointed back at the real one", () => {
    const js = "var _s = $RefreshSig$();\nvar _s2 = $RefreshSig$2();\n$RefreshReg$2(P, \"x:P\");\n";
    const { code, removed } = fixRefreshRedeclare(js);
    expect(removed).toBe(2);
    expect(code).toContain("var _s2 = $RefreshSig$();");
    expect(code).toContain('$RefreshReg$(P, "x:P");');
  });

  test("a name that is genuinely declared in the chunk is not rewritten", () => {
    const js = "var $RefreshSig$2 = () => (t) => t;\nvar _s2 = $RefreshSig$2();\n";
    const { code, removed } = fixRefreshRedeclare(js);
    expect(removed).toBe(0);
    expect(code).toBe(js);
  });

  test("clean output passes through byte for byte with removed=0", () => {
    const js = 'var _s = $RefreshSig$();\nconst P = _s(function P() {}, "h");\n$RefreshReg$(P, "x:default");\n';
    const { code, removed } = fixRefreshRedeclare(js);
    expect(removed).toBe(0);
    expect(code).toBe(js);
  });

  // found adversarially, three ways at once: the pass deleted a line out of a
  // user template literal, rewrote $RefreshSig$N inside string content, and a
  // string that merely LOOKED like a declaration suppressed the rewrite the
  // chunk really needed
  test("string content is data: never deleted, never rewritten", () => {
    const snippet =
      "export const snippet = `\nconst Home = _s(function Home() {});\nvar Home = Home;\n`;\n";
    const a = fixRefreshRedeclare(snippet);
    expect(a.removed).toBe(0);
    expect(a.code).toBe(snippet);

    const doc = 'export const doc = "bundler emits $RefreshSig$2 when modules collide";\n';
    const b = fixRefreshRedeclare(doc);
    expect(b.removed).toBe(0);
    expect(b.code).toBe(doc);
  });

  test("a declaration-looking string does not suppress the rewrite the chunk needs", () => {
    const js =
      'const note = "fix: var $RefreshSig$2 = stub was wrong";\n' +
      "var _s2 = $RefreshSig$2();\n";
    const { code, removed } = fixRefreshRedeclare(js);
    expect(removed).toBe(1);
    expect(code).toContain("var _s2 = $RefreshSig$();");
    // and the string itself is untouched
    expect(code).toContain('"fix: var $RefreshSig$2 = stub was wrong"');
  });

  test("the real defect beside a string decoy is still cured", () => {
    const js =
      "const Home = _s(function Home() {});\nvar Home = Home;\n" +
      "export const text = `\nvar Fake = Fake;\n`;\n";
    const { code, removed } = fixRefreshRedeclare(js);
    expect(removed).toBe(1);
    expect(code).not.toMatch(/^var Home = Home;$/m);
    expect(code).toContain("var Fake = Fake;");
  });
});

describe("hocRegistrations", () => {
  test("memo and forwardRef results are registered through the indirection", () => {
    const js = [
      'import React, { memo, forwardRef } from "react";',
      "const Base = (p) => p;",
      "export const M = memo(Base);",
      "export const F = forwardRef((p, r) => null);",
      "const Themed = React.memo(Base);",
    ].join("\n");
    const out = hocRegistrations(js, "pages/x.tsx");
    expect(out).toContain('reg(M, "pages/x.tsx:M")');
    expect(out).toContain('reg(F, "pages/x.tsx:F")');
    expect(out).toContain('reg(Themed, "pages/x.tsx:Themed")');
    // the literal would silence bun's own pass over the module - measured:
    // with it in the source, Base and Wrap stopped being registered
    expect(out).not.toContain("$RefreshReg$");
    expect(out).toContain('"$Refresh" + "Reg$"');
  });

  test("a module without wrappers gets nothing appended", () => {
    expect(hocRegistrations("export default function A() { return 1; }", "a.tsx")).toBe("");
    // memo used as a value, not a wrapper assignment, is not a registration
    expect(hocRegistrations("fn(memo);", "b.tsx")).toBe("");
  });

  // found adversarially: a docs page carrying this line as TEXT in a template
  // literal produced reg(M) for a name that never existed - ReferenceError at
  // module scope, the whole chunk dead in dev
  test("a wrapper line inside a template literal registers nothing", () => {
    const js = 'import { memo } from "react";\nexport const example = `\nconst M = memo(Base);\n`;';
    expect(hocRegistrations(js, "pages/docs.tsx")).toBe("");
    const real =
      'import { memo } from "react";\nconst Real = memo(Base);\nconst doc = `\nconst Fake = memo(Base);\n`;';
    const out = hocRegistrations(real, "p.tsx");
    expect(out).toContain("reg(Real");
    expect(out).not.toContain("Fake");
  });

  // found adversarially, both directions at once: a memoize library's memo()
  // handed a non-component to the refresh runtime, while react's own memo
  // under an alias registered nothing. the import is what says whose memo it is
  test("only wrappers imported from react register, aliases included", () => {
    const foreign = 'import memo from "memoizee";\nconst FetchUser = memo(fetchUser);';
    expect(hocRegistrations(foreign, "lib/cache.ts")).toBe("");

    const aliased = 'import { memo as m } from "react";\nexport const Card = m(function Card() {});';
    const out = hocRegistrations(aliased, "pages/card.tsx");
    expect(out).toContain('reg(Card, "pages/card.tsx:Card")');
  });

  // an interpolation body is code again: a wrapper declared inside it is not
  // this module's top level and must not register either (it would not be in
  // scope), while the mask must not eat past the closing brace
  test("string and comment decoys stay silent, code after them is still seen", () => {
    const js = [
      'import { memo } from "react";',
      '// const CommentM = memo(Base);',
      '/* const BlockM = memo(Base); */',
      "const s = 'const QuoteM = memo(Base);';",
      "const AfterAll = memo(Base);",
    ].join("\n");
    const out = hocRegistrations(js, "p.tsx");
    expect(out).toContain("reg(AfterAll");
    for (const ghost of ["CommentM", "BlockM", "QuoteM"]) expect(out).not.toContain(ghost);
  });
});

describe("nameDefaultHoc", () => {
  // found adversarially: this shape had no binding, so neither bun's pass nor
  // hocRegistrations registered it - a fresh identity per rebuild, the
  // subtree remounting and losing state on every edit
  test("export default memo gains a binding, a re-export and a registration", () => {
    const js = "import { memo } from \"react\";\nexport default memo(function Card() {\n  return null;\n});\n";
    const out = nameDefaultHoc(js, "pages/card.tsx");
    expect(out).toContain("const $borgoDefaultHoc = memo(function Card()");
    expect(out).toContain("export default $borgoDefaultHoc;");
    expect(out).toContain('reg($borgoDefaultHoc, "pages/card.tsx:default")');
    expect(out).not.toMatch(/^export default memo\(/m);
    // through the indirection, never the literal that silences bun's pass
    expect(out).not.toContain("$RefreshReg$(");
    // and hocRegistrations must not register the $-name a second time
    expect(hocRegistrations(out, "pages/card.tsx")).toBe("");
  });

  test("React.forwardRef and plain defaults behave, strings and foreign memos do not", () => {
    const fwd = nameDefaultHoc(
      'import * as React from "react";\nexport default React.forwardRef((p, r) => null);',
      "p.tsx",
    );
    expect(fwd).toContain("const $borgoDefaultHoc = React.forwardRef((p, r) => null);");

    const plain = "export default function Page() { return null; }\n";
    expect(nameDefaultHoc(plain, "p.tsx")).toBe(plain);

    const quoted = 'import { memo } from "react";\nexport const doc = `\nexport default memo(Base);\n`;\n';
    expect(nameDefaultHoc(quoted, "p.tsx")).toBe(quoted);

    // a memoize library's default export is not a component to register
    const foreign = 'import memo from "memoizee";\nexport default memo(fetchUser);';
    expect(nameDefaultHoc(foreign, "lib/x.ts")).toBe(foreign);
  });
});

describe("codeMask", () => {
  test("literal content blanks, code and newlines survive at the same indices", () => {
    const js = 'const a = "hi";\nconst b = `x${a}y`;\n// gone\nconst c = /["\'&<>]/;';
    const mask = codeMask(js);
    expect(mask.length).toBe(js.length);
    expect(mask.split("\n").length).toBe(js.split("\n").length);
    expect(mask).toContain("const a =");
    expect(mask).not.toContain("hi");
    expect(mask).not.toContain("gone");
    // the interpolation body is code and stays; the chunks around it blank
    expect(mask).toContain("${a}");
    expect(mask).not.toMatch(/x\$\{/);
    // a react-style regex full of quotes must not desync the scanner
    expect(mask).not.toContain('"\'');
    expect(mask).toContain("const c =");
  });

  test("division is not a regex, and nested templates close where they opened", () => {
    const js = "const r = a / b / c;\nconst t = `outer${`inner${x}`}end`;\nconst after = 1;";
    const mask = codeMask(js);
    expect(mask).toContain("const r = a / b / c;");
    expect(mask).toContain("const after = 1;");
    expect(mask).not.toContain("outer");
    expect(mask).not.toContain("inner");
    expect(mask).not.toContain("end`");
  });
  // a postfix ++ or -- before a division read as a regex: with a "/" string
  // and a template later on the line, the mask went blind for the rest of
  // the module and a memo component was never registered (found by hunt 3)
  test("a division after ++ or -- is a division", () => {
    for (const op of ["++", "--"]) {
      // the template opens at the end of the line: misread, its backtick sat
      // inside a string, and the closing one opened the rest of the module
      const js = [
        "let seen = 0;",
        "export const ratio = (n) => seen" + op + " / n + \"/\"; export const tip = `",
        "multi-line help`;",
        "export const Row = memo(function Row() { return null; });",
      ].join(String.fromCharCode(10));
      const mask = codeMask(js);
      expect(mask).toContain("export const Row = memo(function Row() { return null; });");
      expect(mask).not.toContain("multi-line help");
    }
    // three pluses are a++ then a binary +, after which a regex may follow
    const js = ["const x = a+++/re/.source.length;", "const after = 1;"].join(String.fromCharCode(10));
    expect(codeMask(js)).not.toContain("re/");
    // and only the sign right after it: a keyword later still takes a regex
    const later = ["let x = 0; x++", "return /a`b/.test(s);", "const after = 1;"].join(String.fromCharCode(10));
    expect(codeMask(later)).toContain("const after = 1;");
    // a comment between them is not a sign, and the ++ closing one
    // interpolation does not reach the regex opening the next (found by the
    // verifier of this fix)
    const commented = [
      "let x = a++ /* n */ / 2; const s = \"/\"; const t = `",
      "multi-line help`;",
      "const after = 1;",
    ].join(String.fromCharCode(10));
    expect(codeMask(commented)).toContain("const after = 1;");
    expect(codeMask(commented)).not.toContain("multi-line help");
    for (const first of ["a++", "a"]) {
      const interpolated = ["const t = `${" + first + "}x${/q`z/.test(s)}`;", "const after = 1;"].join(String.fromCharCode(10));
      // misread, the backtick in the regex opened a template that blanked
      // the code after it
      expect(`${first}: ${codeMask(interpolated).includes(".test(s)")}`).toBe(`${first}: true`);
    }
  });
});

describe("precacheStamp", () => {
  // ~5ms of file reads idle, 5.5s at 1.5x oversubscription: the budgets below
  // are scheduling headroom, not work
  const listed = ["/assets/client.js", "/assets/page-abc123.js", "/assets/style.css"];

  const fixture = () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-precache-"));
    writeFileSync(join(dir, "client.js"), "entry v1");
    writeFileSync(join(dir, "page-abc123.js"), "chunk");
    writeFileSync(join(dir, "style.css"), "body{}");
    return dir;
  };

  test("moves when a stable-named entry changes, not just when a hashed name does", async () => {
    const dir = fixture();
    try {
      const before = await precacheStamp(dir, listed);
      expect(await precacheStamp(dir, listed)).toBe(before);
      // client.js keeps its name across builds; only its bytes change
      writeFileSync(join(dir, "client.js"), "entry v2");
      expect(await precacheStamp(dir, listed)).not.toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("moves when the stylesheet or the chunk list changes", async () => {
    const dir = fixture();
    try {
      const before = await precacheStamp(dir, listed);
      writeFileSync(join(dir, "style.css"), "body{color:red}");
      const restyled = await precacheStamp(dir, listed);
      expect(restyled).not.toBe(before);
      writeFileSync(join(dir, "page-def456.js"), "chunk");
      expect(await precacheStamp(dir, [...listed, "/assets/page-def456.js"])).not.toBe(restyled);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("assetsBuildMode", () => {
  test("reads the stamp, null when missing or unknown", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-mode-"));
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(assetsBuildMode()).toBeNull();
      mkdirSync(".borgo");
      for (const [stamp, want] of [["dev", "dev"], ["production", "production"], ["garbage", null]] as const) {
        writeFileSync(".borgo/build-mode", stamp);
        expect(assetsBuildMode()).toBe(want);
      }
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The guard `borgo start` hangs on this was `mode === "dev" || mode ===
  // "export"`, so every way of not knowing - no file, an empty one, a
  // truncated one, `DEV` - fell through to serving whatever was in
  // public/assets. Proved on a real tree: a dev build (unminified react, no
  // precompressed siblings) served on a production port, silently, because
  // .borgo/build-mode said something the reader did not recognise.
  test("a stamp that cannot be read rebuilds, it does not serve", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-mode-guard-"));
    const path = join(dir, "build-mode");
    try {
      // no file at all
      expect(rebuildBeforeServing(readBuildMode(path))).toBe(
        "nothing here records which build public/assets holds",
      );
      const said = (body: string) => {
        writeFileSync(path, body);
        return rebuildBeforeServing(readBuildMode(path));
      };
      // every unreadable stamp names the file, and every one of them rebuilds
      for (const body of ["", "   ", "DEV", "Production", "{}", "dev\nproduction"]) {
        expect(`${JSON.stringify(body)}: ${said(body)}`).toBe(
          `${JSON.stringify(body)}: .borgo/build-mode does not say which build public/assets holds`,
        );
      }
      // and the ones it does read, including the only one that may be served
      expect(said("dev")).toBe("public/assets holds a dev build");
      expect(said("export")).toBe("public/assets holds a static export build");
      expect(said("production\n")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("generateManifest", () => {
  test("a missing pages/ dir throws a framework message, not a bare ENOENT", async () => {
    const empty = mkdtempSync(join(tmpdir(), "borgo-no-pages-"));
    const cwd = process.cwd();
    process.chdir(empty);
    try {
      await expect(generateManifest()).rejects.toThrow("pages/");
    } finally {
      process.chdir(cwd);
      rmSync(empty, { recursive: true, force: true });
    }
  });

  const originalCwd = process.cwd();
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-manifest-"));
    const write = (path: string, content: string) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      return Bun.write(join(dir, path), content);
    };
    await write("pages/_layout.tsx", "export default function L({ children }) { return children; }");
    await write("pages/index.tsx", "export default function Home() { return null; }");
    await write(
      "pages/about.tsx",
      'import { Island } from "borgo-framework";\nexport const hydrate = false;\nexport default function About() { return <Island name="Counter" />; }',
    );
    await write(
      "pages/deep/lazy.tsx",
      'export const hydrate = "visible";\nexport default function Lazy() { return null; }',
    );
    await write("pages/_404.tsx", "export default function NotFound() { return null; }");
    await write("islands/Counter.tsx", "export default function Counter() { return null; }");
    process.chdir(dir);
    await generateManifest();
    // 20ms idle, 5.9s at 1.5x oversubscription; a hook that times out skips
    // this whole describe, which reads as a shorter green run
  }, 30_000);

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  test("server manifest has every page with its layouts", async () => {
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    // no islands flag: whether a page has an island is what its render draws
    expect(manifest).toContain('{ pattern: "/", file: "index.tsx", module: page0, layouts: [layout0] }');
    expect(manifest).toContain('{ pattern: "/about", file: "about.tsx", module: page1, layouts: [layout0] }');
    expect(manifest).toContain('pattern: "/deep/lazy"');
    expect(manifest).toContain("export const notFound: Route | null = { pattern");
    expect(manifest).toContain("export const serverError: Route | null = null;");
  });

  test("client manifest excludes hydrate=false pages and keeps hydrate modes", async () => {
    const manifest = await Bun.file(join(dir, ".borgo/client-routes.gen.ts")).text();
    expect(manifest).not.toContain('"about.tsx"');
    expect(manifest).toContain('file: "index.tsx", hydrate: true');
    expect(manifest).toContain('file: "deep/lazy.tsx", hydrate: "visible"');
    expect(manifest).toContain("export const notFound: ClientRoute | null =");
  });

  test("islands manifest registers islands by file name", async () => {
    const manifest = await Bun.file(join(dir, ".borgo/islands.gen.ts")).text();
    expect(manifest).toContain('import island0 from "../islands/Counter";');
    expect(manifest).toContain('"Counter": island0,');
  });

  // these two files are the only consumers of the registries, and their import
  // lines are literal strings in build.ts: nothing typechecks them, so a wrong
  // specifier here would surface as a broken build in every app rather than as
  // a red test. the registries moved off the root entry at 0.21.
  test.each([".borgo/client.tsx", ".borgo/islands-react.tsx"])(
    "%s takes the registries from borgo-framework/internal, not the root entry",
    async (file) => {
      const entry = await Bun.file(join(dir, file)).text();
      expect(entry).toContain('import { registerCsrf, registerImageRuntime, registerIslands } from "borgo-framework/internal";');
      expect(entry).not.toContain('from "borgo-framework";');
      // the calls must still be there: a correct import of nothing is worse
      expect(entry).toContain("registerIslands(islands, createElement);");
      expect(entry).toContain("registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });");
      expect(entry).toMatch(/import \{ (flushSync, )?preload \} from "react-dom";/);
    },
  );

  // a view transition's callback must leave the new page in the document
  // when it returns: without flushSync handed over, the runtime runs none
  test(".borgo/client.tsx hands mount react-dom's flushSync", async () => {
    const entry = await Bun.file(join(dir, ".borgo/client.tsx")).text();
    expect(entry).toContain('import { flushSync, preload } from "react-dom";');
    expect(entry).toMatch(/mount\(\{[^}]*\bflushSync\b[^}]*\}\);/);
  });

  test(".borgo/page-routes.d.ts names every page's address for href", async () => {
    const types = await Bun.file(join(dir, ".borgo/page-routes.d.ts")).text();
    expect(types).toContain('declare module "borgo-framework" {');
    expect(types).toContain("interface PageRoutes {");
    expect(types).toMatch(/^ {4}"\/": true;$/m);
  });

  test("the runtime subpath is untouched by the move", async () => {
    const entry = await Bun.file(join(dir, ".borgo/client.tsx")).text();
    expect(entry).toContain('import { mount } from "borgo-framework/runtime";');
    const islandsEntry = await Bun.file(join(dir, ".borgo/islands-client.tsx")).text();
    expect(islandsEntry).toContain('import { mountIslands } from "borgo-framework/runtime";');
    // what brings React is asked for by it, and never imported
    expect(islandsEntry).toContain('import("./islands-react")');
    expect(islandsEntry).not.toMatch(/from "(react|\.)/);
  });

  test("dynamic segments sort after static ones", async () => {
    await Bun.write(
      join(dir, "pages/deep/[id].tsx"),
      "export default function D() { return null; }",
    );
    await Bun.write(join(dir, "pages/deep/static.tsx"), "export default function S() { return null; }");
    await generateManifest();
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    const staticIdx = manifest.indexOf('pattern: "/deep/static"');
    const dynamicIdx = manifest.indexOf('pattern: "/deep/:id"');
    expect(staticIdx).toBeGreaterThan(-1);
    expect(dynamicIdx).toBeGreaterThan(staticIdx);
  }, 30_000);
});

// `_layout.tsx` used to be matched with endsWith, which is also true of every
// page whose name merely ends in those characters. pages/post_layout.tsx became
// a route AND a layout for a directory "post/" - so the manifest imported
// "../pages/post/_layout", which resolves to nothing, and dev, build and export
// all died on it. PROVED against a real generateManifest.
describe("a page named like a layout is a page", () => {
  const originalCwd = process.cwd();
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-layoutish-"));
    const write = (path: string, content: string) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      return Bun.write(join(dir, path), content);
    };
    await write("pages/index.tsx", "export default function Home() { return null; }");
    // no pages/post/ directory anywhere: this is a plain page
    await write("pages/post_layout.tsx", "export default function PostLayout() { return null; }");
    // and one with a real sibling directory, whose pages must not inherit a
    // layout chain nobody wrote
    await write("pages/blog_layout.tsx", "export default function BlogLayout() { return null; }");
    await write("pages/blog/entry.tsx", "export default function Entry() { return null; }");
    // the genuine article, to prove the narrowing did not throw layouts out
    await write("pages/blog/_layout.tsx", "export default function L({ children }) { return children; }");
    process.chdir(dir);
    await generateManifest();
    // same exposure as the manifest fixture above, same silent skip
  }, 30_000);

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  test("no phantom layout import is emitted for it", async () => {
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    expect(manifest).not.toContain('"../pages/post/_layout"');
    expect(manifest).not.toContain('"../pages/blog_layout/_layout"');
    // every import the manifest makes must resolve to a file that exists
    for (const [, spec] of manifest.matchAll(/from "\.\.\/(pages\/[^"]+)"/g)) {
      expect(existsSync(join(dir, `${spec}.tsx`))).toBe(true);
    }
  });

  test("it is routed as an ordinary page, with no layouts of its own", async () => {
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    expect(manifest).toContain('pattern: "/post_layout", file: "post_layout.tsx"');
    expect(manifest).toMatch(/file: "post_layout\.tsx"[^\n]*layouts: \[\]/);
  });

  test("a real _layout.tsx still wraps the pages beside it", async () => {
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    expect(manifest).toContain('import * as layout0 from "../pages/blog/_layout";');
    expect(manifest).toMatch(/file: "blog\/entry\.tsx"[^\n]*layouts: \[layout0\]/);
    // and the page named after that directory is not dragged into its chain
    expect(manifest).toMatch(/file: "blog_layout\.tsx"[^\n]*layouts: \[\]/);
  });
});

// the front server answers these before the route table is ever consulted, so
// a page generated for one of them can never render - while the startup route
// table prints it as though it works
describe("reservedRoutes", () => {

  test("names the paths the server takes first", () => {
    const dead = reservedRoutes(
      [
        { pattern: "/api/users", file: "api/users.tsx" },
        { pattern: "/api/:id", file: "api/[id].tsx" },
        { pattern: "/ws", file: "ws.tsx" },
        { pattern: "/healthz", file: "healthz.tsx" },
        { pattern: "/metrics", file: "metrics.tsx" },
        { pattern: "/__borgo/dev", file: "__borgo/dev.tsx" },
      ],
    );
    expect(dead.map((d) => d.pattern)).toEqual([
      "/api/users",
      "/api/:id",
      "/ws",
      "/healthz",
      "/metrics",
      "/__borgo/dev",
    ]);
    expect(dead[0].owner).toContain("go api");
    expect(dead[0].file).toBe("api/users.tsx");
  });

  // It used to be reserved only with BORGO_METRICS=1, because the old front
  // server forwarded /metrics to the page router when the counters were off,
  // and calling a page that rendered perfectly well "dead code" was a red
  // line on stderr for nothing. The go front answers /metrics itself - the
  // counters when they are on, a 404 when they are not, never a page - so
  // the name is taken whatever the environment of THIS build says, which is
  // not the environment of the deployment anyway.
  test("/metrics is reserved: the front answers it, counters or no counters", () => {
    const pages = [{ pattern: "/metrics", file: "metrics.tsx" }];
    expect(reservedRoutes(pages).map((d) => d.pattern)).toEqual(["/metrics"]);
    expect(reservedRoutes([{ pattern: "/readyz", file: "r.tsx" }]).map((d) => d.pattern)).toEqual(["/readyz"]);
    expect(reservedRoutes([{ pattern: "/healthz", file: "h.tsx" }]).map((d) => d.pattern)).toEqual([
      "/healthz",
    ]);
  });

  // the warning used to exist only inside generateManifest, which `borgo
  // start` on a pre-built tree never runs: the startup route table printed the
  // dead route like any other, with nothing to say it could never answer.
  test("warnDeadRoutes says so out loud, and returns what it said", () => {
    const said: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => void said.push(args.join(" "));
    try {
      const dead = warnDeadRoutes([
        { pattern: "/healthz", file: "healthz.tsx" },
        { pattern: "/about", file: "about.tsx" },
      ]);
      expect(dead.map((d) => d.pattern)).toEqual(["/healthz"]);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("pages/healthz.tsx");
      expect(said[0]).toContain("/healthz");
    } finally {
      console.warn = original;
    }
  });

  // the go front takes /api and /__borgo themselves, not only what is under them
  test("names a page at /api or /__borgo exactly", () => {
    const dead = reservedRoutes([
      { pattern: "/api", file: "api.tsx" },
      { pattern: "/__borgo", file: "__borgo.tsx" },
    ]);
    expect(dead.map((d) => [d.pattern, d.owner])).toEqual([
      ["/api", "proxied to the go api"],
      ["/__borgo", "borgo's own dev and push endpoints"],
    ]);
  });

  test("leaves reachable routes alone, prefixes included", () => {
    expect(
      reservedRoutes([
        { pattern: "/", file: "index.tsx" },
        { pattern: "/apidocs", file: "apidocs.tsx" },
        { pattern: "/__borgofake", file: "__borgofake.tsx" },
        { pattern: "/websocket", file: "websocket.tsx" },
        { pattern: "/health", file: "health.tsx" },
        { pattern: "/:slug", file: "[slug].tsx" },
      ]),
    ).toEqual([]);
  });
});

// the pre-build sweep of public/assets. it used to take every .js in there,
// which includes the analytics snippet or vendored widget an app dropped next
// to the build output - deleted on the next build, with no warning.
describe("isSweepable", () => {
  const owned = new Set(["client.js", "islands-client.js", "precache.json", "page-abc12345.js"]);

  test("claims what the build recorded, and the stylesheet's siblings", () => {
    for (const f of [
      "client.js",
      "islands-client.js",
      "precache.json",
      "page-abc12345.js",
      "client.js.gz",
      "client.js.br",
      "page-abc12345.js.gz",
      // the stylesheet's siblings are the build's; style.css itself is
      // rewritten by compileCss before the sweep runs and is not swept
      "style.css.gz",
      "style.css.br",
    ]) {
      expect(isSweepable(f, owned)).toBe(true);
    }
  });

  test("leaves the app's own files in place", () => {
    for (const f of [
      "analytics.js",
      "widget.js",
      "vendor.min.js",
      "style.css",
      "logo.svg",
      "data.json",
      "analytics.js.gz",
      "abcd1234.js",
    ]) {
      expect(isSweepable(f, owned)).toBe(false);
    }
  });

  // the sweep used to match a SHAPE - `[^/\\]+-[a-z0-9]{8}\.js` - which is
  // exactly the shape of a hashed analytics bundle. Proved: the comment
  // promised `analytics.js` was safe, and `analytics-9f8e7d6c.js` was deleted
  // on every build while `vendor.js` beside it survived.
  test("a hashed app file is not a chunk just because it looks like one", () => {
    for (const f of ["analytics-9f8e7d6c.js", "widget-0wj4r0a3.js", "sentry-1a2b3c4d.js"]) {
      expect(isSweepable(f, owned)).toBe(false);
      // and the same name IS swept once a build has recorded writing it
      expect(isSweepable(f, new Set([...owned, f]))).toBe(true);
    }
  });

  test("what this build just wrote is never swept, but its stale siblings are", () => {
    const keep = new Set(["client.js"]);
    expect(isSweepable("client.js", owned, keep)).toBe(false);
    expect(isSweepable("client.js.gz", owned, keep)).toBe(true);
  });
});

describe("build inventory", () => {
  test("round-trips the names, sorted and deduplicated", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-inventory-"));
    const path = join(dir, "build-output.json");
    try {
      expect(readBuildInventory(path)).toBeNull();
      await writeBuildInventory(["b.js", "a.js", "b.js"], null, path);
      expect(readBuildInventory(path)).toEqual(["a.js", "b.js"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // what `borgo start` compares its own environment against: the client values
  // the bundle froze, as fingerprints
  test("the client env the bundle froze is recorded, and read back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-inventory-"));
    const path = join(dir, "build-output.json");
    try {
      expect(readBuildClientEnv(path)).toBeNull();
      await writeBuildInventory(["a.js"], null, path);
      expect(readBuildClientEnv(path)).toBeNull();
      await writeBuildInventory(["a.js"], null, path, {}, null, null, null, null, { BORGO_PUBLIC_A: "f00d" });
      expect(readBuildClientEnv(path)).toEqual({ BORGO_PUBLIC_A: "f00d" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // the page cache keys its persisted copies to this: two builds, two ids
  test("every build records an id of its own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-inventory-"));
    const path = join(dir, "build-output.json");
    try {
      await writeBuildInventory(["a.js"], null, path);
      const first = JSON.parse(readFileSync(path, "utf8")).build;
      await writeBuildInventory(["a.js"], null, path);
      const second = JSON.parse(readFileSync(path, "utf8")).build;
      expect(typeof first).toBe("string");
      expect(first.length).toBeGreaterThan(8);
      expect(second).not.toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("garbage on disk reads as no inventory, not as a crash", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-inventory-"));
    const path = join(dir, "build-output.json");
    try {
      writeFileSync(path, "{not json");
      expect(readBuildInventory(path)).toBeNull();
      writeFileSync(path, JSON.stringify({ files: [1, 2] }));
      expect(readBuildInventory(path)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the vouched-for outputs round-trip with their directory and their sizes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-inventory-"));
    const path = join(dir, "build-output.json");
    try {
      await writeBuildInventory(
        ["client.js", "page-a1b2c3d4.js"],
        { dir: "public/assets", sizes: { "page-a1b2c3d4.js": 512 } },
        path,
      );
      expect(readBuildInventory(path)).toEqual(["client.js", "page-a1b2c3d4.js"]);
      const outputs = readBuildOutputs(path);
      // the directory travels with the list, or the server is back to
      // recognising an output by the shape of its path
      expect(outputs.dir).toBe("public/assets");
      expect([...outputs.sizes]).toEqual([["page-a1b2c3d4.js", 512]]);
      // the entry point is emitted by the same build and is emphatically not
      // content-addressed: being in `files` must never imply being vouched for
      expect(outputs.sizes.has("client.js")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("recordedOutputSizes measures the disk, and skips what is not there", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-sizes-"));
    try {
      writeFileSync(join(dir, "a-a1b2c3d4.js"), "12345");
      writeFileSync(join(dir, "a-a1b2c3d4.js.gz"), "123");
      // a precompressed sibling is measured under its own name, because it is
      // served under the same url and pinned by the same directive
      expect(
        recordedOutputSizes(dir.replaceAll("\\", "/"), [
          "a-a1b2c3d4.js",
          "a-a1b2c3d4.js.gz",
          "gone.js",
        ]),
      ).toEqual({ "a-a1b2c3d4.js": 5, "a-a1b2c3d4.js.gz": 3 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A recorded length of 0 would pin any empty file at that name - every empty
  // file matches it - so the length check would carry no information for
  // exactly the case where a truncated or half-written file is on disk. An
  // empty output that revalidates forever costs a 304 on nothing.
  test("an empty output is never vouched for, on the way in or the way out", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-empty-"));
    const path = join(dir, "build-output.json");
    try {
      writeFileSync(join(dir, "empty-a1b2c3d4.js"), "");
      expect(recordedOutputSizes(dir.replaceAll("\\", "/"), ["empty-a1b2c3d4.js"])).toEqual({});
      // and a manifest that names one anyway is not believed
      writeFileSync(path, JSON.stringify({ dir: "public/assets", hashed: { "e-a1b2c3d4.js": 0 } }));
      expect(readBuildOutputs(path).sizes.size).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // every one of these pins an asset for a year if it reads as "hashed", so
  // each degradation has to land on the empty set rather than on a guess
  test("a missing, old or malformed inventory vouches for nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-inventory-"));
    const path = join(dir, "build-output.json");
    const empty = () => {
      const out = readBuildOutputs(path);
      return out.dir === "" && out.sizes.size === 0;
    };
    try {
      expect(empty()).toBe(true); // no file at all
      for (const body of [
        "{not json",
        "",
        JSON.stringify({ files: ["page-a1b2c3d4.js"] }), // an older borgo
        JSON.stringify({ hashed: { "a.js": 1 } }), // no directory recorded
        JSON.stringify({ dir: "", hashed: { "a.js": 1 } }),
        JSON.stringify({ dir: "public/assets" }), // nothing vouched for
        JSON.stringify({ dir: "public/assets", hashed: ["a.js"] }), // wrong shape
        JSON.stringify({ dir: "public/assets", hashed: "a.js" }),
        JSON.stringify({ dir: 7, hashed: { "a.js": 1 } }),
        // sizes that are not sizes
        JSON.stringify({ dir: "public/assets", hashed: { "a.js": "1" } }),
        JSON.stringify({ dir: "public/assets", hashed: { "a.js": -1 } }),
        JSON.stringify({ dir: "public/assets", hashed: { "a.js": 1.5 } }),
        JSON.stringify({ dir: "public/assets", hashed: { "a.js": null } }),
        // names that are not names in that directory
        JSON.stringify({ dir: "public/assets", hashed: { "../../etc/passwd": 1 } }),
        JSON.stringify({ dir: "public/assets", hashed: { "sub/a.js": 1 } }),
        JSON.stringify({ dir: "public/assets", hashed: { "sub\\a.js": 1 } }),
        JSON.stringify({ dir: "public/assets", hashed: { "": 1 } }),
      ]) {
        writeFileSync(path, body);
        expect(`${body.slice(0, 60)} -> vouches for nothing`).toBe(
          `${body.slice(0, 60)} -> ${empty() ? "vouches for nothing" : "PINNED SOMETHING"}`,
        );
      }
      // a partly-junk map keeps only the entries that are actually usable
      writeFileSync(
        path,
        JSON.stringify({ dir: "public/assets", hashed: { "ok-a1b2c3d4.js": 9, "sub/x.js": 1, "b.js": "x" } }),
      );
      expect([...readBuildOutputs(path).sizes]).toEqual([["ok-a1b2c3d4.js", 9]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The distinction the old rule could not make. Bun reports a content hash for
// every artifact, and a dev build names its entry points "[name].[ext]" - so
// "has a hash" and "says its hash in its name" are different questions, and
// only the second one is a promise to a cache.
describe("nameCarriesHash", () => {
  test("a name is a promise only when it contains that file's own hash", () => {
    expect(nameCarriesHash("page-a1b2c3d4.js", "a1b2c3d4")).toBe(true);
    expect(nameCarriesHash("out/assets/logo-6nnjve26.png", "6nnjve26")).toBe(true);
    // a dev entry: bun computed a hash, the naming block kept it out of the
    // filename, and the url therefore promises nothing
    expect(nameCarriesHash("client.js", "7js0fvsn")).toBe(false);
    // a different build's hash is not this file's hash
    expect(nameCarriesHash("page-a1b2c3d4.js", "ffffffff")).toBe(false);
    expect(nameCarriesHash("client.js", null)).toBe(false);
    expect(nameCarriesHash("client.js", "")).toBe(false);
  });

  test("an eight-letter word is not a hash, however much it looks like one", () => {
    // the exact names measured on the wire under the old shape rule
    for (const word of ["stripe-checkout.js", "vendor-database.css", "hero-carousel.js"]) {
      expect(nameCarriesHash(word, null)).toBe(false);
    }
  });

  test("hashedOutputNames keeps only the names that carry their hash", () => {
    const outputs = [
      { path: "out/assets/client.js", hash: "7js0fvsn" }, // entry: hash not in name
      { path: "out/assets/page-a1b2c3d4.js", hash: "a1b2c3d4" },
      { path: "out/assets/logo-6nnjve26.png", hash: "6nnjve26" },
      { path: "out/assets/vendored.js", hash: null }, // not the bundler's
    ];
    expect(hashedOutputNames(outputs)).toEqual(["page-a1b2c3d4.js", "logo-6nnjve26.png"]);
  });

  // renameUnsafeChunks moves the files bun could not name, and the url a cache
  // asks about is the name on disk - so the rename has to be followed, or the
  // manifest names a file nobody can request
  test("hashedOutputNames follows a renamed chunk to where it landed", () => {
    const outputs = [{ path: "out/assets/[name]-p5d0n9ga.js", hash: "p5d0n9ga" }];
    const renamed = new Map([["out/assets/[name]-p5d0n9ga.js", "out/assets/chunk-p5d0n9ga.js"]]);
    expect(hashedOutputNames(outputs, (p) => renamed.get(p) ?? p)).toEqual(["chunk-p5d0n9ga.js"]);
  });

  // The wiring, end to end: a real build, and the file a running server will
  // actually read. Everything either side of this line is unit-tested, but the
  // line itself is what decides whether the entry bundle gets pinned for a
  // year - which is the exact defect this whole change exists to remove.
  //
  // It runs inside examples/tasks because a real bundle has to resolve react,
  // and skips where that app has no node_modules rather than failing there.
  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "a real build records every output it vouches for, entry included",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-build-inventory-"));
      const cwd = process.cwd();
      try {
        mkdirSync(join(dir, "pages"), { recursive: true });
        writeFileSync(join(dir, "pages/index.tsx"), "export default () => <h1>hi</h1>;\n");
        writeFileSync(join(dir, "pages/about.tsx"), "export default () => <p>about</p>;\n");
        process.chdir(dir);
        // a production build, because dev writes no precompressed siblings and
        // the siblings are half of what the manifest has to vouch for
        await buildAssets(false);

        const files = readBuildInventory()!;
        const outputs = readBuildOutputs();
        const entry = readAssetNames()["client.js"];
        expect(entry).toMatch(/^client-[a-z0-9]+\.js$/);
        expect(files).toContain(entry);
        // the point of the whole change: the entry's url names its bytes, so
        // it is vouched for like any chunk
        expect(outputs.sizes.has(entry!)).toBe(true);
        // and the name it used to keep is not on disk to be served stale
        expect(existsSync("public/assets/client.js")).toBe(false);
        expect(outputs.sizes.size).toBeGreaterThan(0);
        // the directory the server will match against, recorded by the build
        expect(outputs.dir).toBe("public/assets");
        // nothing is vouched for that the build did not emit, every recorded
        // length is the length actually on disk - measured after
        // renameUnsafeChunks rewrites imports, which changes byte counts - and
        // nothing empty is recorded at all
        for (const [name, size] of outputs.sizes) {
          // a precompressed sibling is vouched for under its own name; the file
          // it derives from is the one the build emitted
          expect(files).toContain(name.replace(/\.(gz|br)$/, ""));
          expect(statSync(join("public/assets", name)).size).toBe(size);
          expect(size).toBeGreaterThan(0);
        }

        // the precompressed siblings are measured too: they go out under the
        // same url and the same directive, so each is vouched for by name
        const siblings = [...outputs.sizes.keys()].filter((n) => /\.(gz|br)$/.test(n));
        expect(siblings.length).toBeGreaterThan(0);
        for (const sibling of siblings) {
          expect(outputs.sizes.has(sibling.replace(/\.(gz|br)$/, ""))).toBe(true);
        }

        // the payoff, stated where a server would ask it
        const index = buildAssetIndex("public", undefined, outputs);
        expect(index.get(`/assets/${entry}`)!.identity.pinnedSize).toBe(
          outputs.sizes.get(entry!)!,
        );
        const chunk = [...index].find(([url]) => outputs.sizes.has(url.split("/").pop()!))!;
        expect(chunk[1].identity.pinnedSize).toBe(
          outputs.sizes.get(chunk[0].split("/").pop()!) ?? null,
        );
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  // Against the real bundler, under borgo's own naming block. This is the seam
  // the whole policy rests on: if bun changes how it names chunks or stops
  // hashing imported assets, the manifest silently narrows and every asset
  // quietly loses its year - the failure direction assetCacheControl documents.
  // No react here on purpose, so it runs anywhere a tmpdir does.
  test("bun's own output classifies the way the manifest assumes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-naming-"));
    try {
      writeFileSync(join(dir, "logo.png"), "PNG bytes, not really");
      writeFileSync(join(dir, "inter.woff2"), "WOFF2 bytes, not really");
      writeFileSync(join(dir, "lazy.ts"), "export const lazy = () => 'split out';\n");
      writeFileSync(
        join(dir, "client.ts"),
        [
          "import logo from './logo.png';",
          "import font from './inter.woff2';",
          "export const boot = async () => [logo, font, (await import('./lazy')).lazy()];",
        ].join("\n"),
      );

      const result = await Bun.build({
        entrypoints: [join(dir, "client.ts")],
        outdir: join(dir, "out"),
        splitting: true,
        // the same block a production buildAssets uses: everything it emits is
        // named by content, entry included
        naming: { entry: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]" },
        throw: false,
      });
      expect(result.success).toBe(true);

      const classified = result.outputs.map((o) => ({
        file: basename(o.path),
        kind: o.kind,
        hashed: nameCarriesHash(o.path, o.hash),
      }));
      const of = (kind: string) => classified.filter((c) => c.kind === kind);

      // the exact list buildAssets records, against real bundler output: every
      // artifact, with nothing left over
      const recorded = hashedOutputNames(result.outputs);
      expect(recorded.sort()).toEqual(classified.filter((c) => c.hashed).map((c) => c.file).sort());
      expect(recorded.length).toBe(result.outputs.length);

      // the entry: bun puts the hash it computed into the name, and the name
      // is what a cache is asked to trust
      const entry = of("entry-point");
      expect(entry.map((e) => e.file)).toEqual([expect.stringMatching(/^client-[a-z0-9]+\.js$/)]);
      expect(entry.every((e) => e.hashed)).toBe(true);
      expect(entryOutputNames(entry.map((e) => e.file))["client.js"]).toBe(entry[0].file);

      // the split chunk, and the imported image and font - the last two are
      // exactly what the old js/css rule refused to cache
      expect(of("chunk").length).toBeGreaterThan(0);
      expect(of("chunk").every((c) => c.hashed)).toBe(true);
      const assets = of("asset");
      expect(assets.map((a) => a.file.replace(/-[^.]+\./, ".")).sort()).toEqual([
        "inter.woff2",
        "logo.png",
      ]);
      expect(assets.every((a) => a.hashed)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

// The outcome, off the wire, on both paths a borgo server can answer an asset
// on: the boot-time index and the live lookup. Everything above proves a name
// was recorded; this proves the browser is told that name and that the url it
// is told is the one that carries the year.
describe("a served production build", () => {
  const IMMUTABLE = "public, max-age=31536000, immutable";
  // the scaffolded shell, unedited, because the whole design is that an app
  // author never types a hash into their html
  const TEMPLATE_SHELL = join(import.meta.dir, "../../create-borgo/templates/base/index.html");

  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "hands the browser the emitted names, and those urls are pinned for a year",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-served-build-"));
      const cwd = process.cwd();
      const running: Array<() => void> = [];
      try {
        mkdirSync(join(dir, "pages"), { recursive: true });
        mkdirSync(join(dir, "public"), { recursive: true });
        writeFileSync(join(dir, "index.html"), readFileSync(TEMPLATE_SHELL, "utf8"));
        writeFileSync(join(dir, "style.scss"), "body { color: rebeccapurple; }\n");
        writeFileSync(join(dir, "pages/index.tsx"), "export default () => <h1>one</h1>;\n");
        writeFileSync(join(dir, "public/sw.js"), serviceWorker());
        process.chdir(dir);

        // what `borgo start` does at boot, and nothing more: read the build's
        // record, resolve the shell once against it, index public/ once
        const boot = () => {
          const outputs = readBuildOutputs();
          const names = readAssetNames();
          const parts = prepareShell(readFileSync("index.html", "utf8"), false, names);
          const doc = parts.start + parts.endProps[0] + parts.endProps[1];
          const index = buildAssetIndex("public", undefined, outputs);
          const answer = (mode: string) => async (req: Request) => {
            const path = new URL(req.url).pathname;
            if (path === "/") return new Response(doc, { headers: { "Content-Type": "text/html" } });
            if (mode === "indexed") {
              const info = findAsset(index, path);
              return info ? serveIndexed(req, info) : new Response("no such asset", { status: 404 });
            }
            const file = "public" + path;
            const asset = Bun.file(file);
            return (await asset.exists())
              ? serveAsset(req, file, asset, { dev: false, outputs })
              : new Response("no such asset", { status: 404 });
          };
          const servers = ["indexed", "live"].map((mode) => {
            const server = Bun.serve({ port: 0, fetch: answer(mode) });
            running.push(() => server.stop(true));
            return { mode, base: `http://localhost:${server.port}` };
          });
          return { names, servers };
        };

        const built = await buildAssets(false);
        const one = boot();
        const entry = one.names["client.js"]!;
        const style = one.names["style.css"]!;
        expect(entry).toMatch(/^client-[a-z0-9]+\.js$/);
        expect(style).toMatch(/^style-[a-z0-9]+\.css$/);
        // the artifact bun called the entry point, not a name that looks like
        // one: splitting also emits a shared chunk named client-<hash>.js, and
        // a document pointed at that one would carry every cache header this
        // test asserts and hydrate nothing
        expect(built.assets.filter((a) => a.kind === "entry-point").map((a) => basename(a.path))).toEqual([
          entry,
        ]);
        // the app's own html still says what it always said
        expect(readFileSync("index.html", "utf8")).toContain('src="/assets/client.js"');

        for (const { mode, base } of one.servers) {
          const html = await (await fetch(`${base}/`)).text();
          const refs = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
          expect(refs).toContain(`/assets/${entry}`);
          expect(refs).toContain(`/assets/${style}`);
          // every asset url in the document, answered by the server that sent it
          for (const url of refs) {
            const res = await fetch(base + url);
            expect(`${mode} ${url}: ${res.status} ${res.headers.get("Cache-Control")}`).toBe(
              `${mode} ${url}: 200 ${IMMUTABLE}`,
            );
          }
        }

        // the worker's precache: every url listed exists, because cache.addAll
        // rejects as a whole and a worker that cannot install never replaces
        // the one already holding the previous deploy
        const precache = JSON.parse(readFileSync("public/assets/precache.json", "utf8"));
        expect(precache.assets).toContain(`/assets/${entry}`);
        expect(precache.assets).toContain(`/assets/${style}`);
        for (const url of precache.assets) {
          expect(`${url} exists: ${existsSync("public" + url)}`).toBe(`${url} exists: true`);
        }
        // in the build output, and the file of public/, which is tracked, as it was
        expect(readFileSync("public/sw.js", "utf8")).toBe(serviceWorker());
        expect(readFileSync(".borgo/public/sw.js", "utf8")).toContain(
          `const BUILD = ${JSON.stringify(precache.stamp)};`,
        );

        for (const stop of running.splice(0)) stop();
        writeFileSync(join(dir, "pages/index.tsx"), "export default () => <h1>two</h1>;\n");
        writeFileSync(join(dir, "style.scss"), "body { color: seagreen; }\n");
        await buildAssets(false);
        const two = boot();
        expect(two.names["client.js"]).not.toBe(entry);
        expect(two.names["style.css"]).not.toBe(style);

        for (const { mode, base } of two.servers) {
          const html = await (await fetch(`${base}/`)).text();
          expect(`${mode}: ${html.includes(`/assets/${two.names["client.js"]}`)}`).toBe(
            `${mode}: true`,
          );
          expect(html).not.toContain(`/assets/${entry}`);
          expect(html).not.toContain(`/assets/${style}`);
          for (const url of [`/assets/${two.names["client.js"]}`, `/assets/${two.names["style.css"]}`]) {
            const res = await fetch(base + url);
            expect(`${mode} ${url}: ${res.status} ${res.headers.get("Cache-Control")}`).toBe(
              `${mode} ${url}: 200 ${IMMUTABLE}`,
            );
          }
          // the year is only safe because the previous url left with its bytes
          expect(`${mode}: ${(await fetch(`${base}/assets/${entry}`)).status}`).toBe(`${mode}: 404`);
        }

        const restamped = JSON.parse(readFileSync("public/assets/precache.json", "utf8"));
        expect(restamped.stamp).not.toBe(precache.stamp);
        expect(readFileSync(".borgo/public/sw.js", "utf8")).toContain(`const BUILD = ${JSON.stringify(restamped.stamp)};`);
        for (const url of restamped.assets) {
          expect(`${url} exists: ${existsSync("public" + url)}`).toBe(`${url} exists: true`);
        }

        // a partial deploy: .borgo/ from this build, public/assets/ missing one
        // of the files it names. Nothing about that url can be repaired at
        // request time, so the server must refuse to boot on the record alone
        for (const stop of running.splice(0)) stop();
        rmSync(join("public/assets", two.names["style.css"]!));
        expect(missingBuiltAssets()).toEqual([two.names["style.css"]!]);
        await buildAssets(false); // which is what serve() does when it reports one
        expect(missingBuiltAssets()).toEqual([]);
        for (const { mode, base } of boot().servers) {
          const html = await (await fetch(`${base}/`)).text();
          const refs = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
          expect(refs.length).toBeGreaterThan(1);
          for (const url of refs) {
            const res = await fetch(base + url);
            expect(`${mode} ${url}: ${res.status}`).toBe(`${mode} ${url}: 200`);
          }
        }
      } finally {
        for (const stop of running) stop();
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  // dev names the entry once and keeps it, because the dev server resolves the
  // shell at boot and rebuilds behind it all day. The production build that
  // follows must take that name away with it, which is also the upgrade from
  // any borgo that never hashed an entry at all.
  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "a dev build keeps the plain names, and the next production build removes them",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-dev-names-"));
      const cwd = process.cwd();
      try {
        mkdirSync(join(dir, "pages"), { recursive: true });
        writeFileSync(join(dir, "style.scss"), "body { color: rebeccapurple; }\n");
        writeFileSync(join(dir, "pages/index.tsx"), "export default () => <h1>one</h1>;\n");
        process.chdir(dir);

        await buildAssets(true);
        expect(readAssetNames()).toMatchObject({ "client.js": "client.js", "style.css": "style.css" });
        expect(existsSync("public/assets/client.js")).toBe(true);

        await buildAssets(false);
        expect(readAssetNames()["client.js"]).toMatch(/^client-[a-z0-9]+\.js$/);
        for (const stale of ["public/assets/client.js", "public/assets/style.css"]) {
          expect(`${stale} left behind: ${existsSync(stale)}`).toBe(`${stale} left behind: false`);
        }
        // a build that wrote everything it promised takes its mark with it, or
        // every boot after it would rebuild a tree that is perfectly good
        expect(buildLeftUnfinished()).toBe(false);
        expect(buildReasons()).toEqual([]);
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

describe("the names a document is written against", () => {
  test("entryOutputNames reads the emitted filename, hashed or not", () => {
    expect(
      entryOutputNames(["client-6j5pq722.js", "islands-client-p5d0n9ga.js", "page-a1b2c3d4.js"]),
    ).toEqual({ "client.js": "client-6j5pq722.js", "islands-client.js": "islands-client-p5d0n9ga.js" });
    // a dev build, where the entries keep their plain names
    expect(entryOutputNames(["client.js", "islands-client.js"])).toEqual({
      "client.js": "client.js",
      "islands-client.js": "islands-client.js",
    });
    // the islands entry is not the client entry with a prefix
    expect(entryOutputNames(["islands-client-abc12345.js"])["client.js"]).toBeUndefined();
  });

  // every degradation here must land on the name the document already carries:
  // that url revalidates and works, where a guessed one is a blank page
  test("a missing, old or malformed record resolves to no name at all", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-names-"));
    const path = join(dir, "build-output.json");
    try {
      expect(readAssetNames(path)).toEqual({});
      for (const body of [
        "{not json",
        "",
        JSON.stringify({ files: ["client.js"] }), // an older borgo, no entries
        JSON.stringify({ entries: ["client.js"] }),
        JSON.stringify({ entries: { "client.js": 7 } }),
        JSON.stringify({ entries: { "client.js": "" } }),
        // a name that describes some other file is not a name in this directory
        JSON.stringify({ entries: { "client.js": "../../etc/passwd" } }),
        JSON.stringify({ entries: { "client.js": "sub\\client.js" } }),
        // only the urls a shell can hold are honoured
        JSON.stringify({ entries: { "vendor.js": "vendor-a1b2c3d4.js" } }),
      ]) {
        writeFileSync(path, body);
        expect(`${body.slice(0, 45)} -> ${JSON.stringify(readAssetNames(path))}`).toBe(
          `${body.slice(0, 45)} -> {}`,
        );
      }
      writeFileSync(path, JSON.stringify({ entries: { "client.js": "client-6j5pq722.js", "sw.js": "x" } }));
      expect(readAssetNames(path)).toEqual({ "client.js": "client-6j5pq722.js" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // `.borgo/` from one build beside a public/assets/ from another - a partial
  // deploy, a COPY that missed the css - is a record naming files that are not
  // there. Checking only the entry boots a healthy-looking server that serves
  // an unstyled page, or a page with no islands, until someone rebuilds by hand.
  test("every recorded name is checked on disk, not just the entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-present-"));
    const cwd = process.cwd();
    try {
      mkdirSync(join(dir, "public/assets"), { recursive: true });
      process.chdir(dir);
      const names = {
        "client.js": "client-6j5pq722.js",
        "islands-client.js": "islands-client-p5d0n9ga.js",
        "style.css": "style-9f3a1c07.css",
      };
      for (const name of Object.values(names)) writeFileSync(`public/assets/${name}`, "x");
      expect(missingBuiltAssets(names)).toEqual([]);

      for (const gone of Object.values(names)) {
        rmSync(`public/assets/${gone}`);
        expect(missingBuiltAssets(names)).toEqual([gone]);
        writeFileSync(`public/assets/${gone}`, "x");
      }

      // no record at all: the plain entry name stands in, so an app upgrading
      // from a borgo that hashed nothing still has its build recognised
      expect(missingBuiltAssets({})).toEqual(["client.js"]);
      writeFileSync("public/assets/client.js", "x");
      expect(missingBuiltAssets({})).toEqual([]);

      // and the decision the server actually makes on it
      mkdirSync(".borgo", { recursive: true });
      expect(needsBuild(false, names)).toBe(true); // no route manifest yet
      writeFileSync(".borgo/routes.gen.tsx", "");
      expect(needsBuild(false, names)).toBe(false);
      expect(needsBuild(true, names)).toBe(true); // dev always rebuilds
      rmSync(`public/assets/${names["style.css"]}`);
      expect(needsBuild(false, names)).toBe(true);
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // existsSync answers a question nobody asked. Measured on a real tree before
  // this looked at anything but the path: an entry truncated to zero bytes
  // booted silently and answered /assets/client-<hash>.js with 204 and an empty
  // body - a success, to every cache and every log - and the page never
  // hydrated. A directory in its place booted silently and 404'd. A chunk the
  // record names, deleted, booted silently: the check only ever looked at the
  // three logical names, and the entry imports the other fourteen.
  describe("a recorded name is checked as a file, not as a path", () => {
    const ENTRY = "client-6j5pq722.js";
    const CHUNK = "page-a1b2c3d4.js";
    const STYLE = "style-9f3a1c07.css";
    const names = { "client.js": ENTRY, "style.css": STYLE };
    const inventory = [ENTRY, CHUNK, STYLE];

    const withTree = (fn: (dir: string, check: () => string[]) => void) => () => {
      const dir = mkdtempSync(join(tmpdir(), "borgo-usable-"));
      try {
        // the entry's length as the build recorded it; the chunk and the
        // stylesheet are on the record's `files` list but not vouched for
        const outputs = { dir, sizes: new Map([[ENTRY, 11]]) };
        writeFileSync(join(dir, ENTRY), "console.log");
        writeFileSync(join(dir, CHUNK), "export{}");
        writeFileSync(join(dir, STYLE), "body{}");
        fn(dir, () =>
          unusableBuiltAssets(names, inventory, outputs, dir).map((p) => `${p.name} ${p.why}`),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test(
      "an intact tree is usable",
      withTree((_dir, check) => {
        expect(check()).toEqual([]);
      }),
    );

    test(
      "an entry truncated to nothing is not a build, it is a 204",
      withTree((dir, check) => {
        writeFileSync(join(dir, ENTRY), "");
        expect(check()).toEqual([`${ENTRY} is empty`]);
      }),
    );

    test(
      "a directory standing where the entry should be",
      withTree((dir, check) => {
        rmSync(join(dir, ENTRY));
        mkdirSync(join(dir, ENTRY));
        expect(check()).toEqual([`${ENTRY} is not a file`]);
      }),
    );

    test(
      "a chunk the record names, which is not one of the three logical names",
      withTree((dir, check) => {
        rmSync(join(dir, CHUNK));
        expect(check()).toEqual([`${CHUNK} is missing`]);
      }),
    );

    test(
      "a file that is not the length the build recorded",
      withTree((dir, check) => {
        writeFileSync(join(dir, ENTRY), "cut");
        expect(check()).toEqual([`${ENTRY} is 3 bytes where the build recorded 11`]);
      }),
    );

    // and the one empty file that is not a symptom: a style.scss holding
    // nothing but variables compiles to zero bytes, and a boot that rebuilt for
    // that would rebuild on every boot forever, for a file that is exactly what
    // it was written to be. It is condemned only when the record vouches for a
    // length it no longer has.
    test(
      "an empty stylesheet nothing vouched for is left alone",
      withTree((dir, check) => {
        writeFileSync(join(dir, STYLE), "");
        expect(check()).toEqual([]);
      }),
    );

    test("but an empty one the build measured is not", () => {
      const dir = mkdtempSync(join(tmpdir(), "borgo-usable-css-"));
      try {
        writeFileSync(join(dir, ENTRY), "console.log");
        writeFileSync(join(dir, STYLE), "");
        const outputs = { dir, sizes: new Map([[STYLE, 6]]) };
        expect(unusableBuiltAssets(names, [ENTRY, STYLE], outputs, dir)).toEqual([
          { name: STYLE, why: "is empty" },
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // and the decision a boot makes on all of it
    test("a chunk missing from a real record is a reason to build", () => {
      const dir = mkdtempSync(join(tmpdir(), "borgo-usable-boot-"));
      const cwd = process.cwd();
      try {
        mkdirSync(join(dir, "public/assets"), { recursive: true });
        mkdirSync(join(dir, ".borgo"), { recursive: true });
        process.chdir(dir);
        for (const name of inventory) writeFileSync(`public/assets/${name}`, "x");
        writeFileSync(".borgo/routes.gen.tsx", "");
        writeFileSync(
          ".borgo/build-output.json",
          JSON.stringify({ files: inventory, dir: "public/assets", hashed: {}, entries: names }) + "\n",
        );
        expect(needsBuild(false)).toBe(false);

        rmSync(`public/assets/${CHUNK}`);
        expect(needsBuild(false)).toBe(true);
        expect(buildReasons()).toEqual([`in public/assets, ${CHUNK} is missing`]);
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("emittedStylesheet", () => {
    const fixture = (fn: (dir: string) => Promise<void> | void) => async () => {
      const dir = mkdtempSync(join(tmpdir(), "borgo-stylesheet-"));
      try {
        await fn(dir.replaceAll("\\", "/"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test(
      "production names it after its bytes, and moves the name when they move",
      fixture(async (dir) => {
        writeFileSync(join(dir, "style.css"), "body{color:red}");
        const first = (await emittedStylesheet(false, undefined, dir))!;
        expect(first).toMatch(/^style-[a-z0-9]{8}\.css$/);
        // renamed, not copied: two files with the same bytes under different
        // names is the state where the sweep deletes the one in use
        expect(existsSync(join(dir, "style.css"))).toBe(false);
        expect(readFileSync(join(dir, first), "utf8")).toBe("body{color:red}");

        // the same bytes recompiled keep the same url, so a redeploy that did
        // not touch the css does not throw away a year of caching
        writeFileSync(join(dir, "style.css"), "body{color:red}");
        expect(await emittedStylesheet(false, first, dir)).toBe(first);

        writeFileSync(join(dir, "style.css"), "body{color:blue}");
        expect(await emittedStylesheet(false, first, dir)).not.toBe(first);
      }),
    );

    test(
      "a build that compiled no css keeps the name the last one emitted",
      fixture(async (dir) => {
        writeFileSync(join(dir, "style-a1b2c3d4.css"), "body{}");
        expect(await emittedStylesheet(false, "style-a1b2c3d4.css", dir)).toBe("style-a1b2c3d4.css");
        // and one whose recorded file is gone reports no stylesheet rather
        // than a name nothing can answer
        expect(await emittedStylesheet(false, "style-deadbeef.css", dir)).toBeNull();
        expect(await emittedStylesheet(false, undefined, dir)).toBeNull();
      }),
    );

    test(
      "dev leaves the plain name, because the shell is resolved once at boot",
      fixture(async (dir) => {
        writeFileSync(join(dir, "style.css"), "body{color:red}");
        expect(await emittedStylesheet(true, undefined, dir)).toBe("style.css");
        expect(existsSync(join(dir, "style.css"))).toBe(true);
      }),
    );
  });
});

describe("sweepBuildOutput", () => {
  test("clears the recorded build and leaves the app's files where they were", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-sweep-"));
    try {
      const mine = [
        "analytics.js",
        "widget.js",
        "vendor.min.js",
        "logo.svg",
        "data.json",
        "style.css",
        // the one the shape-matching sweep took with it
        "analytics-9f8e7d6c.js",
      ];
      const theirs = [
        "client.js",
        "client.js.gz",
        "client.js.br",
        "islands-client.js",
        "page-abc12345.js",
        "page-abc12345.js.gz",
        "precache.json",
        "style.css.gz",
        "style.css.br",
      ];
      for (const f of [...mine, ...theirs]) writeFileSync(join(dir, f), "x");

      const removed = sweepBuildOutput(dir, ["page-abc12345.js"]);

      expect(removed.sort()).toEqual([...theirs].sort());
      for (const f of theirs) expect(existsSync(join(dir, f))).toBe(false);
      // the whole point: a file the app put here survives the next build,
      // whatever its name happens to look like
      for (const f of mine) expect(existsSync(join(dir, f))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no inventory sweeps only the names borgo always writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-sweep-legacy-"));
    try {
      for (const f of ["client.js", "page-abc12345.js", "analytics-9f8e7d6c.js"]) {
        writeFileSync(join(dir, f), "x");
      }
      expect(sweepBuildOutput(dir, null)).toEqual(["client.js"]);
      // an unidentifiable chunk is dead weight; a deleted app file is not
      // recoverable, and public/assets is gitignored by every template
      expect(existsSync(join(dir, "analytics-9f8e7d6c.js"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a directory that does not exist yet is not an error", () => {
    expect(sweepBuildOutput(join(tmpdir(), "borgo-no-such-dir-" + Date.now()), [])).toEqual([]);
  });

  // A build that compiles no css keeps the stylesheet the last one emitted, so
  // that name is on the previous inventory *and* in use by the document this
  // build is about to serve. Swept, it is a page with no styles until someone
  // rebuilds - the same shape as the precache pointing at a name that is gone.
  test("an output this build reused is kept, though the last build recorded it", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-sweep-reuse-"));
    try {
      for (const f of ["style-a1b2c3d4.css", "style-a1b2c3d4.css.gz", "client-old00000.js"]) {
        writeFileSync(join(dir, f), "x");
      }
      const previous = ["style-a1b2c3d4.css", "client-old00000.js"];
      const removed = sweepBuildOutput(dir, previous, ["client-new00000.js", "style-a1b2c3d4.css"]);
      // the precompressed sibling goes, as every sibling does - precompression
      // runs after the sweep and writes it again
      expect(removed.sort()).toEqual(["client-old00000.js", "style-a1b2c3d4.css.gz"]);
      expect(existsSync(join(dir, "style-a1b2c3d4.css"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("compileCss", () => {
  const originalCwd = process.cwd();

  // compileCss returned early when style.scss was gone, so the css it emitted
  // for the previous build stayed in public/assets: still served, still
  // recompressed, still listed in precache.json, forever. Same on a rename,
  // and same on the scss -> tailwind switch.
  test("a deleted stylesheet takes its output and precompressed siblings with it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-css-"));
    process.chdir(dir);
    try {
      mkdirSync(join(dir, "public/assets"), { recursive: true });
      mkdirSync(join(dir, ".borgo"), { recursive: true });
      for (const f of ["style.css", "style.css.gz", "style.css.br"]) {
        writeFileSync(join(dir, "public/assets", f), "body{color:red}");
      }
      // an app file in the same directory is not compileCss's to remove
      writeFileSync(join(dir, "public/assets", "analytics.js"), "// mine");
      // and the record of the build that emitted the stylesheet, which is what
      // makes it borgo's to drop rather than a file of somebody else's
      writeFileSync(
        join(dir, ".borgo/build-output.json"),
        JSON.stringify({ files: ["client.js", "style.css"] }) + "\n",
      );

      expect(existsSync(join(dir, "public/assets/style.css"))).toBe(true);
      await compileCss(false); // no style.scss here: the source is gone

      for (const f of ["style.css", "style.css.gz", "style.css.br"]) {
        expect(existsSync(join(dir, "public/assets", f))).toBe(false);
      }
      expect(existsSync(join(dir, "public/assets/analytics.js"))).toBe(true);
    } finally {
      process.chdir(originalCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // the other half of the same rule, and the reason the fixture above needs a
  // record at all: public/assets is gitignored by every template, so a
  // stylesheet borgo cannot prove it wrote is one nothing can restore. The
  // sweep settled this question the same way for chunks - with no record, the
  // file stays - and this used to be the one deletion that ignored it, silently
  // and on exit 0.
  test("a stylesheet no build of borgo's recorded is not compileCss's to delete", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-css-unowned-"));
    process.chdir(dir);
    try {
      mkdirSync(join(dir, "public/assets"), { recursive: true });
      // no .borgo/build-output.json at all: an older borgo, a copy step, a
      // hand-placed file - nothing here says this was borgo's output
      for (const f of ["style.css", "style.css.gz"]) {
        writeFileSync(join(dir, "public/assets", f), "body{color:red}");
      }

      expect(await compileCss(false)).toBe(false);

      for (const f of ["style.css", "style.css.gz"]) {
        expect(`${f} kept: ${existsSync(join(dir, "public/assets", f))}`).toBe(`${f} kept: true`);
      }
      expect(readFileSync(join(dir, "public/assets/style.css"), "utf8")).toBe("body{color:red}");
    } finally {
      process.chdir(originalCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // and a build that did not write it does not get to rename it into its own
  // output either: adopting the file is the next build's licence to sweep it
  test("a stylesheet this build did not compile is not renamed into its output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-css-adopt-"));
    try {
      writeFileSync(join(dir, "style.css"), "body{color:red}");
      expect(await emittedStylesheet(false, undefined, dir, false)).toBeNull();
      expect(existsSync(join(dir, "style.css"))).toBe(true);
      // the build that did compile it names it after its bytes, as before
      expect(await emittedStylesheet(false, undefined, dir, true)).toMatch(/^style-[a-z0-9]{8}\.css$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // 2.0: the stylesheet decides. In 1.x Tailwind was a flag, --tailwind, that
  // had to be repeated on dev, build, start and export: a command without it
  // left the last build's stylesheet in place with a warning, or failed on a
  // clean clone. The app's style.css says what it is in its first import, and
  // that is what every command reads.
  const inApp = async (files: Record<string, string>, run: () => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-css-decides-"));
    process.chdir(dir);
    const hadFlag = process.env.BORGO_TAILWIND;
    delete process.env.BORGO_TAILWIND;
    try {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
      mkdirSync(join(dir, "public/assets"), { recursive: true });
      await run();
    } finally {
      if (hadFlag === undefined) delete process.env.BORGO_TAILWIND;
      else process.env.BORGO_TAILWIND = hadFlag;
      process.chdir(originalCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // (packages) Tailwind is the first package: packages.ts lists it, and its
  // `style` is what compiles the stylesheet
  const src = (name: string) => JSON.stringify(pathToFileURL(join(import.meta.dir, "..", "src", name)).href);
  const packagesTs = (list: string) =>
    `import { definePackage, definePackages } from ${src("index.ts")};\nimport tailwind from ${src("tailwind.ts")};\nexport default definePackages([${list}]);\n`;

  test("a style.css whose first import is tailwindcss is compiled by the tailwind package, with no flag", async () => {
    await inApp({ "style.css": '@import "tailwindcss";\n', "packages.ts": packagesTs("tailwind()") }, async () => {
      // nothing is installed in this folder, so the Tailwind path is known to
      // have been taken by what it asks for - and not by "re-run with --tailwind"
      await expect(compileCss(false)).rejects.toThrow("@tailwindcss/postcss");
      await expect(compileCss(false)).rejects.toThrow("package tailwind: style failed on style.css");
      await expect(compileCss(false)).rejects.toThrow("BORGO_E9007");
      await expect(compileCss(false)).rejects.not.toThrow("--tailwind");
    });
  });

  test("a Tailwind stylesheet with no tailwind package in packages.ts is refused, with the file to write", async () => {
    await inApp({ "style.css": '@import "tailwindcss";\n' }, async () => {
      await expect(compileCss(false)).rejects.toThrow("BORGO_E9015");
      await expect(compileCss(false)).rejects.toThrow('import tailwind from "borgo-framework/tailwind"');
    });
    await inApp({ "style.css": '@import "tailwindcss";\n', "packages.ts": packagesTs("") }, async () => {
      await expect(compileCss(false)).rejects.toThrow("BORGO_E9015");
    });
  });

  test("the stylesheet goes through every package's style, in list order", async () => {
    const upper = `definePackage({ name: "first", borgo: "*", style: (css, ctx) => css + "/* first " + ctx.file + " " + ctx.dev + " */" })`;
    const second = `definePackage({ name: "second", borgo: "*", style: async (css) => css + "/* second */" })`;
    await inApp({ "style.scss": "body{color:red}", "packages.ts": packagesTs(`${upper}, ${second}`) }, async () => {
      expect(await compileCss(false)).toBe(true);
      expect(readFileSync("public/assets/style.css", "utf8")).toBe("body{color:red}/* first style.scss false *//* second */");
    });
    // a plain style.css is another package's to compile, once one is listed
    await inApp({ "style.css": "a{b:c}", "packages.ts": packagesTs(second) }, async () => {
      expect(await compileCss(true)).toBe(true);
      expect(readFileSync("public/assets/style.css", "utf8")).toBe("a{b:c}/* second */");
    });
    await inApp({ "style.css": "a{b:c}", "packages.ts": packagesTs(`definePackage({ name: "bad", borgo: "*", style: () => 1 })`) }, async () => {
      await expect(compileCss(true)).rejects.toThrow("style returns the stylesheet, as a string");
    });
  });

  test("the first import is read past comments, @charset and a layer order", () => {
    const first = (css: string) => importsTailwind(css);
    expect(first('@import "tailwindcss";')).toBe(true);
    expect(first("@import 'tailwindcss';")).toBe(true);
    expect(first('/* the look */\n@charset "utf-8";\n@layer theme, base, components, utilities;\n@import "tailwindcss" source(none);')).toBe(true);
    expect(first('@import "tailwindcss/theme.css" layer(theme);\n@import "tailwindcss/utilities.css" layer(utilities);')).toBe(true);
    expect(first('@import url("tailwindcss");')).toBe(true);
    expect(first("\ufeff@import 'tailwindcss' prefix(tw);")).toBe(true);
    // not Tailwind: another import first, a package with a longer name, no import at all
    expect(first('@import "./fonts.css";\n@import "tailwindcss";')).toBe(false);
    expect(first('@import "tailwindcss-animate";')).toBe(false);
    expect(first("body { color: red }")).toBe(false);
    expect(first('/* @import "tailwindcss"; */ body { color: red }')).toBe(false);
    expect(first('body::after { content: \'@import "tailwindcss"\' }')).toBe(false);
    expect(first("")).toBe(false);
  });

  test("the pipeline is the stylesheet's: sass, tailwind, or none", async () => {
    await inApp({ "style.scss": "body{color:red}" }, async () => {
      expect(stylesheetPipeline()).toEqual({ kind: "sass" });
    });
    await inApp({ "style.css": '@import "tailwindcss";' }, async () => {
      expect(stylesheetPipeline()).toEqual({ kind: "tailwind" });
    });
    await inApp({}, async () => {
      expect(stylesheetPipeline()).toEqual({ kind: "none" });
    });
    // a plain style.css beside a style.scss: sass, as in 1.x, and said by compileCss
    await inApp({ "style.scss": "body{color:red}", "style.css": "body{color:blue}" }, async () => {
      expect(stylesheetPipeline()).toEqual({ kind: "sass" });
    });
  });

  // in 1.x the flag chose between them; now nothing can, and guessing would
  // change the look of an app without a word
  test("a style.scss beside a Tailwind style.css is refused, naming both", async () => {
    await inApp({ "style.scss": "body{color:red}", "style.css": '@import "tailwindcss";' }, async () => {
      const refusal = stylesheetPipeline();
      expect(refusal.kind).toBe("refused");
      await expect(compileCss(false)).rejects.toThrow("style.scss");
      await expect(compileCss(false)).rejects.toThrow("style.css");
      await expect(compileCss(false)).rejects.toThrow("delete the one");
      expect(existsSync("public/assets/style.css")).toBe(false);
    });
  });

  // with --tailwind, 1.x ran any style.css through Tailwind's postcss plugin.
  // One that does not begin with the import is no longer Tailwind's, and a
  // stylesheet that silently stopped being compiled is what this rule ends
  test("a style.css that does not begin with the tailwindcss import is refused, with the two ways out", async () => {
    await inApp({ "style.css": '@import "./fonts.css";\n@import "tailwindcss";\n' }, async () => {
      await expect(compileCss(false)).rejects.toThrow('@import "tailwindcss";');
      await expect(compileCss(false)).rejects.toThrow("first import");
      await expect(compileCss(false)).rejects.toThrow("style.scss");
    });
  });

  test("BORGO_TAILWIND no longer decides anything", async () => {
    await inApp({ "style.scss": "body{color:red}" }, async () => {
      process.env.BORGO_TAILWIND = "1";
      // 1.x: "--tailwind expects a style.css entry"
      expect(await compileCss(false)).toBe(true);
      expect(readFileSync("public/assets/style.css", "utf8")).toContain("color:red");
    });
  });

  test("--tailwind is still taken, and says once that it does nothing", () => {
    expect(tailwindFlagNotice(["bun", "borgo", "build", "--tailwind"])).toContain("--tailwind");
    expect(tailwindFlagNotice(["bun", "borgo", "build", "--tailwind"])).toContain('@import "tailwindcss"');
    expect(tailwindFlagNotice(["bun", "borgo", "build", "--tailwind"])).toContain("remove it");
    expect(tailwindFlagNotice(["bun", "borgo", "build", "--tailwind"])!.split("\n")).toHaveLength(1);
    expect(tailwindFlagNotice(["bun", "borgo", "build"])).toBeNull();
  });

  test("cssSource names the entry the app actually has", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-css-source-"));
    try {
      expect(cssSource(dir)).toBeNull();
      writeFileSync(join(dir, "style.css"), "");
      expect(cssSource(dir)).toBe("css");
      writeFileSync(join(dir, "style.scss"), "");
      expect(cssSource(dir)).toBe("scss");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a stylesheet that still exists is compiled, not dropped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-css-live-"));
    process.chdir(dir);
    try {
      // scss a copy would not survive: a variable to substitute and a nested
      // rule to flatten, neither of which is valid css
      writeFileSync(join(dir, "style.scss"), "$brand: #cc3333;\nbody { color: $brand; a { color: $brand; } }\n");
      await compileCss(true);
      const css = readFileSync(join(dir, "public/assets/style.css"), "utf8");
      expect(css).toContain("body a");
      expect(css).toContain("#cc3333");
      expect(css).not.toContain("$brand");
    } finally {
      process.chdir(originalCwd);
      rmSync(dir, { recursive: true, force: true });
    }
    // the only test that reaches sass: importing sass-embedded and spawning
    // its dart compiler measured 6.9s cold, ~310ms warm
  }, 60_000);
});

// BundleFailed had a handler and nothing else did. A sass parse error, an
// EACCES on public/assets, a tailwind plugin throwing - each came out of
// `borgo build` as a raw v8 trace with borgo's own source comments quoted
// inside it, which is the one thing on screen that names no file of the
// operator's, printed instead of the one line that does.
describe("reportBuildFailure", () => {
  const captured = (error: unknown, debug = false) => {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      reportBuildFailure(error, debug);
    } finally {
      console.error = original;
    }
    // the colour codes are not what is under test
    return lines.join("\n").replaceAll(/\[[0-9;]*m/g, "");
  };

  test("a bundler failure keeps the framing it always had", () => {
    const out = captured(new BundleFailed(["pages/index.tsx:1:1 - unexpected }"]));
    expect(out).toContain("the client bundle failed to build");
    expect(out).toContain("pages/index.tsx:1:1");
    expect(out).toContain("public/assets still holds the last build that worked");
  });

  test("anything else gets the message, its cause, its path, and the stack behind a flag", () => {
    const error = Object.assign(new Error("EACCES: permission denied, open 'public/assets/style.css'"), {
      path: "public\\assets\\style.css",
      cause: new Error("the directory is read-only"),
    });
    const out = captured(error);
    expect(out).toContain("EACCES: permission denied");
    expect(out).toContain("caused by");
    expect(out).toContain("the directory is read-only");
    expect(out).toContain("public/assets/style.css");
    // the stack is offered, not printed
    expect(out).toContain("run it again with --debug for the stack");
    expect(out).not.toContain("at <anonymous>");
    expect(captured(error, true)).toContain("Error: EACCES");
  });

  test("a thrown non-error is still a message and not a trace", () => {
    const out = captured("go build died");
    expect(out).toContain("go build died");
    expect(out).not.toMatch(/^\s+at /m);
    expect(out).not.toContain("Error:");
  });
});

describe("renameUnsafeChunks", () => {
  test("a chunk bun could not name loses its brackets, and its importers follow", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-chunks-"));
    const odd = join(dir, "[name]-abc123.js");
    const entry = join(dir, "client.js");
    writeFileSync(odd, "export const x = 1;\n");
    writeFileSync(entry, 'import { x } from "./[name]-abc123.js";\nexport default x;\n');

    const renamed = await renameUnsafeChunks([odd, entry]);

    expect(existsSync(join(dir, "chunk-abc123.js"))).toBe(true);
    expect(existsSync(odd)).toBe(false);
    expect(renamed.get(odd)).toBe(join(dir, "chunk-abc123.js"));
    // a rename that leaves the import pointing at the old name is worse than
    // the bracket: the chunk 404s and hydration dies
    expect(readFileSync(entry, "utf8")).toContain("./chunk-abc123.js");
    expect(readFileSync(entry, "utf8")).not.toContain("[name]");
    rmSync(dir, { recursive: true, force: true });
  });

  test("a catch-all page's chunk loses the dots a static server reads as a hidden file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-chunks-"));
    const rest = join(dir, "...slug-k1m2n3.js");
    const optional = join(dir, "[...path]-p4q5r6.js");
    const entry = join(dir, "client.js");
    writeFileSync(rest, "export const a = 1;\n");
    writeFileSync(optional, "export const b = 1;\n");
    writeFileSync(entry, 'const a = () => import("./...slug-k1m2n3.js");\nconst b = () => import("./[...path]-p4q5r6.js");\n');

    await renameUnsafeChunks([rest, optional, entry]);

    expect(existsSync(join(dir, "slug-k1m2n3.js"))).toBe(true);
    expect(existsSync(join(dir, "path-p4q5r6.js"))).toBe(true);
    expect(readFileSync(entry, "utf8")).toBe('const a = () => import("./slug-k1m2n3.js");\nconst b = () => import("./path-p4q5r6.js");\n');
    rmSync(dir, { recursive: true, force: true });
  });

  test("normal names are left alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-chunks-"));
    const file = join(dir, "live-0wj4r0a3.js");
    writeFileSync(file, "export const x = 1;\n");
    const renamed = await renameUnsafeChunks([file]);
    expect(renamed.size).toBe(0);
    expect(existsSync(file)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

// A BUILD THAT FAILS MUST CHANGE NOTHING.
//
// Bun.build reports failure two ways and borgo used to notice neither: with
// `throw: true` (its default) an AggregateError escapes as a raw trace, and with
// the result checked by hand `result.success` was simply never read. So a failed
// bundle fell through to the sweep and to `.borgo/build-mode = production`, over
// a tree it had just emptied - the sweep ran BEFORE the bundle, so one parse
// error left public/assets holding nothing but style.css: client.js, every
// chunk, precache.json and every precompressed sibling gone, and the last build
// that actually worked gone with them. public/assets is gitignored by every
// template, so there was nothing to restore it from.
//
// The inventory is read before the bundle and swept only after it succeeds.
describe("a failed bundle leaves the last good build alone", () => {
  const originalCwd = process.cwd();
  let dir: string;

  // the previous build's output, as it would be sitting on disk
  const PREVIOUS = {
    "client.js": "// the last build that worked",
    "page-a1b2c3d4.js": "// a hashed chunk of it",
    "precache.json": '{"stamp":"old","assets":[]}',
    "style.css": "body{color:red}",
  };
  // and an app file that lives in the same directory and is nobody's output
  const APP_FILE = ["analytics-9f8e7d6c.js", "// vendored, hashed, and not borgo's"] as const;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-failed-build-"));
    mkdirSync(join(dir, "pages"), { recursive: true });
    mkdirSync(join(dir, "public/assets"), { recursive: true });
    mkdirSync(join(dir, ".borgo"), { recursive: true });

    // a page that cannot be bundled: the failure has to come from the bundler,
    // not from a missing directory the manifest step would have caught first
    writeFileSync(join(dir, "pages/index.tsx"), "export default function Home() { return ( }\n");
    // no stylesheet entry in the app root: the style.css of public/assets is
    // not in the inventory below, so compileCss leaves it as a file that is
    // not the build's to drop. (Until 2.0 a plain style.css sat here and was
    // left uncompiled for want of --tailwind; one that imports no tailwindcss
    // is now refused before the bundler is asked anything, and a style.scss
    // would be compiled and renamed, which is not what is under test)

    for (const [name, body] of Object.entries(PREVIOUS)) {
      writeFileSync(join(dir, "public/assets", name), body);
    }
    writeFileSync(join(dir, "public/assets", APP_FILE[0]), APP_FILE[1]);
    // what that previous build recorded as its own, and the mode it left
    writeFileSync(
      join(dir, ".borgo/build-output.json"),
      JSON.stringify({ files: ["client.js", "page-a1b2c3d4.js", "precache.json"] }) + "\n",
    );
    writeFileSync(join(dir, ".borgo/build-mode"), "production");
    process.chdir(dir);
  });

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  test("it fails as a BundleFailed, framed rather than thrown raw", async () => {
    let caught: unknown;
    try {
      await buildAssets(true);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BundleFailed);
    expect((caught as BundleFailed).name).toBe("BundleFailed");
    // one detail per bundler message, so the cli can print them as its own lines
    expect((caught as BundleFailed).details.length).toBeGreaterThan(0);
    // the only test in this describe that builds anything: a whole
    // buildAssets, so generateManifest, compileCss and a real Bun.build that
    // has to resolve the app before it can reach the parse error. 5.0-5.7s
    // measured idle - already over the 5s default it used to run on, red in 4
    // reruns of 12 - and timed out in 2 runs of 3 at 2x oversubscription. The
    // budget is scheduling headroom over a cost that is the bundler's, not
    // borgo's: if it ever fails here, the bundle is what to look at.
  }, 60_000);

  test("every byte of the previous build is still there", () => {
    for (const [name, body] of Object.entries(PREVIOUS)) {
      const path = join(dir, "public/assets", name);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path, "utf8")).toBe(body);
    }
  });

  test("and so is the app's own file, which was never borgo's to sweep", () => {
    expect(readFileSync(join(dir, "public/assets", APP_FILE[0]), "utf8")).toBe(APP_FILE[1]);
  });

  test("the recorded build mode still describes the build that is on disk", () => {
    // the failed run must not claim the tree is a production build: `borgo
    // start` reads this to decide whether to rebuild, and a mode written by a
    // build that emitted nothing is a mode that describes nothing
    expect(assetsBuildMode()).toBe("production");
  });

  test("and the inventory still names what is actually on disk", () => {
    expect(readBuildInventory()).toEqual(["client.js", "page-a1b2c3d4.js", "precache.json"]);
  });

  // AND IT MUST NOT ERASE THE REASON IT WAS NEEDED.
  //
  // generateManifest writes .borgo/routes.gen.tsx before anything downstream
  // can fail, so the first thing this failed build did was to satisfy the one
  // question the next boot asks: manifest present, assets present, nothing to
  // do. The operator read the failure once, restarted, and was told everything
  // was fine - on the previous build's assets, forever, with the error gone.
  test("the mark it left says the last build here did not finish", () => {
    expect(buildLeftUnfinished()).toBe(true);
    expect(buildReasons()).toContain("the last build here did not finish");
    // and the manifest it wrote before dying is exactly why the mark is needed
    expect(existsSync(join(dir, ".borgo/routes.gen.tsx"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// THE SPELLING NOBODY COMPARED.
//
// `public/Logo.png` on disk with `/logo.png` in a page is served by windows and
// by macos and answered 404 by linux, and the divergence is the filesystem, not
// the index: measured, dev and production answer alike on both branches - dev
// falls through to Bun.file, production to buildAssetIndex, and both end at the
// same fold. No lookup can be fixed to repair that; only a comparison of the
// two spellings finds it, and it has to find it on the machine where it works.
//
// Every test here runs on NTFS, which cannot hold `logo.png` and `Logo.png` at
// once. Where two spellings are needed the url list is built by hand and says
// so; nothing below claims to have observed a case-sensitive filesystem.
describe("scanAssetRefs", () => {
  test("a path inside a comment is not a reference", () => {
    const source = [
      "// the logo used to live at /old-logo.png",
      "/* and the icon at /old-icon.png */",
      'export default () => <img src="/hero.png" />;',
    ].join("\n");
    expect(scanAssetRefs(source, true)).toEqual(["/hero.png"]);
  });

  test("an external url and a relative path are not absolute references", () => {
    const source = [
      'const a = "https://cdn.example.com/x/Logo.png";',
      'const b = "./logo.png";',
      'const c = "../assets/logo.png";',
      'const d = "img/logo.png";',
    ].join("\n");
    // the lookbehind is the whole guard: without it `//cdn...:/x/Logo.png`
    // offers `/Logo.png` to a project whose public/ holds logo.png, and the
    // check reports a file the app never asked for
    expect(scanAssetRefs(source, true)).toEqual([]);
  });

  // scanCode BLANKS comments and only RECORDS strings, so the comment above is
  // caught by the blanking alone and says nothing about the span filter. A
  // regex literal is left standing in `code`, which is where the spans are the
  // only thing telling `/\/Logo.png/` apart from "/Logo.png" - and a project
  // holding public/logo.png would otherwise be told its own guard is a defect.
  test("a path inside a regex literal is not a reference either", () => {
    expect(scanAssetRefs("const hit = /\\/Logo.png$/.test(url);", true)).toEqual([]);
  });

  test("a path with no extension is not an asset reference", () => {
    expect(scanAssetRefs('fetch("/api/tasks"); go("/about");', true)).toEqual([]);
  });

  test("an interpolated path offers nothing to compare", () => {
    expect(scanAssetRefs("const u = `/icons/${name}.png`;", true)).toEqual([]);
  });

  test("html and css are read whole - there are no literals to be inside of", () => {
    expect(scanAssetRefs('<link rel="icon" href="/logo.svg" />', false)).toEqual(["/logo.svg"]);
    expect(scanAssetRefs("body { background: url(/hero.png); }", false)).toEqual(["/hero.png"]);
    expect(scanAssetRefs('{"icons":[{"src":"/icon-192.png"}]}', false)).toEqual(["/icon-192.png"]);
  });
});

describe("caseOnlyMismatches", () => {
  // THE RULE THAT MAKES THIS SAFE TO PRINT. A reference matching nothing is a
  // route, an api path, an external url or a name assembled at runtime, and a
  // check that guessed about those would be ignored within a week - which is
  // the same as not existing, except that it broke builds on the way there.
  test("a reference that matches nothing on disk is never reported", () => {
    const refs = [
      { url: "/does-not-exist.png", source: "pages/index.tsx" },
      { url: "/api/tasks.json", source: "pages/index.tsx" },
    ];
    expect(caseOnlyMismatches(refs, ["/logo.png"])).toEqual([]);
  });

  test("a reference that matches exactly is never reported", () => {
    expect(caseOnlyMismatches([{ url: "/Logo.png", source: "index.html" }], ["/Logo.png"])).toEqual([]);
  });

  test("only a reference that misses exactly and hits folded is reported", () => {
    expect(caseOnlyMismatches([{ url: "/logo.png", source: "index.html" }], ["/Logo.png"])).toEqual([
      { ref: "/logo.png", onDisk: ["/Logo.png"], source: "index.html" },
    ]);
  });

  test("a folded hit deeper than the root is reported too", () => {
    expect(
      caseOnlyMismatches([{ url: "/img/Hero.png", source: "style.scss" }], ["/img/hero.png"]),
    ).toEqual([{ ref: "/img/Hero.png", onDisk: ["/img/hero.png"], source: "style.scss" }]);
  });

  // CONSTRUCTED, NOT OBSERVED: NTFS cannot hold both of these names, so the
  // url list is written out by hand. What is verified is that the report names
  // every candidate rather than picking one - on the filesystem where this is
  // reachable, picking one would name the wrong file half the time.
  test("two files a fold cannot tell apart are both named", () => {
    const found = caseOnlyMismatches(
      [{ url: "/LOGO.PNG", source: "index.html" }],
      ["/Logo.png", "/logo.png"],
    );
    expect(found).toHaveLength(1);
    expect(found[0].onDisk).toEqual(["/Logo.png", "/logo.png"]);
  });

  test("the same reference twice in one file is one line, and in two files is two", () => {
    const found = caseOnlyMismatches(
      [
        { url: "/logo.png", source: "index.html" },
        { url: "/logo.png", source: "index.html" },
        { url: "/logo.png", source: "pages/index.tsx" },
      ],
      ["/Logo.png"],
    );
    expect(found.map((m) => m.source)).toEqual(["index.html", "pages/index.tsx"]);
  });
});

describe("the mismatch read off a real tree", () => {
  const roots: string[] = [];
  const project = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-case-"));
    roots.push(dir);
    for (const [rel, body] of Object.entries(files)) {
      const path = join(dir, rel);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, body);
    }
    return dir;
  };
  const said = (dir: string): string[] => {
    const lines: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      warnAssetCase(dir, join(dir, "public"));
    } finally {
      console.warn = original;
    }
    return lines;
  };
  afterAll(() => {
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  });

  test("publicAssetUrls spells the files the way the directory spells them", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "public/img/Hero.jpg": "JPG",
      "public/assets/client-abc12345.js": "js",
    });
    expect(publicAssetUrls(join(dir, "public")).sort()).toEqual([
      "/Logo.png",
      "/assets/client-abc12345.js",
      "/img/Hero.jpg",
    ]);
  });

  test("a public/ that is not there is an empty list, not a throw", () => {
    expect(publicAssetUrls(join(tmpdir(), `borgo-no-public-${Date.now()}`))).toEqual([]);
  });

  test("public/Logo.png against /logo.png in index.html is the whole defect", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "index.html": '<link rel="icon" href="/logo.png" />',
    });
    const found = caseOnlyMismatches(collectAssetRefs(dir), publicAssetUrls(join(dir, "public")));
    expect(found).toEqual([{ ref: "/logo.png", onDisk: ["/Logo.png"], source: "index.html" }]);
  });

  test("the same defect through a stylesheet, a page and a manifest", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "public/icon-192.png": "PNG",
      "style.scss": "body { background: url(/LOGO.PNG); }",
      "pages/index.tsx": 'export default () => <img src="/logo.png" />;',
      "public/manifest.webmanifest": '{"icons":[{"src":"/Icon-192.png"}]}',
    });
    const found = caseOnlyMismatches(collectAssetRefs(dir), publicAssetUrls(join(dir, "public")));
    expect(found.map((m) => `${m.source} ${m.ref}`).sort()).toEqual([
      "pages/index.tsx /logo.png",
      "public/manifest.webmanifest /Icon-192.png",
      "style.scss /LOGO.PNG",
    ]);
  });

  // public/assets is the bundler's own output: the names in there and the
  // references to them came out of the same build, so they cannot disagree -
  // and reading a minified bundle for url-shaped strings is how a check starts
  // reporting chunks at itself
  test("the build's own output directory is not read for references", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "public/assets/client-abc12345.js": 'fetch("/logo.png");',
    });
    expect(collectAssetRefs(dir).map((r) => r.source)).toEqual([]);
  });

  // at any depth: a linked workspace puts a node_modules under a package, and
  // a bundle in there names urls that belong to some other app entirely
  test("node_modules and dist are not read either, however deep they sit", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "node_modules/pkg/index.js": 'const a = "/logo.png";',
      "dist/site/index.html": '<img src="/logo.png" />',
      "lib/vendor/node_modules/pkg/index.js": 'const b = "/logo.png";',
      "lib/vendor/dist/bundle.js": 'const c = "/logo.png";',
    });
    expect(collectAssetRefs(dir)).toEqual([]);
  });

  test("a tree whose spellings agree says nothing at all", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "index.html": '<link rel="icon" href="/Logo.png" />',
      "pages/index.tsx": 'export default () => <a href="/about">about</a>;',
      "style.scss": "body { color: red; }",
    });
    expect(said(dir)).toEqual([]);
    expect(warnAssetCase(dir, join(dir, "public"))).toBe(0);
  });

  test("and one whose spellings disagree names the file, the reference and the limit", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "index.html": '<link rel="icon" href="/logo.png" />',
    });
    const lines = said(dir);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("index.html");
    expect(lines[0]).toContain("/logo.png");
    expect(lines[0]).toContain("/Logo.png");
    // A CHECK THAT NAMES NO LIMIT TEACHES WHOEVER READ IT THAT THERE IS NONE.
    // The channels below are outside any static reading, and the line that
    // says so ships with every report rather than living in a doc nobody opens.
    expect(lines[1]).toContain("not read");
    expect(lines[1]).toContain("runtime");
    // the module import moved from the limits to the coverage, so the limits
    // line has to move with it: a bare specifier and css's own @import are
    // what this still does not read
    expect(lines[1]).toContain("bare package specifier");
    expect(lines[1]).toContain("@import");
    expect(lines[1]).toContain("relative import specifiers");
  });

  test("a root that cannot be read is silence, not a failed build", () => {
    const gone = join(tmpdir(), `borgo-case-gone-${Date.now()}`);
    expect(warnAssetCase(gone, join(gone, "public"))).toBe(0);
  });
});

describe("miscasedConventions", () => {
  const roots: string[] = [];
  const rootWith = (names: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-conv-"));
    roots.push(dir);
    for (const name of names) {
      if (name.includes(".")) writeFileSync(join(dir, name), "x");
      else mkdirSync(join(dir, name), { recursive: true });
    }
    return dir;
  };
  afterAll(() => {
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  });

  // WORSE THAN A MISSING ICON. cssSource looks for style.scss by name: on linux
  // Style.scss is not there, compileCss finds no source anywhere, the build
  // drops the stylesheet it emitted and exits 0. The site ships unstyled with
  // nothing red anywhere.
  test("Style.scss is the stylesheet linux will never compile", () => {
    expect(miscasedConventions(rootWith(["Style.scss", "pages", "public"]))).toEqual([
      { expected: "style.scss", onDisk: "Style.scss" },
    ]);
  });

  test("Index.html and Pages are reported the same way", () => {
    expect(miscasedConventions(rootWith(["Index.html", "Pages"])).map((m) => m.expected).sort()).toEqual([
      "index.html",
      "pages",
    ]);
  });

  // readAppModule opens them by name: on linux a Redirects.ts is no redirect table at all
  test("the files and folders of the app root that borgo reads are reported the same way", () => {
    expect(miscasedConventions(rootWith(["Redirects.ts", "Sitemap.ts", "Images", "pages"])).map((m) => m.expected).sort()).toEqual([
      "images",
      "redirects.ts",
      "sitemap.ts",
    ]);
  });

  test("the exact spelling is never reported", () => {
    expect(miscasedConventions(rootWith(["index.html", "style.scss", "pages", "public"]))).toEqual([]);
  });

  test("a name that is simply absent is not a miscasing", () => {
    // no stylesheet at all is a legal borgo app; only a stylesheet under
    // another spelling is a finding
    expect(miscasedConventions(rootWith(["index.html", "pages", "public"]))).toEqual([]);
  });

  test("a root that cannot be read is an empty list", () => {
    expect(miscasedConventions(join(tmpdir(), `borgo-conv-gone-${Date.now()}`))).toEqual([]);
  });
});

describe("scanImportSpecifiers", () => {
  test("static, side-effect, dynamic and require forms are all specifiers", () => {
    const source = [
      'import { a } from "./a";',
      'import "./b.css";',
      'export { c } from "../c";',
      'const d = await import("./d");',
      'const e = require("./e");',
    ].join("\n");
    expect(scanImportSpecifiers(source).sort()).toEqual(["../c", "./a", "./b.css", "./d", "./e"]);
  });

  // A BARE SPECIFIER IS A DIFFERENT MECHANISM WITH A DIFFERENT FAILURE. It goes
  // through node_modules resolution, where a folded name means nothing, and
  // guessing at it is how a warning earns the right to be ignored.
  test("a bare specifier is not read at all", () => {
    const source = 'import React from "react";\nimport { Route } from "borgo-framework/router";';
    expect(scanImportSpecifiers(source)).toEqual([]);
  });

  test("the @/ alias is a specifier, a scoped package is not", () => {
    const source = 'import { db } from "@/lib/db";\nimport ui from "@radix-ui/react-dialog";';
    expect(scanImportSpecifiers(source)).toEqual(["@/lib/db"]);
  });

  test("a specifier in a comment is not an import", () => {
    expect(scanImportSpecifiers('// import { x } from "./old";\nconst y = 1;')).toEqual([]);
    expect(scanImportSpecifiers('/* import "./gone.css"; */')).toEqual([]);
  });

  // borgo writes its own manifests as text: .borgo/routes.gen.tsx is assembled
  // from template literals holding `import ... from "../pages/x"`. Those are
  // the generated file's imports, not the generator's, and resolving them
  // against the generator's own folder is a report about a file that is not
  // there.
  test("an import inside a template literal is the generated file's, not this one's", () => {
    const source = "const line = `import * as page from \"../pages/${file}\";`;";
    expect(scanImportSpecifiers(source)).toEqual([]);
  });

  test("the same specifier twice is one specifier", () => {
    expect(scanImportSpecifiers('import "./a";\nconst x = await import("./a");')).toEqual(["./a"]);
  });

  test("a query rides along and is stripped at resolution", () => {
    expect(scanImportSpecifiers('import raw from "./logo.svg?raw";')).toEqual(["./logo.svg?raw"]);
  });
});

describe("miscasedImport", () => {
  const tree = (files: Record<string, string[]>): ((path: string) => string[]) => {
    const at = new Map(Object.entries(files));
    return (path) => at.get(path.replaceAll("\\", "/")) ?? [];
  };

  // THE PART IT IS EASY TO GET WRONG. A typescript import omits the extension,
  // so the comparison is per path segment against every name a bundler would
  // have tried - never filename against filename, which reports `./helper` for
  // `helper.ts` and condemns the whole warning on its first real build.
  test("./helper against Helper.ts is the defect, and the extension is not part of it", () => {
    const dir = tree({ "app/lib": ["Helper.ts"] });
    expect(miscasedImport("app", "lib", "./helper", dir)).toEqual(["Helper.ts"]);
  });

  // the alias must be guarded exactly like the climb it replaces: making @/
  // the default while the checker skipped it would unguard every import
  test("@/ resolves from the app root, wherever the importer sits", () => {
    const dir = tree({ app: ["lib", "pages"], "app/lib": ["Helper.ts"], "app/pages": ["deep"] });
    // from a nested page, @/lib/helper is judged against app/lib, not pages/deep/lib
    expect(miscasedImport("app", "pages/deep", "@/lib/helper", dir)).toEqual(["Helper.ts"]);
  });

  test("an exactly spelled @/ import is silence", () => {
    const dir = tree({ app: ["lib"], "app/lib": ["helper.ts"] });
    expect(miscasedImport("app", "pages/deep", "@/lib/helper", dir)).toBeNull();
  });

  test("a miscased directory inside an @/ path is named like a relative one", () => {
    const dir = tree({ app: ["Lib"], "app/Lib": ["helper.ts"] });
    expect(miscasedImport("app", "pages", "@/lib/helper", dir)).toEqual(["Lib"]);
  });

  test("the exact spelling is never reported, whichever extension carries it", () => {
    for (const name of ["helper.ts", "helper.tsx", "helper.js", "helper.mjs", "helper.json"]) {
      expect(miscasedImport("app", "lib", "./helper", tree({ "app/lib": [name] }))).toBeNull();
    }
  });

  test("a directory answers the specifier as exactly as a file does", () => {
    expect(miscasedImport("app", "", "./helper", tree({ app: ["helper"] }))).toBeNull();
    expect(miscasedImport("app", "", "./helper", tree({ app: ["Helper"] }))).toEqual(["Helper"]);
  });

  // a name that matches nothing is a file generated later, an extension this
  // does not know, or a mistake that is not a spelling one - and a warning
  // about it is a guess
  test("a specifier that matches nothing at all is silence", () => {
    expect(miscasedImport("app", "lib", "./nowhere", tree({ "app/lib": ["Helper.ts"] }))).toBeNull();
  });

  test("./x.js beside an x.ts is not a miscasing", () => {
    // NodeNext spells a typescript import with the emitted extension. It is
    // not the same name folded, so it is not this check's business.
    expect(miscasedImport("app", "", "./x.js", tree({ app: ["x.ts"] }))).toBeNull();
  });

  test("an intermediate directory is compared the same way", () => {
    const dir = tree({ app: ["Lib"], "app/Lib": ["helper.ts"] });
    expect(miscasedImport("app", "", "./lib/helper", dir)).toEqual(["Lib"]);
  });

  test("../ walks up before it compares", () => {
    const dir = tree({ app: ["lib", "pages"], "app/lib": ["Helper.ts"] });
    expect(miscasedImport("app", "pages", "../lib/helper", dir)).toEqual(["Helper.ts"]);
    expect(miscasedImport("app", "pages", "../lib/Helper", dir)).toBeNull();
  });

  test("above the app root nothing has been read, so nothing is claimed", () => {
    expect(miscasedImport("app", "", "../outside/Thing", tree({ app: [] }))).toBeNull();
  });

  test("an empty segment is not a segment", () => {
    expect(miscasedImport("app", "", ".//helper", tree({ app: ["Helper.ts"] }))).toEqual(["Helper.ts"]);
  });

  test("a query is stripped before the name is compared", () => {
    expect(miscasedImport("app", "", "./logo.svg?raw", tree({ app: ["Logo.svg"] }))).toEqual(["Logo.svg"]);
  });

  // on a case-sensitive checkout both spellings can sit in one directory -
  // measured, with Helper.ts and helper.ts side by side - so the answer is
  // every hit, sorted, rather than whichever one readdir returned first on
  // this machine
  test("two spellings in one folder are both named, in a fixed order", () => {
    // the directory order is neither the sorted one nor its reverse, so a
    // check that simply passed readdir's order through would be caught
    const dir = tree({ app: ["Helper.ts", "HELPER.js", "helper.tsx"] });
    expect(miscasedImport("app", "", "./HeLpEr", dir)).toEqual([
      "HELPER.js",
      "Helper.ts",
      "helper.tsx",
    ]);
    // and either exact spelling is still silence
    expect(miscasedImport("app", "", "./helper", dir)).toBeNull();
    expect(miscasedImport("app", "", "./Helper", dir)).toBeNull();
  });
});

describe("the miscased import read off a real tree", () => {
  const roots: string[] = [];
  const project = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-imp-"));
    roots.push(dir);
    for (const [rel, body] of Object.entries(files)) {
      const path = join(dir, rel);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, body);
    }
    return dir;
  };
  afterAll(() => {
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  });

  // MEASURED, AND THE REASON THIS EXISTS AT ALL. The page transpiler eliminates
  // loader/action/prerender and trimUnusedImports takes their imports with
  // them, so this specifier never reaches the bundler: on a case-sensitive
  // filesystem the client build is green and does not name the module, and the
  // loader the front server runs from source throws ENOENT on that one route,
  // in production.
  // named without parentheses on purpose: `bun test -t` reads the name as a
  // regex, and a test nobody can isolate is a test nobody re-runs
  test("a dynamic import inside a loader is the one the bundle never sees", () => {
    const dir = project({
      "pages/Data.ts": "export const rows = [];",
      "pages/index.tsx":
        'export const loader = async () => (await import("./data")).rows;\nexport default () => null;',
    });
    expect(miscasedImports(dir)).toEqual([
      { ref: "./data", onDisk: ["Data.ts"], source: "pages/index.tsx" },
    ]);
  });

  test("a tree whose imports agree says nothing", () => {
    const dir = project({
      "lib/helper.ts": "export const x = 1;",
      "pages/index.tsx": 'import { x } from "../lib/helper";\nexport default () => x;',
    });
    expect(miscasedImports(dir)).toEqual([]);
  });

  test("node_modules is somebody else's spelling", () => {
    const dir = project({
      "node_modules/dep/Index.ts": "export const x = 1;",
      "node_modules/dep/use.ts": 'import { x } from "./index";',
    });
    expect(miscasedImports(dir)).toEqual([]);
  });

  test("the source is named with the reference and the spelling on disk", () => {
    const dir = project({
      "components/Card.tsx": "export default () => null;",
      "pages/index.tsx": 'import Card from "../components/card";\nexport default Card;',
    });
    const lines: string[] = [];
    const original = console.warn;
    try {
      console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
      expect(warnAssetCase(dir, join(dir, "public"))).toBe(1);
    } finally {
      console.warn = original;
    }
    expect(lines[0]).toContain("pages/index.tsx");
    expect(lines[0]).toContain("../components/card");
    expect(lines[0]).toContain("Card.tsx");
    expect(lines[0]).toContain("linux");
  });

  test("a root that cannot be read is an empty list", () => {
    expect(miscasedImports(join(tmpdir(), `borgo-imp-gone-${Date.now()}`))).toEqual([]);
  });
});

// MEASURED on bun 1.3.14, on windows/ntfs, against a real borgo production
// build of a copy of examples/tasks: the bundler leaves
// `new URL("./probe.png", import.meta.url)` standing in the minified chunk and
// emits no file, in all six configurations tried (borgo's own, target
// browser/bun/node, an explicit file loader, publicPath). The chunk is a module
// script under /assets/, so the browser asks for /assets/probe.png and the
// front server answered 404 while /assets/probe-h5e98vbp.png answered 200.
// Nothing here folds case: it is the same answer on every filesystem.
describe("runtimeUrlRefs", () => {
  test("the minified shape the bundler emits is the shape this has to read", () => {
    expect(runtimeUrlRefs(`var n=new URL("./probe.png",import.meta.url).href;`)).toEqual([
      "./probe.png",
    ]);
  });

  test("single quotes, spacing and a parent segment are the same reference", () => {
    expect(runtimeUrlRefs("const u = new URL( '../logo.svg' , import.meta.url );")).toEqual([
      "../logo.svg",
    ]);
  });

  // the narrowness is the design: only a relative specifier is provably a file
  // meant to sit beside the source. `/x.png` and a bare specifier resolve
  // somewhere this cannot vouch for - an api path, a route, a package
  test("an absolute or bare first argument is not this channel", () => {
    const source = [
      `new URL("/abs.png", import.meta.url)`,
      `new URL("react", import.meta.url)`,
      `new URL("https://cdn/x.png", import.meta.url)`,
    ].join(";");
    expect(runtimeUrlRefs(source)).toEqual([]);
  });

  // import.meta.url is what makes the url resolve against the chunk. Against
  // any other base it is a different expression with a different answer.
  test("a base that is not import.meta.url is a different expression", () => {
    expect(runtimeUrlRefs(`new URL("./x.png", location.href)`)).toEqual([]);
    expect(runtimeUrlRefs(`new URL("./x.png", import.meta.dirname)`)).toEqual([]);
  });
});

describe("unservedRuntimeUrls", () => {
  const bundle = (source: string, name = "client-abc12345.js") => [{ name, source }];

  test("the url the browser will ask for is the one public/ is asked about", () => {
    const found = unservedRuntimeUrls(
      bundle(`var n=new URL("./probe.png",import.meta.url).href;`),
      ["/assets/client-abc12345.js", "/logo.svg"],
    );
    expect(found).toEqual([
      { spec: "./probe.png", url: "/assets/probe.png", from: "client-abc12345.js" },
    ]);
  });

  // THE FALSE POSITIVE THIS CANNOT BE ALLOWED TO HAVE. `../logo.svg` from a
  // chunk under /assets/ resolves to /logo.svg, which public/ really holds and
  // the server really serves. A check that named it would be crying wolf at
  // working code, and this warning would earn the right to be ignored.
  test("a url public/ really holds is silence", () => {
    const found = unservedRuntimeUrls(
      bundle(`var n=new URL("../logo.svg",import.meta.url).href;`),
      ["/logo.svg"],
    );
    expect(found).toEqual([]);
  });

  test("a nested specifier resolves under /assets/, not at the root", () => {
    const found = unservedRuntimeUrls(bundle(`new URL("./img/a.png",import.meta.url)`), []);
    expect(found[0].url).toBe("/assets/img/a.png");
  });

  test("a query or a hash is not part of the file the server is asked for", () => {
    const found = unservedRuntimeUrls(bundle(`new URL("./a.png?v=2#x",import.meta.url)`), [
      "/assets/a.png",
    ]);
    expect(found).toEqual([]);
  });

  test("the same specifier twice in one file is one line, and files come out sorted", () => {
    const found = unservedRuntimeUrls(
      [
        { name: "z.js", source: `new URL("./z.png",import.meta.url)` },
        {
          name: "a.js",
          source: `new URL("./a.png",import.meta.url);new URL("./a.png",import.meta.url)`,
        },
      ],
      [],
    );
    expect(found.map((f) => `${f.from} ${f.spec}`)).toEqual(["a.js ./a.png", "z.js ./z.png"]);
  });

  test("no bundle is no finding", () => {
    expect(unservedRuntimeUrls([], ["/logo.svg"])).toEqual([]);
  });
});

describe("bundleSources", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  });

  test("the emitted javascript, and nothing else in the output directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-bundle-"));
    roots.push(dir);
    writeFileSync(join(dir, "client-abc12345.js"), "js");
    writeFileSync(join(dir, "client-abc12345.js.br"), "compressed");
    writeFileSync(join(dir, "style.css"), "css");
    writeFileSync(join(dir, "precache.json"), "{}");
    expect(bundleSources(dir).map((b) => b.name)).toEqual(["client-abc12345.js"]);
  });

  test("an output directory that is not there is an empty list, not a throw", () => {
    expect(bundleSources(join(tmpdir(), `borgo-bundle-gone-${Date.now()}`))).toEqual([]);
  });
});

// `import font from "./inter.woff2"` makes the bundler copy public/assets/inter-<hash>.woff2
// and rewrite the reference to the document-relative "./inter-<hash>.woff2": a 404
// from every page. An imported stylesheet is emitted and linked by nothing. An image
// never gets here since 1.3: the images/ plugin takes every image import first.
describe("bundledAssetNames", () => {
  test("only what the bundler emitted for an import, by name", () => {
    expect(
      bundledAssetNames([
        { kind: "entry-point", path: "public/assets/client-abc12345.js" },
        { kind: "chunk", path: "public/assets/index-def67890.js" },
        { kind: "asset", path: "public/assets/logo-7zjyd5xx.png" },
        { kind: "asset", path: "public\\assets\\client-n6253brc.css" },
      ]),
    ).toEqual(["client-n6253brc.css", "logo-7zjyd5xx.png"]);
  });

  test("a sourcemap is not a file anybody imported", () => {
    expect(bundledAssetNames([{ kind: "asset", path: "public/assets/client.js.map" }])).toEqual([]);
  });

  test("a build that emitted no asset says nothing", () => {
    expect(bundledAssetNames([{ kind: "entry-point", path: "public/assets/client.js" }])).toEqual(
      [],
    );
  });
});

describe("the unserved reference read off a real tree", () => {
  const roots: string[] = [];
  const project = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-unserved-"));
    roots.push(dir);
    for (const [rel, body] of Object.entries(files)) {
      const path = join(dir, rel);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, body);
    }
    return dir;
  };
  // what the build would refuse, read off the tree exactly as buildAssets reads
  // it: the emitted bundles on disk against what public/ really holds
  const refused = (dir: string, emitted: string[] = []): string[] =>
    channelLines(
      assetChannelFaults(
        bundleSources(join(dir, "public", "assets")),
        publicAssetUrls(join(dir, "public")),
        emitted,
      ),
    ).map((line) => line.replaceAll(/\[[0-9;]*m/g, ""));
  afterAll(() => {
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  });

  // THE TEST THAT MATTERS MOST, AND THE ONE A LOOSE RULE BREAKS FIRST. A tree
  // that does not use this channel has to stay silent, or the warning cries
  // wolf on healthy code and the whole report stops being read - including the
  // two spelling rules that came before it. So the healthy tree holds, on
  // purpose, every shape a wider rule would misread:
  //
  //   - a relative url in a plain string, which this does not read at all
  //   - a url assembled at runtime, where the specifier is not a literal
  //   - an absolute first argument, which is an api path, not a file beside the
  //     source
  //   - a relative one against some other base, which resolves somewhere else
  //   - `../logo.svg`, which resolves to a file public/ really holds and really
  //     serves
  //   - and, in the sources, the server-side read that is CORRECT: a loader
  //     reading a file beside itself through import.meta.url works, borgo's own
  //     colors.ts does exactly this, and a check that read sources instead of
  //     emitted output would name it.
  test("a healthy tree says nothing, and none of the shapes a wider rule misreads", () => {
    const dir = project({
      "public/logo.svg": "SVG",
      "public/assets/client-abc12345.js": [
        `var a="/logo.svg";fetch("./data.json");`,
        `var b=new URL(name,import.meta.url).href;`,
        `var c=new URL("/api/tasks.json",import.meta.url).href;`,
        `var d=new URL("./x.png",location.href).href;`,
        `var e=new URL("../logo.svg",import.meta.url).href;`,
      ].join("\n"),
      "lib/seed.json": '{"rows":[]}',
      "lib/load.ts":
        'export const seed = () => Bun.file(new URL("./seed.json", import.meta.url));',
      "pages/index.tsx":
        'export const loader = async () => (await import("../lib/load")).seed();\nexport default () => <img src="/logo.svg" />;',
    });
    expect(refused(dir)).toEqual([]);
    expect(warnAssetCase(dir, join(dir, "public"))).toBe(0);
  });

  // the same tree, one expression different: this is the whole defect
  test("and the url the emitted bundle asks for names the file and the url", () => {
    const dir = project({
      "public/logo.svg": "SVG",
      "public/assets/client-abc12345.js": `var n=new URL("./probe.png",import.meta.url).href;`,
      "pages/index.tsx": "export default () => null;",
    });
    const lines = refused(dir);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("client-abc12345.js");
    expect(lines[0]).toContain("/assets/probe.png");
    expect(lines[0]).toContain("./probe.png");
    expect(lines[0]).toContain("404");
    // and the spelling report beside it stays silent: it is not its finding
    expect(warnAssetCase(dir, join(dir, "public"))).toBe(0);
  });

  // the file is beside the source and the build still emits nothing for it:
  // reading the source tree would say "it is right there", which is exactly the
  // reasoning that ships the 404
  test("the file sitting on disk beside the page does not make the url served", () => {
    const dir = project({
      "pages/probe.png": "PNG",
      "pages/probe.tsx": 'const u = new URL("./probe.png", import.meta.url).href;',
      "public/assets/probe-wh39bmjg.js": `var n=new URL("./probe.png",import.meta.url).href;`,
    });
    expect(refused(dir)[0]).toContain("/assets/probe.png");
  });

  // THE EXEMPTION, AND ITS COST, WHICH IS MEASURED AND NAMED. A url that
  // resolves to a file public/ really serves works in the browser, so refusing
  // it would refuse working code. It is exempt here and it still renders as a
  // file:// path on the server: measured on a live production server, the same
  // expression came out as src="file:///C:/.../public/served.png". That half is
  // redactLocalPaths's in server.ts, not this rule's.
  test("a bundle whose runtime url is a file public/ holds is not refused", () => {
    const dir = project({
      "public/logo.svg": "SVG",
      "public/assets/client-abc12345.js": `var n=new URL("../logo.svg",import.meta.url).href;`,
    });
    expect(refused(dir)).toEqual([]);
  });

  test("an emitted asset is refused even when every spelling in the tree agrees", () => {
    const dir = project({
      "public/logo.svg": "SVG",
      "pages/index.tsx": 'export default () => <img src="/logo.svg" />;',
    });
    const lines = refused(dir, ["logo-7zjyd5xx.png"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("public/assets/logo-7zjyd5xx.png");
    expect(lines[0]).toContain("/assets/");
  });

  // the two readings are separate on purpose: a spelling that works here is
  // warned about, a channel that works nowhere stops the build
  test("a spelling warning and a refusal are counted by different readers", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "index.html": '<link rel="icon" href="/logo.png" />',
      "public/assets/client-abc12345.js": `var n=new URL("./probe.png",import.meta.url).href;`,
    });
    expect(warnAssetCase(dir, join(dir, "public"))).toBe(1);
    expect(refused(dir, ["logo-7zjyd5xx.png"])).toHaveLength(2);
  });

  // A CHECK THAT NAMES NO LIMIT TEACHES WHOEVER READ IT THAT THERE IS NONE.
  test("the limits line hands the channel over rather than claiming it", () => {
    const dir = project({
      "public/Logo.png": "PNG",
      "index.html": '<link rel="icon" href="/logo.png" />',
    });
    const lines: string[] = [];
    const original = console.warn;
    try {
      console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
      warnAssetCase(dir, join(dir, "public"));
    } finally {
      console.warn = original;
    }
    const limits = lines[lines.length - 1];
    expect(limits).toContain("not read");
    expect(limits).toContain("assetChannelFaults refuses the build over it");
    expect(limits).toContain('<img src="./x.png">');
    expect(limits).toContain("runtime");
  });

  test("an output directory that holds no bundle is not a finding", () => {
    const dir = project({ "public/logo.svg": "SVG" });
    expect(refused(dir)).toEqual([]);
    expect(warnAssetCase(dir, join(dir, "public"))).toBe(0);
  });
});

// THE THREE DEFECTS THAT ARE ONE DISEASE, AND THE DECISION THAT REFUSES ALL OF
// THEM.
//
// Warning and exiting 0 left the tree shippable, and what shipped was measured
// on a real production build served by borgo's own front server:
// /logo-vfrp2mc1.png 404 while the file the bundler emitted sits at
// /assets/logo-vfrp2mc1.png; an emitted stylesheet no document links; and, in
// the html handed to every visitor, src="C:\Users\...\pages\logo.png" - the
// absolute path of the machine that rendered it.
//
// A refusal is only admissible while it cannot refuse an app that works, which
// is why the evidence is the EMITTED OUTPUT and never the sources: pages are
// rewritten for the client build with loader, action and prerender eliminated,
// so the correct server-side reads - borgo's own colors.ts does
// Bun.file(new URL("../package.json", import.meta.url)) - are in no emitted
// file. The reference app emits none of these: 0 asset outputs and 0 unserved
// urls across 24 bundles and 413 kB, measured.
test("a string that shows how a url is written is no url, and the code beside it is", () => {
  const said = 'throw Error(`write { dir: new URL("./pages", import.meta.url) }, not import.meta.dir + "/pages"`);';
  expect([runtimeUrlRefs(said), metaPathConcats(said)]).toEqual([[], 0]);
  const both = `${said}\nconst a = \`\${new URL("./a.png", import.meta.url)}\`, b = import.meta.dir + "/b";`;
  expect([runtimeUrlRefs(both), metaPathConcats(both)]).toEqual([["./a.png"], 1]);
});

describe("metaPathConcats", () => {
  const cases: Array<[string, string, number]> = [
    ["a url built from it", 'var s=import.meta.dir+"/x.png";', 1],
    ["on the other side", 'var s="file://"+import.meta.dir;', 1],
    ["import.meta.path too", 'var s=import.meta.path+"/x";', 1],
    ["minified, no spaces", "s=import.meta.dir+e", 1],
    ["spelled out with spaces", "s = import . meta . dir + e", 1],
    ["twice", 'a=import.meta.dir+"/x";b=import.meta.dir+"/y";', 2],
    ["nothing at all", 'var s="/logo.svg";', 0],
  ];
  for (const [name, source, want] of cases) {
    test(name, () => {
      expect(metaPathConcats(source)).toBe(want);
    });
  }

  // A BUILD THAT REFUSES MUST NOT REFUSE WORKING CODE. `import.meta.dir` is
  // also how a module asks which runtime it is in, and that discriminator works
  // in a browser bundle - it is undefined there, which is the answer. Only the
  // shape that is building a string is a fault.
  const legitimate: Array<[string, string]> = [
    ["a typeof discriminator", 'if(typeof import.meta.dir!=="undefined"){s()}'],
    ["a truthiness discriminator", "if(import.meta.dir){s()}"],
    ["a ternary on it", "var s=import.meta.dir?a:b;"],
    ["handed to a call", "var s=readSeed(import.meta.dir);"],
    ["compared", 'if(import.meta.dir===".")s()'],
  ];
  for (const [name, source] of legitimate) {
    test(`not a fault: ${name}`, () => {
      expect(metaPathConcats(source)).toBe(0);
    });
  }
});

describe("assetChannelFaults", () => {
  const bundle = (source: string, name = "index-abc12345.js") => [{ name, source }];

  test("a file the bundler emitted for an import is a fault", () => {
    expect(assetChannelFaults([], [], ["logo-7zjyd5xx.png"])).toEqual([
      { kind: "emitted", name: "logo-7zjyd5xx.png" },
    ]);
  });

  test("a url the emitted bundle asks for and public/ has not is a fault", () => {
    expect(assetChannelFaults(bundle('n=new URL("./probe.png",import.meta.url).href'), [])).toEqual([
      { kind: "url", from: "index-abc12345.js", spec: "./probe.png", url: "/assets/probe.png" },
    ]);
  });

  test("a url the bundle asks for and public/ does hold is not a fault", () => {
    expect(
      assetChannelFaults(bundle('n=new URL("../logo.svg",import.meta.url).href'), ["/logo.svg"]),
    ).toEqual([]);
  });

  test("a url built out of import.meta.dir is a fault, named once for the bundle", () => {
    expect(assetChannelFaults(bundle('a=import.meta.dir+"/x";b=import.meta.dir+"/y"'), [])).toEqual([
      { kind: "dir", from: "index-abc12345.js" },
    ]);
  });

  // THE HEALTHY BUNDLE, CARRYING EVERY SHAPE A WIDER RULE WOULD MISREAD: a
  // relative url in a plain string, one assembled at runtime, an absolute one,
  // one against another base, one that resolves to a file public/ really
  // serves, the runtime discriminator, and a windows path in a string literal.
  test("a healthy bundle set is no faults at all", () => {
    const faults = assetChannelFaults(
      [
        {
          name: "client-abc12345.js",
          source: [
            'var a="/logo.svg";fetch("./data.json");',
            "var b=new URL(name,import.meta.url).href;",
            'var c=new URL("/api/tasks.json",import.meta.url).href;',
            'var d=new URL("./x.png",location.href).href;',
            'var e=new URL("../logo.svg",import.meta.url).href;',
            'var f=typeof import.meta.dir!=="undefined";',
            'var g="C:\\Users\\alice\\site";',
          ].join("\n"),
        },
      ],
      ["/logo.svg", "/assets/client-abc12345.js"],
      [],
    );
    expect(faults).toEqual([]);
  });
});

describe("AssetChannelRefused", () => {
  test("the message counts the references and says what would have shipped", () => {
    const error = new AssetChannelRefused([
      { kind: "emitted", name: "logo-7zjyd5xx.png" },
      { kind: "url", from: "index-abc.js", spec: "./probe.png", url: "/assets/probe.png" },
    ]);
    expect(error.name).toBe("AssetChannelRefused");
    expect(error.message).toContain("2 references");
    expect(error.message).toContain("the path of this machine inside the rendered html");
    expect(error.lines).toHaveLength(2);
  });

  test("one reference is not two", () => {
    expect(new AssetChannelRefused([{ kind: "emitted", name: "x.png" }]).message).toContain(
      "1 reference to",
    );
  });

  // ONE WORDING FOR BOTH READERS. The refusal that stops a build and the report
  // a tree already built gets are the same sentences, so they cannot drift.
  test("every kind of fault has a line naming the file and the cure", () => {
    const lines = channelLines([
      { kind: "emitted", name: "logo-7zjyd5xx.png" },
      { kind: "url", from: "index-abc.js", spec: "./probe.png", url: "/assets/probe.png" },
      { kind: "dir", from: "index-abc.js" },
    ]).map((l) => l.replaceAll(/\[[0-9;]*m/g, ""));
    expect(lines[0]).toContain("public/assets/logo-7zjyd5xx.png");
    expect(lines[0]).toContain("put the file in public/ and name it absolutely");
    expect(lines[1]).toContain("/assets/probe.png");
    expect(lines[1]).toContain("404 everywhere");
    expect(lines[2]).toContain("import.meta.dir");
    expect(lines[2]).toContain("undefined/...");
  });
});

describe("a refused build is reported as a build failure", () => {
  const captured = (error: unknown) => {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      reportBuildFailure(error, false);
    } finally {
      console.error = original;
    }
    return lines.join("\n").replaceAll(/\[[0-9;]*m/g, "");
  };

  // THE MARK IS THE SECOND HALF OF THE REPAIR. buildAssets throws this before
  // clearBuildMark(), so the tree keeps the mark that says the last build did
  // not finish and the next boot rebuilds it instead of finding a public/assets
  // that looks complete and serving the leak.
  test("it names every reference and says the tree stays unfinished", () => {
    const out = captured(
      new AssetChannelRefused([
        { kind: "url", from: "index-abc.js", spec: "./probe.png", url: "/assets/probe.png" },
      ]),
    );
    expect(out).toContain("a file beside its own source");
    expect(out).toContain("/assets/probe.png");
    expect(out).toContain("the next boot rebuilds it rather than serving it");
    // not the bundler's framing, which says the opposite about the tree
    expect(out).not.toContain("public/assets still holds the last build that worked");
  });

  test("the refusal is thrown before the mark comes off", async () => {
    const source = await Bun.file(join(import.meta.dir, "../src/build.ts")).text();
    const refused = source.indexOf("throw new AssetChannelRefused");
    const cleared = source.indexOf("clearBuildMark();", source.indexOf("await Bun.write(buildModePath"));
    expect(refused).toBeGreaterThan(0);
    expect(cleared).toBeGreaterThan(refused);
  });
});

// THE PROOF, AGAINST THE REAL BUNDLER AND THE REAL TREE, that the decision is a
// refusal and not a sentence. Measured by hand first, on a production build
// served by borgo's own front server:
//
//   import logo from "./logo.png"   -> public/assets/logo-vfrp2mc1.png emitted,
//                                     the bundle asks for "./logo-vfrp2mc1.png",
//                                     /logo-vfrp2mc1.png 404 from every route,
//                                     and ssr rendered src="C:\\Users\\...\\pages\\logo.png"
//   import "./beside.css"          -> public/assets/client-mghja486.css emitted,
//                                     linked by no document at all
//
// Both now stop the build, and the tree keeps its unfinished mark so the next
// boot rebuilds rather than serves.
describe("the build refuses a file referenced beside its own source", () => {
  const TEMPLATE = join(import.meta.dir, "../../create-borgo/templates/base/index.html");
  const app = (dir: string, pages: Record<string, string>, extra: Record<string, string> = {}) => {
    mkdirSync(join(dir, "pages"), { recursive: true });
    mkdirSync(join(dir, "public"), { recursive: true });
    writeFileSync(join(dir, "index.html"), readFileSync(TEMPLATE, "utf8"));
    writeFileSync(join(dir, "style.scss"), "body { color: rebeccapurple; }\n");
    for (const [rel, body] of Object.entries({ ...pages, ...extra })) {
      const path = join(dir, rel);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, body);
    }
  };

  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "an imported asset stops it, and the mark stays on the tree",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-refuse-import-"));
      const cwd = process.cwd();
      try {
        app(dir, {
          "pages/index.tsx": 'import intro from "./intro.mp4";\nexport default () => <video src={intro} />;\n',
          "pages/intro.mp4": "MP4",
        });
        process.chdir(dir);
        let thrown: unknown = null;
        try {
          await buildAssets(false);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(AssetChannelRefused);
        expect((thrown as AssetChannelRefused).lines.join("\n")).toContain("intro-");
        // the second half of the repair: the next boot must not find a tree
        // that looks finished
        expect(buildLeftUnfinished()).toBe(true);
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "a stylesheet imported beside a page stops it too - nothing would have linked it",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-refuse-css-"));
      const cwd = process.cwd();
      try {
        app(dir, {
          "pages/index.tsx": 'import "./beside.css";\nexport default () => <h1>one</h1>;\n',
          "pages/beside.css": ".beside { color: red; }\n",
        });
        process.chdir(dir);
        await expect(buildAssets(false)).rejects.toBeInstanceOf(AssetChannelRefused);
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "new URL against import.meta.url stops it, and import.meta.dir with it",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-refuse-url-"));
      const cwd = process.cwd();
      try {
        app(dir, {
          "pages/index.tsx":
            "export default () => (<>" +
            "<img src={new URL(\"./probe.png\", import.meta.url).href} />" +
            "<img src={import.meta.dir + \"/probe.png\"} />" +
            "</>);\n",
          "pages/probe.png": "PNG",
        });
        process.chdir(dir);
        let thrown: unknown = null;
        try {
          await buildAssets(false);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(AssetChannelRefused);
        const said = (thrown as AssetChannelRefused).lines.join("\n");
        expect(said).toContain("/assets/probe.png");
        expect(said).toContain("import.meta.dir");
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  // THE ONE THAT DECIDES WHETHER A REFUSAL MAY EXIST: a tree that does not use
  // the channel has to build. It carries, on purpose, the shapes a wider rule
  // would refuse - a loader reading a seed beside itself through
  // import.meta.url (the pattern borgo's own colors.ts uses and which is
  // CORRECT), a runtime discriminator on import.meta.dir, an absolute asset url
  // written the documented way, and a windows path in a string literal.
  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "a healthy tree - loader reading a seed beside itself included - still builds",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-refuse-healthy-"));
      const cwd = process.cwd();
      try {
        app(dir, {
          "pages/index.tsx":
            'import { seed } from "../lib/load";\n' +
            "export const loader = async () => ({ rows: await seed() });\n" +
            "export default ({ rows }: { rows: unknown }) => (<>" +
            '<img src="/logo.svg" />' +
            "<p>{String(rows)}</p>" +
            '<code>{"C:" + String.fromCharCode(92) + "Users"}</code>' +
            "</>);\n",
          "lib/seed.json": '{"rows":[]}',
          "lib/load.ts":
            'export const seed = async () => (await Bun.file(new URL("./seed.json", import.meta.url)).json()).rows;\n' +
            'export const onServer = typeof import.meta.dir !== "undefined";\n',
          "public/logo.svg": "<svg/>",
        });
        process.chdir(dir);
        const built = await buildAssets(false);
        expect(built.names["client.js"]).toContain("client-");
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

describe("codeMask: what a / after a brace or a member divides", () => {
  // read as a regex, the rest of the module is blind up to the next / and what is asked of it is not found
  const asked = 'new URL("./x.png", import.meta.url)';
  for (const before of [
    "const o={a:1}/2,q='\"';",
    "f({a:{b:1}/2,c:'\"'});",
    "x.return/2;y='/';",
    "x.of/2+'a/b';",
    "a=x.in/y+'\"';",
    "x?.case/2;y='/';",
    "x.if(a)/2;y='/';",
  ])
    test(`divides: ${before}`, () => expect(runtimeUrlRefs(`${before}const a=${asked};`)).toEqual(["./x.png"]));
  for (const before of ["function f(){}\n/['\"`]/.test(y);", "if(x){}/`/.exec(y);", "do{}while(/`/.test(y));", "switch(x){case 1:{}/`/.test(y)}", "class A{m(){}}\n/`/.exec(y);", "else_={};const g=()=>{}\n/`/.exec(y);", "[...await/`/];", "x={r:/`/};"])
    test(`begins a regex: ${before}`, () => expect(runtimeUrlRefs(`${before}const a=${asked};`)).toEqual(["./x.png"]));
});

describe("hunting round 2: codeMask after a close-paren", () => {
  // a `/` after `)` is a regex exactly when the paren closed an
  // if/while/for/catch head. before the paren stack, the regex body was
  // scanned as code, its backtick opened a phantom template, and the mask
  // went blind for the rest of the chunk - both repair passes with it
  // (measured: a shipped chunk the browser refused to parse)
  test("a regex after a control head's paren is masked, backtick body included", () => {
    const js = "if (s.check(line)) /[`*_]/.test(line) && s.mark();\nconst after = `tpl`;\n";
    const mask = codeMask(js);
    // the regex body is blank on the mask
    expect(mask).not.toContain("[`*_]");
    // and the template AFTER it is still recognised as a literal
    expect(mask).not.toContain("tpl");
    expect(mask).toContain("const after =");
  });

  test("while and for heads count too, call parens do not", () => {
    expect(codeMask("while (a) /x`y/.test(b);\nvar Z = `t`;\n")).not.toContain("x`y");
    expect(codeMask("for (;;) /q`w/.exec(s);\n")).not.toContain("q`w");
    // after a CALL's paren, / is division - the operand must stay code
    const division = codeMask("const half = f(a) / g(b);\n");
    expect(division).toContain("g(b)");
    const arith = codeMask("const x = (a + b) / 2;\n");
    expect(arith).toContain("/ 2");
  });

  test("nested parens resolve to the head that actually closed", () => {
    // the closing paren is if's, not x's: regex position
    expect(codeMask("if (x(y)) /z`k/.test(w);\nconst t = `u`;\n")).not.toContain("z`k");
  });
});

describe("hunting round 2: hocRegistrations is top-level only", () => {
  // `\s*` accepted indented declarations, and a memo() inside a function
  // got a module-scope reg() for a binding the bundler was free to rename:
  // ReferenceError, chunk dead in dev (measured)
  test("a function-local memo binding is not registered", () => {
    const js = [
      'import { memo } from "react";',
      "export function makeRow() {",
      "  const Row = memo(() => null);",
      "  return Row;",
      "}",
      "",
    ].join("\n");
    expect(hocRegistrations(js, "pages/factory.tsx")).toBe("");
  });

  test("top-level bindings still register, beside a local that must not", () => {
    const js = [
      'import { memo } from "react";',
      "export const Card = memo(() => null);",
      "function helper() {",
      "  const Inner = memo(() => null);",
      "  return Inner;",
      "}",
      "",
    ].join("\n");
    const out = hocRegistrations(js, "pages/mix.tsx");
    expect(out).toContain("reg(Card,");
    expect(out).not.toContain("reg(Inner,");
  });
});

// production source maps: written on request, and never where they are served
describe("keepSourceMaps", () => {
  const { keepSourceMaps } = require("../src/build") as typeof import("../src/build");
  const laidOut = () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-maps-"));
    const assets = join(dir, "assets");
    mkdirSync(assets, { recursive: true });
    const outputs = ["client-aaaa.js", "client-aaaa.js.map", "[id]-bbbb.js", "[id]-bbbb.js.map", "style.css"].map((name) => {
      writeFileSync(join(assets, name), name);
      return { path: join(assets, name), kind: name.endsWith(".map") ? "sourcemap" : "chunk" };
    });
    return { dir, assets, outputs, kept: join(dir, "dist", "sourcemaps") };
  };

  test("moves every map out of the served directory, under its chunk's served name", () => {
    const { assets, outputs, kept } = laidOut();
    expect(keepSourceMaps(outputs, kept, true)).toEqual(["client-aaaa.js.map", "id-bbbb.js.map"]);
    expect(readdirSync(kept).sort()).toEqual(["client-aaaa.js.map", "id-bbbb.js.map"]);
    expect(readdirSync(assets).filter((f) => f.endsWith(".map"))).toEqual([]);
    // and nothing after this lists one
    expect(outputs.map((o) => basename(o.path)).sort()).toEqual(["[id]-bbbb.js", "client-aaaa.js", "style.css"]);
  });

  test("a build without maps leaves none from the build before", () => {
    const { outputs, kept } = laidOut();
    keepSourceMaps(outputs, kept, true);
    expect(keepSourceMaps([], kept, false)).toEqual([]);
    expect(existsSync(kept)).toBe(false);
  });
});
