// `borgo build --intarsio` and then plain `borgo start`: the server draws with the engine its build was made for
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canServe, removeApp, startApp, writeApp, type ServedApp } from "./served-app";

const CLI = join(import.meta.dir, "../src/cli.ts");
setDefaultTimeout(240_000);

const PACKAGE = { name: "engine-choice", private: true, type: "module" };
// a server page: react-dom writes a mark between two texts, Intarsio, whose server pages are never hydrated, none
const FILES = {
  "package.json": JSON.stringify(PACKAGE),
  "api/hello.go": 'package api\n\nimport "net/http"\n\n//borgo:route GET /api/hello\nfunc hello(w http.ResponseWriter, r *http.Request) { w.Write([]byte("hi")) }\n',
  "lib/word.ts": 'export const WORD = "first";\n',
  "pages/index.tsx": 'import { WORD } from "../lib/word";\nexport const hydrate = false;\nexport const loader = () => ({ pid: process.pid });\nexport default ({ pid }: any) => <main data-pid={pid}>word {WORD}</main>;\n',
  "pages/plain.tsx": 'import { WORD } from "../lib/word";\nexport const hydrate = false;\nexport const prerender = true;\nexport default () => <main>word {WORD}</main>;\n',
  "pages/hydrates.tsx": "export default () => <main>hydrated</main>;\n",
  "lib/drew.ts": 'import { appendFileSync } from "node:fs";\nexport const drew = (who: string) => appendFileSync("draws.log", who + "\\n");\n',
  "pages/counts.tsx": 'import { drew } from "../lib/drew";\nexport default () => { drew("hydrated"); return <ul>{["a", "b"].map((x) => <li>{x}</li>)}</ul>; };\n',
  "pages/server.tsx": 'import { drew } from "../lib/drew";\nexport const hydrate = false;\nexport default () => { drew("server"); return <main>word first<i>{new Error().stack?.includes("react-dom") ? "react-dom" : "Intarsio"}</i><b>{String(String(fetch).includes("marks"))}</b></main>; };\n',
};
const drawnBy = (html: string) => (/>word first<|>word second</.test(html) ? "intarsio" : /word <!-- -->/.test(html) ? "react" : html);
const page = async (base: string) => {
  const html = await fetch(base).then((res) => res.text());
  return { by: drawnBy(html), pid: /data-pid="(\d+)"/.exec(html)?.[1], word: /first|second/.exec(html.split("data-pid")[1]!)?.[0] };
};
// the renderer loads behind the first pages
const drawn = async (base: string, by: string) => {
  for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(100)) if ((await page(base)).by === by) return by;
  return (await page(base)).by;
};

