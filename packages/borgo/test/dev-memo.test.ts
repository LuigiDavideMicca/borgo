import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAppModule } from "../src/app-module";
import { DEV_MEMO, forgetSession, keptAnswer, keptStyles, pureKey, saveKept, stylesKey } from "../src/dev-memo";

// what a rebuild of borgo dev may keep of the one before, and above all what it may not
const dirs: string[] = [];
let app = "";
const put = (name: string, text: string) => {
  mkdirSync(join(app, name, ".."), { recursive: true });
  writeFileSync(join(app, name), text);
};
const was = { dev: process.env.BORGO_DEV, secret: process.env.BORGO_DEV_SECRET };
const restoreEnv = () => {
  for (const [name, value] of [["BORGO_DEV", was.dev], ["BORGO_DEV_SECRET", was.secret]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};
beforeEach(() => {
  app = realpathSync(mkdtempSync(join(tmpdir(), "borgo-memo-")));
  dirs.push(app);
  put("package.json", `{ "name": "memo-app", "type": "module" }`);
  mkdirSync(join(app, ".borgo"));
  process.env.BORGO_DEV = "1";
  process.env.BORGO_DEV_SECRET = "one-session";
  forgetSession();
});
afterEach(restoreEnv);
afterAll(() => {
  forgetSession();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("whose answer may be kept", () => {
  const pure = (text: string, name = "conf.ts") => (put(name, text), pureKey(app, name) !== null);

  test("a file of values, and one that takes a define* of borgo's", () => {
    expect(pure(`export const a = { b: 1 };`)).toBe(true);
    expect(pure(`import { defineI18n } from "borgo-framework";\nexport const i18n = defineI18n({ languages: ["en"], defaultLanguage: "en" });`)).toBe(true);
    // a type is gone before anything runs, wherever it comes from
    expect(pure(`import type { Stats } from "node:fs";\nexport const a: Stats | null = null;`)).toBe(true);
    // a word in a comment is no word of the code
    expect(pure(`// not read from process.env\nexport const a = 1;`)).toBe(true);
  });

  test("never one that can read anything but its imports", () => {
    for (const text of [
      `export const a = process.env.X;`,
      `import { readdirSync } from "node:fs";\nexport const a = readdirSync(".");`,
      `import { readdirSync } from "fs";\nexport const a = readdirSync(".");`,
      `import { file } from "bun";\nexport const a = file("x").size;`,
      `export const a = await Bun.file("list.txt").text();`,
      `export const a = Date.now();`,
      `export const a = Math.random();`,
      `const { random } = Math;\nexport const a = random();`,
      `const m = Math;\nexport const a = m.random();`,
      `export const a = await fetch("http://127.0.0.1:1/").catch(() => 1);`,
      `const load = (s: string) => import(s);\nexport const a = await load("./b.ts");`,
      `export const a = globalThis["pro" + "cess"];`,
      `export const a = import.meta.env;`,
      `export const a = \`\${process.env.X}\`;`,
      `export const a = [].constructor.constructor("return 1")();`,
      `import { defineEnv } from "borgo-framework";\nexport const a = defineEnv({});`,
      `import { env } from "borgo-framework";\nexport const a = env;`,
      `import * as borgo from "borgo-framework";\nexport const a = borgo;`,
      `import { defineI18n } from "borgo-framework";\nimport * as all from "borgo-framework";\nexport const a = all;`,
      `import "borgo-framework";\nexport const a = 1;`,
      `import { nothing } from "no-such-package";\nexport const a = nothing;`,
      `import { nothing } from "./no-such-file";\nexport const a = nothing;`,
      // what a list of impure names had not thought of
      `export const a = String(Temporal.Now.instant());`,
      `export const a = new Event("x").timeStamp;`,
      `export const a = new File([], "x").lastModified;`,
      `export const a = new Blob([]).size;`,
      `export const a = console.table;`,
      `export const a = new BroadcastChannel("x").name;`,
      `import { definePackages } from "borgo-framework";\nexport const a = definePackages([]);`,
      `import { definePwa } from "borgo-framework";\nexport const a = definePwa({});`,
    ]) {
      expect([text, pure(text)]).toEqual([text, false]);
    }
  });

  test("nor one bun makes something else of than its text says: a macro, an attribute, a pragma", () => {
    put("m.ts", `export const a = () => 1;`);
    put("t.ts", `export const a = 1;`);
    for (const text of [
      `import { a } from "./m" with { type: "macro" };\nexport default a();`,
      `import { a } from "./m" with {type:'macro'};\nexport default a();`,
      `import { a } from "macro:./m";\nexport default a();`,
      `import a from "./t.ts" with { type: "text" };\nexport default a;`,
      `export { a } from "./m" with\n{ type: "macro" };`,
    ]) {
      expect([text, pure(text)]).toEqual([text, false]);
    }
  });

  test("nor any, under settings of bun that change what a module is", () => {
    const conf = `export const a = 1;`;
    expect(pure(conf)).toBe(true);
    for (const [file, text] of [
      ["bunfig.toml", `[define]\nMARK = "1"\n`],
      ["bunfig.toml", `preload = ["./p.ts"]\n`],
      ["bunfig.toml", `[loader]\n".ts" = "text"\n`],
      ["bunfig.toml", `not toml [`],
      ["tsconfig.json", `{ "extends": "./base.json" }`],
      ["jsconfig.json", `{}`],
      ["package.json", `{ "bun": { "macros": {} } }`],
    ] as const) {
      put(file, text);
      expect([file, text, pure(conf)]).toEqual([file, text, false]);
      rmSync(join(app, file));
    }
    put("bunfig.toml", `[install]\nexact = true\n[test]\nroot = "test"\n`);
    expect(pure(conf)).toBe(true);
    process.env.BUN_OPTIONS = "--define MARK=1";
    try {
      expect(pure(conf)).toBe(false);
    } finally {
      delete process.env.BUN_OPTIONS;
    }
  });

  test("nor one that takes a file from outside the app, or from under a package.json of its own", () => {
    put("inner/package.json", `{ "imports": { "#x": "./x.ts" } }`);
    put("inner/a.ts", `export const a = 1;`);
    expect(pure(`export { a } from "./inner/a";`)).toBe(false);
    expect(pure(`export { a } from "../${app.split(/[\\/]/).at(-1)}-beside/a";`)).toBe(false);
  });

  test("the key moves with the version of a package it takes, and with its file", () => {
    const conf = `import { z } from "zod";\nexport const a = z;`;
    put("conf.ts", conf);
    put("node_modules/zod/index.js", `export const z = 1;`);
    put("node_modules/zod/package.json", `{ "name": "zod", "version": "4.0.0", "main": "index.js" }`);
    const first = pureKey(app, "conf.ts");
    expect(first).toBeString();
    put("node_modules/zod/package.json", `{ "name": "zod", "version": "4.0.1", "main": "index.js" }`);
    const second = pureKey(app, "conf.ts");
    expect(second).not.toBe(first);
    put("node_modules/zod/index.js", `export const z = 1234;`);
    expect(pureKey(app, "conf.ts")).not.toBe(second);
  });

  test("nor one whose import, two files away, can", () => {
    put("lib/a.ts", `export { b } from "./b";`);
    put("lib/b.ts", `export const b = 1;`);
    const conf = `import { b } from "./lib/a";\nexport const a = b;`;
    expect(pure(conf)).toBe(true);
    put("lib/b.ts", `export const b = process.pid;`);
    expect(pure(conf)).toBe(false);
  });

  test("the key moves with every file it reaches, and with where an import leads", () => {
    put("lib/a.js", `export const b = 1;`);
    put("conf.ts", `import { b } from "./lib/a";\nimport data from "./data.json";\nexport const a = [b, data];`);
    put("data.json", `{ "n": 1 }`);
    const first = pureKey(app, "conf.ts");
    expect(first).not.toBeNull();
    expect(pureKey(app, "conf.ts")).toBe(first);
    put("data.json", `{ "n": 2 }`);
    const second = pureKey(app, "conf.ts");
    expect(second).not.toBe(first);
    // a file that now answers for the same name
    put("lib/a.ts", `export const b = 1;`);
    expect(pureKey(app, "conf.ts")).not.toBe(second);
  });
});

describe("an answer kept", () => {
  test("is given back while nothing moved, and asked again once something did", async () => {
    put("conf.ts", `export const a = 1;`);
    let asked = 0;
    const ask = () => keptAnswer(app, "conf", () => pureKey(app, "conf.ts"), async () => ({ n: ++asked }));
    expect([await ask(), await ask()]).toEqual([{ n: 1 }, { n: 1 }]);
    put("conf.ts", `export const a = 2;`);
    expect(await ask()).toEqual({ n: 2 });
  });

  test("reaches the next render service of this session, and no other session", async () => {
    put("conf.ts", `export const a = 1;`);
    let asked = 0;
    const ask = () => keptAnswer(app, "conf", () => pureKey(app, "conf.ts"), async () => ++asked);
    await ask();
    saveKept();
    // another process
    forgetSession();
    expect(await ask()).toBe(1);
    process.env.BORGO_DEV_SECRET = "another-session";
    forgetSession();
    expect(await ask()).toBe(2);
    expect(readFileSync(join(app, DEV_MEMO), "utf8")).not.toContain("one-session");
  });

  test("a variable of the environment that changed is a reason to ask again", async () => {
    put("conf.ts", `export const a = 1;`);
    let asked = 0;
    const ask = () => keptAnswer(app, "conf", () => pureKey(app, "conf.ts"), async () => ++asked);
    await ask();
    saveKept();
    forgetSession();
    process.env.MEMO_PROBE = "1";
    try {
      expect(await ask()).toBe(2);
    } finally {
      delete process.env.MEMO_PROBE;
    }
  });

  test("a build that is not borgo dev's keeps nothing and asks for nothing kept", async () => {
    put("conf.ts", `export const a = 1;`);
    let asked = 0;
    const ask = () => keptAnswer(app, "conf", () => pureKey(app, "conf.ts"), async () => ++asked);
    await ask();
    saveKept();
    delete process.env.BORGO_DEV;
    forgetSession();
    expect([await ask(), await ask()]).toEqual([2, 3]);
  });

  test("not of a file saved while it was read, nor of a read that failed", async () => {
    put("conf.ts", `export const a = 1;`);
    let asked = 0;
    const ask = (meanwhile = () => {}) => keptAnswer(app, "conf", () => pureKey(app, "conf.ts"), async () => (meanwhile(), ++asked));
    await ask(() => put("conf.ts", `export const a = 2;`));
    // and at once taken back: the answer may be of the other text
    put("conf.ts", `export const a = 1;`);
    expect(await ask()).toBe(2);
    put("conf.ts", `export const a = 2;`);
    expect(await ask()).toBe(3);
    put("conf.ts", `export const a = 3;`);
    await expect(ask(() => { throw new Error("no"); })).rejects.toThrow("no");
    expect(await ask()).toBe(4);
  });

  // the whole road: a config file read by a bun of its own
  test("a config file is run once for two rebuilds, and again after an edit two imports away", async () => {
    put("lib/words.ts", `export const words = ["one"];`);
    put("conf.ts", `import { words } from "./lib/words";\nexport const conf = { words };`);
    const read = async () => {
      forgetSession();
      const from = performance.now();
      const value = (await readAppModule(app, "conf.ts", "m.conf ?? null"))!.value;
      saveKept();
      return { value, ms: performance.now() - from };
    };
    expect((await read()).value).toEqual({ words: ["one"] });
    const kept = await read();
    expect(kept.value).toEqual({ words: ["one"] });
    put("lib/words.ts", `export const words = ["two"];`);
    expect((await read()).value).toEqual({ words: ["two"] });
    // one that reads the disk is read again, whatever was saved
    put("list.txt", "a");
    put("conf.ts", `import { readFileSync } from "node:fs";\nexport const conf = readFileSync("list.txt", "utf8");`);
    expect((await read()).value).toBe("a");
    put("list.txt", "b");
    expect((await read()).value).toBe("b");
  }, 60_000);
});

describe("the stylesheet", () => {
  const old = () => new Date(Date.now() - 60_000);
  // utimes moves the mtime alone: the ctime is now, so a compile is kept only from two seconds on
  test("is compiled again when a file it was made of changes, or one appears beside it", async () => {
    put("style.scss", `@use "part";`);
    put("_part.scss", `a { b: c }`);
    for (const name of ["style.scss", "_part.scss"]) utimesSync(join(app, name), old(), old());
    let compiled = 0;
    const compile = () => keptStyles(app, "style.scss", async () => ({ css: `v${++compiled}`, files: [join(app, "style.scss"), join(app, "_part.scss")] }));
    // just written: which text the compile read is not known, so nothing is kept
    expect([await compile(), await compile()]).toEqual(["v1", "v2"]);
    await Bun.sleep(2_100);
    expect([await compile(), await compile(), await compile()]).toEqual(["v3", "v3", "v3"]);
    put("part.scss", `a { b: d }`);
    expect(await compile()).toBe("v4");
    put("_part.scss", `a { b: e }`);
    expect(await compile()).toBe("v5");
  }, 20_000);

  test("the key moves with a stylesheet added where an @use looks first, and there is none for one outside the app or under node_modules", () => {
    put("style.scss", `@use "parts/t";`);
    put("parts/t/_index.scss", `$x: 1;`);
    const files = [join(app, "style.scss"), join(app, "parts/t/_index.scss")];
    const first = stylesKey(app, files);
    expect(first).toBeString();
    put("parts/_t.scss", `$x: 2;`);
    expect(stylesKey(app, files)).not.toBe(first);
    rmSync(join(app, "parts/_t.scss"));
    put("notes.md", "x");
    expect(stylesKey(app, files)).toBe(first);
    for (const outside of [join(app, "../shared/_a.scss"), join(app, "node_modules/kit/_a.scss"), join(app, "public/_a.scss")]) expect(stylesKey(app, [...files, outside])).toBeNull();
  });
});
