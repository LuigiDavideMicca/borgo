// Who is followed when more than one React, or more than one way to it, is
// handed to react-contexts.ts in a process: one React has one tracker, by
// whichever name it comes, and a second React, or a second build of
// react-dom/server, is refused aloud. Each in a process of its own: what is
// followed is so for the life of one.
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { GEN } from "./ssr-string/engine";

const src = join(import.meta.dir, "../src");
const dir = join(GEN, `second-${process.pid}`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const at = createRequire(createRequire(import.meta.url).resolve("react-dom/package.json"));
mkdirSync(join(dir, "node_modules"), { recursive: true });
for (const name of ["react", "react-dom", "scheduler"]) cpSync(dirname(at.resolve(`${name}/package.json`)), join(dir, "node_modules", name), { recursive: true, dereference: true });
// borgo-framework as a package of another place would bring it: the two modules, and a state of their own
mkdirSync(join(dir, "borgo"));
for (const name of ["react-contexts.ts", "request-store.ts"]) cpSync(join(src, name), join(dir, "borgo", name));

let n = 0;
function said(body: string): unknown {
  const file = join(dir, `run${n++}.ts`);
  writeFileSync(file, `
    import { createRequire } from "node:module";
    const ours = createRequire(${JSON.stringify(import.meta.path)});
    const { reactContexts } = await import(${JSON.stringify(join(src, "react-contexts.ts"))});
    const { RequestStore, lost, drawnByReact } = await import(${JSON.stringify(join(src, "request-store.ts"))});
    const React = ours("react"), server = ours("react-dom/server");
    const other = () => { const from = createRequire(import.meta.url); if (from("react") === React) throw new Error("one copy"); return [from("react"), from("react-dom/server")]; };
    const lines = [], log = (line) => void lines.push(line);
    const visitor = new RequestStore();
    const who = () => visitor.here() ?? (lost() ? "refused" : "nobody");
    let waiting = [];
    const settle = () => { for (const ok of waiting.splice(0)) ok("row"); };
    // a page of bob's that waits, and is taken up from ada's request: whose is it, now and after an await?
    const bobs = async (React, contexts, init = {}, asks = who, as = visitor) => {
      const heard = [];
      const row = { then: (ok) => void waiting.push(ok) };
      const Asks = async () => { heard.push(asks()); await Bun.sleep(1); heard.push(asks()); return null; };
      const Waits = () => (React.use(row), React.createElement(Asks));
      const page = as.run("bob", async () => new Response(await contexts.render(React.createElement(Waits), init)).text());
      page.catch(() => {});
      await Bun.sleep(5);
      as.run("ada", settle);
      try { await page; } catch (error) { return error.message.includes("BORGO_E4213") ? "refused aloud" : error.message; }
      return heard.join();
    };
    const out = {};
    ${body}
    console.log("SAID " + JSON.stringify(out));
    process.exit(0);`);
  const done = Bun.spawnSync([process.execPath, file], { cwd: dir, env: { ...process.env, BORGO_HOST: "127.0.0.1" }, stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 30_000 });
  const line = /^SAID (.*)$/m.exec(done.stdout.toString())?.[1];
  if (!line) throw new Error(done.stdout.toString() + done.stderr.toString());
  return JSON.parse(line);
}

test("the namespace and the CommonJS exports of one React have one tracker, whichever comes and follows first", () => {
  for (const [a, b] of [["React", "space"], ["space", "React"]]) {
    expect(said(`
      const space = { ...React }, again = { ...server };
      const [first, second] = [reactContexts(${a}, server, log), reactContexts(${b}, again, log)];
      out.one = first === second;
      second.follow(true); first.follow(true);
      out.ready = [await first.ready(), await second.ready()];
      out.first = await bobs(${a}, first, { noClient: true });
      out.second = await bobs(${b}, second, { noClient: true });
      out.lines = lines;`)).toEqual({ one: true, ready: [null, null], first: "bob,bob", second: "bob,bob", lines: [] });
  }
});

const REFUSED = { first: "bob,bob", why: [null, true], page: "refused aloud", hydrates: "refused,refused", after: "bob,bob", lines: 1, broken: null };
const second = (React: string, server: string, follow = "second.follow(true); second.follow(true);") => `
  const first = reactContexts(React, server, log);
  first.follow(true);
  out.first = await bobs(React, first, { noClient: true });
  // (loaded only now: what is followed has not seen it)
  const [Second, build] = [${React}, ${server}];
  const second = reactContexts(Second, build, log);
  ${follow}
  out.why = [await first.ready(), (await second.ready())?.includes("BORGO_E4213") ?? null];
  out.page = await bobs(Second, second, { noClient: true });
  out.hydrates = await bobs(Second, second);
  out.after = await bobs(React, first, { noClient: true });
  out.lines = lines.length;
  out.broken = drawnByReact.broken;`;

test("another React that asks to be followed is refused aloud, and the pages of the first are as they were", () => {
  expect(said(second("other()[0]", "other()[1]"))).toEqual(REFUSED);
});
test("so is another build of react-dom/server with the same React", () => {
  expect(said(second("React", `ours("react-dom/server.edge")`))).toEqual(REFUSED);
});
test("one that draws without asking is told too, at its first page, and nothing in it is answered", () => {
  expect(said(second("other()[0]", "other()[1]", ""))).toEqual({ ...REFUSED, why: [null, null], page: "refused,refused" });
});
test("one whose drawing cannot be seen costs every answer: nobody can say what is its own", () => {
  const missing = `{ ...other()[0], __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: undefined }`;
  expect(said(second(missing, "other()[1]"))).toMatchObject({ first: "bob,bob", why: [expect.stringContaining("BORGO_E4213"), true], page: "refused aloud", after: "refused aloud", broken: expect.stringContaining("BORGO_E4213") });
});
test("a second React bundled into a file of its own, with a page under way when the first is followed, is nobody's there too", () => {
  expect(said(`
    const whole = await Bun.build({ entrypoints: [${JSON.stringify(join(import.meta.dir, "ssr-string/bundled-react.cjs"))}], target: "bun", root: ".", outdir: "./whole" });
    if (!whole.success) throw new Error(whole.logs.join());
    const [Second, build] = Object.values(createRequire(import.meta.url)(whole.outputs[0].path));
    if (Second === React) throw new Error("one copy");
    const first = reactContexts(React, server, log);
    const second = reactContexts(Second, build, log);
    const page = bobs(Second, second);
    first.follow(true);
    out.page = await page;
    out.first = await bobs(React, first, { noClient: true });`)).toEqual({ page: "refused,refused", first: "bob,bob" });
});
// (watched twice, a part inside a part would be taken for the one around it)
test("a React that is seen already is not watched a second time for a second build of its", () => {
  const { alone, beside } = said(`
    let parts = 0;
    drawnByReact.began = () => void parts++;
    const first = reactContexts(React, server, log);
    first.follow(true);
    await first.ready();
    const count = async () => { parts = 0; await bobs(React, first); return parts; };
    out.alone = await count();
    reactContexts(React, ours("react-dom/server.edge"), log).follow(true);
    out.beside = await count();`) as Record<string, number>;
  expect(alone).toBeGreaterThan(0);
  expect(beside).toBe(alone!);
});
test("cache() asks the React that came first to be followed, and no later one", () => {
  expect(said(`
    const first = reactContexts(React, server, log);
    reactContexts(...other(), log);
    drawnByReact.follow();
    out.first = await bobs(React, first, { noClient: true });
    out.lines = lines;`)).toEqual({ first: "bob,bob", lines: [] });
});

// borgo's state is a module's, and not the process's: a second copy of the package has its own, and its own tracker
test("two copies of borgo-framework over one React: each knows its own pages, and the other's are nobody's", () => {
  expect(said(`
    const copy = [await import("./borgo/react-contexts.ts"), await import("./borgo/request-store.ts")];
    if (copy[1].drawnByReact === drawnByReact) throw new Error("one state");
    const theirs = new copy[1].RequestStore();
    const whoTheirs = () => theirs.here() ?? (copy[1].lost() ? "refused" : "nobody");
    const [mine, their] = [reactContexts(React, server, log), copy[0].reactContexts(React, server, log)];
    mine.follow(true); their.follow(true);
    out.ready = [await mine.ready(), await their.ready()];
    for (const turn of [0, 1]) {
      out["mine" + turn] = await bobs(React, mine, { noClient: true });
      out["their" + turn] = await bobs(React, their, { noClient: true }, whoTheirs, theirs);
    }
    // a store of one copy, asked in a page the other draws
    out.across = [await bobs(React, their, { noClient: true }), await bobs(React, mine, { noClient: true }, whoTheirs, theirs)];
    out.lines = lines;`)).toEqual({ ready: [null, null], mine0: "bob,bob", their0: "bob,bob", mine1: "bob,bob", their1: "bob,bob", across: ["refused,refused", "refused,refused"], lines: [] });
});