describe.skipIf(!canServe)("an app whose build says its engine", () => {
  let app: Awaited<ReturnType<typeof writeApp>>;
  const borgo = (args: string[], env: Record<string, string> = {}) => {
    const done = Bun.spawnSync([process.execPath, CLI, ...args], { cwd: app.dir, env: { ...app.env, ...env }, stdin: "ignore", windowsHide: true, timeout: 120_000 });
    return { code: done.exitCode, said: done.stdout.toString() + done.stderr.toString() };
  };
  const build = (args: string[] = [], env: Record<string, string> = {}) => {
    const done = borgo(["build", ...args], env);
    if (done.code !== 0) throw new Error(done.said);
  };
  const record = () => (existsSync(join(app.dir, ".borgo/engine.json")) ? JSON.parse(readFileSync(join(app.dir, ".borgo/engine.json"), "utf8")) : null);
  const served = async (more: Record<string, string | undefined>, args: string[], ask: (app: ServedApp) => Promise<void>) => {
    const server = await startApp(app, more, args);
    try {
      await ask(server);
    } finally {
      await server.stop();
    }
  };

  beforeAll(async () => {
    app = await writeApp(FILES, { BORGO_ENGINE: undefined, BORGO_NAVIGATION: undefined, BORGO_SSR_STATIC: undefined });
    await app.run(["go", "mod", "tidy"], 120_000);
  });
  afterAll(() => removeApp(app.dir));

  test("--intarsio at the build is all a start needs, in every render process, and no browser is sent the record", async () => {
    build(["--intarsio"]);
    expect(record()).toEqual({ version: 1, BORGO_ENGINE: "2", BORGO_SSR: "borgo", BORGO_SSR_STATIC: "", BORGO_NAVIGATION: "" });
    await served({ BORGO_RENDER_PROCESSES: "2", BORGO_SSR_STATS: join(app.dir, "stats") }, [], async (server) => {
      const seen = new Map<string, string>();
      for (const until = Date.now() + 30_000; Date.now() < until && [...seen.values()].filter((by) => by === "intarsio").length < 2; await Bun.sleep(50)) {
        const one = await page(server.base);
        seen.set(one.pid!, one.by);
      }
      expect([...seen.values()]).toEqual(["intarsio", "intarsio"]);
      // the pages that hydrate too, which look the same from whoever draws them
      for (let i = 0; i < 20; i++) await (await fetch(`${server.base}/hydrates`)).text();
      const routes = readdirSync(app.dir).filter((file) => /^stats\.\d+\.json$/.test(file)).map((file) => JSON.parse(readFileSync(join(app.dir, file), "utf8")).routes);
      expect(routes.some((one) => Object.entries(one).some(([key, by]) => key.includes("hydrates") && (by as { string: number }).string > 0))).toBe(true);
      for (const path of ["/.borgo/engine.json", "/engine.json", "/%2eborgo/engine.json", "/assets/../.borgo/engine.json", "/assets/%2e%2e/%2e%2e/.borgo/engine.json"]) {
        const res = await fetch(server.base + path, { redirect: "manual" });
        expect([path, res.status === 200, (await res.text()).includes("BORGO_ENGINE")]).toEqual([path, false, false]);
      }
      // nor is a request asked which engine draws it
      const asked = await fetch(`${server.base}/?engine=react&BORGO_SSR=react`, { headers: { "BORGO-SSR": "react", BORGO_SSR: "react", Cookie: "BORGO_SSR=react; engine=react" } });
      expect(drawnBy(await asked.text())).toBe("intarsio");
    });
  });

  test("what says something else than the build is refused by its name, and a damaged record is not guessed at", () => {
    for (const [env, args, words] of [
      [{ BORGO_SSR: "react" }, ["--intarsio"], 'BORGO_SSR is "react", and this build was made with BORGO_ENGINE=2 BORGO_SSR=borgo'],
      [{ BORGO_ENGINE: "0" }, [], 'BORGO_ENGINE is "0"'],
      [{ BORGO_NAVIGATION: "1" }, ["--intarsio"], "take BORGO_NAVIGATION out of its environment"],
    ] as const) {
      const done = borgo(["start", ...args], env);
      expect([done.code, done.said]).toEqual([1, expect.stringContaining(words)]);
    }
    const file = join(app.dir, ".borgo/engine.json");
    const whole = readFileSync(file, "utf8");
    for (const bad of ["", "{", whole.replace('"2"', '"9"'), whole + " ".repeat(5_000)]) {
      writeFileSync(file, bad);
      const done = borgo(["start"]);
      expect([bad, done.code, done.said]).toEqual([bad, 1, expect.stringContaining("run borgo build again [BORGO_E2007]")]);
    }
    writeFileSync(file, whole);
  });

  test("a server draws a page once, whatever its NODE_ENV: the second drawing is borgo dev's", async () => {
    const draws = () => readFileSync(join(app.dir, "draws.log"), "utf8").trim().split("\n");
    for (const env of [{ NODE_ENV: "staging" }, { NODE_ENV: "test", BORGO_DEV_COMPARE: "1" }, { NODE_ENV: "development", BORGO_DEV: "1" }]) {
      await served(env, [], async (server) => {
        for (let i = 0; i < 5; i++) await (await fetch(`${server.base}/server`)).text();
        await Bun.sleep(500);
        writeFileSync(join(app.dir, "draws.log"), "");
        const html = await (await fetch(`${server.base}/server`)).text();
        expect(html).toContain("Intarsio");
        // (the fetch of the app is the platform's: second-drawing.ts is not there)
        expect(html).toContain("<b>false</b>");
        await (await fetch(`${server.base}/counts`)).text();
        await Bun.sleep(1_000);
        expect([env, draws()]).toEqual([env, ["server", "hydrated"]]);
        expect(server.said()).not.toMatch(/BORGO_E4220|unique "key"|second time/);
      });
    }
  });

  test("BORGO_SSR=react starts a build of Intarsio's with react-dom's pages, and says once what that costs, after a reload too", async () => {
    await served({ BORGO_SSR: "react" }, [], async (server) => {
      const by = async () => /<i>(.*?)<\/i>/.exec(await (await fetch(`${server.base}/server`)).text())?.[1];
      expect(await by()).toBe("react-dom");
      build(["--intarsio"], { BORGO_NAVIGATION: "1" });
      expect(borgo(["reload"]).code).toBe(0);
      for (let i = 0; i < 5; i++) expect(await by()).toBe("react-dom");
      expect(server.said().match(/BORGO_SSR=react: react-dom\/server draws the pages/g)?.length).toBe(1);
      expect(server.said()).not.toMatch(/needs a build made with it/);
    });
    build(["--intarsio"]);
  });

  test("borgo reload: the processes there were keep their engine, and the new ones have the new build's", async () => {
    await served({ BORGO_RENDER_PROCESSES: "1" }, [], async (server) => {
      expect(await drawn(server.base, "intarsio")).toBe("intarsio");
      writeFileSync(join(app.dir, "lib/word.ts"), 'export const WORD = "second";\n');
      build();
      expect(record()).toBeNull();
      // built, and not served yet
      expect(await page(server.base)).toMatchObject({ by: "intarsio", word: "first" });
      const done = borgo(["reload"]);
      expect([done.code, done.said]).toEqual([0, expect.stringContaining("serving build")]);
      expect(await page(server.base)).toMatchObject({ by: "react", word: "second" });
      build([], { BORGO_ENGINE: "2" });
      expect(borgo(["reload"]).code).toBe(0);
      expect(await drawn(server.base, "intarsio")).toBe("intarsio");
      // a record nobody wrote refuses the reload, and the server goes on
      const file = join(app.dir, ".borgo/engine.json");
      const whole = readFileSync(file, "utf8");
      build([], { BORGO_ENGINE: "2" });
      writeFileSync(file, "{}");
      const refused = borgo(["reload"]);
      expect([refused.code, refused.said]).toEqual([1, expect.stringContaining("BORGO_E2007")]);
      writeFileSync(file, whole);
      expect((await page(server.base)).by).toBe("intarsio");
    });
  });

  test("package.json says it for every command, start --intarsio agrees or does not start, and a build that asks nothing leaves no word of it", async () => {
    writeFileSync(join(app.dir, "package.json"), JSON.stringify({ ...PACKAGE, borgo: { engine: "intarsio", navigation: true } }));
    build();
    expect(record()).toMatchObject({ BORGO_ENGINE: "2", BORGO_SSR: "borgo", BORGO_NAVIGATION: "1" });
    // the build is what a start follows, and an image may have been made with a flag: package.json is not asked again
    writeFileSync(join(app.dir, "package.json"), JSON.stringify(PACKAGE));
    await served({}, ["--intarsio"], async (server) => expect(await drawn(server.base, "intarsio")).toBe("intarsio"));
    writeFileSync(join(app.dir, "package.json"), JSON.stringify({ ...PACKAGE, borgo: { engin: "intarsio" } }));
    for (const command of ["build", "dev", "export"]) expect([command, borgo([command])]).toEqual([command, { code: 1, said: expect.stringMatching(/"engin", which is not a setting: write "borgo": .*\[BORGO_E2005\]/) }]);
    writeFileSync(join(app.dir, "package.json"), JSON.stringify(PACKAGE));
    build();
    expect(record()).toBeNull();
    const refused = borgo(["start", "--intarsio"]);
    expect([refused.code, refused.said]).toEqual([1, expect.stringContaining("run borgo build --intarsio, or start without the flag [BORGO_E2006]")]);
  });

  test("an export is drawn by the engine it is asked for", () => {
    for (const [args, by] of [[["--intarsio"], "intarsio"], [[], "react"]] as const) {
      const done = borgo(["export", ...args]);
      if (done.code !== 0) throw new Error(done.said);
      expect(drawnBy(readFileSync(join(app.dir, "dist/site/plain/index.html"), "utf8"))).toBe(by);
    }
  });

  // BORGO_LINK_DIR is refused on Windows
  test.skipIf(process.platform === "win32")("a render service alone, as in an image of its own, reads it from the build in it", async () => {
    build(["--intarsio"]);
    const link = { BORGO_LINK_DIR: join(app.dir, "link"), BORGO_INTERNAL_KEY: "k".repeat(48) };
    mkdirSync(link.BORGO_LINK_DIR, { mode: 0o700 });
    const render = Bun.spawn([process.execPath, CLI, "start", "--render"], { cwd: app.dir, env: { ...app.env, ...link }, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    try {
      await served(link, ["--front"], async (server) => expect(await drawn(server.base, "intarsio")).toBe("intarsio"));
    } finally {
      render.kill();
      await render.exited;
    }
  });

  test("a start that has to build makes the build it is asked for", async () => {
    rmSync(join(app.dir, ".borgo/build-mode"));
    await served({}, ["--intarsio"], async (server) => {
      expect(server.said()).toContain("rebuilding for production");
      expect(await drawn(server.base, "intarsio")).toBe("intarsio");
    });
    expect(record()).toMatchObject({ BORGO_ENGINE: "2", BORGO_SSR: "borgo" });
  });
});
