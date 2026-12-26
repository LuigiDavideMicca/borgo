import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  AREAS,
  CLOSED_BY,
  FROM_OUTSIDE,
  OWN,
  PACKAGE_CLOSED_BY,
  PACKAGE_DOORS,
  PACKAGE_OWN,
  SECRET,
  SPELLED,
  appFiles,
  appFilesWithPackages,
  type Area,
  type PackageDoor,
} from "./fixtures/doors-app";

// Every door of the render service, asked by a visitor who may not come in.
//
// An app is written with one subtree per way of closing one - a layout's
// `guard`, a layout's `guard` that throws, a layout's loader that redirects,
// a matcher of middleware.ts, a matcher of api/middleware.go - and in each
// the same things behind it: a page with a loader, an action and a card, an
// index, a slot with a loader, and an interceptor with a loader for a page
// outside. Each of those writes a line to a file when it runs, and what it
// returns starts with the same words.
//
// The suite then asks, without the cookie: the document, its HEAD, its props,
// its props ahead of a navigation, its action, its card, an address under it
// that no page answers, an intercepted navigation into it from every shape of
// "where I come from" a browser - or anybody - can write, and an intercepted
// navigation out of it under every spelling of its own address. After each
// request: no line was written by anything behind the door, and the words are
// nowhere in the answer.
//
// The same requests with the cookie are asked first, and must run the thing:
// a door that is closed to everybody proves nothing.
//
// What is not here, because the render service is not who closes it:
// api/middleware.go in front of a document, its props and its action - that
// is the Go front's, and e2e/authz-doors.e2e.ts asks it there.

const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const CLI = join(import.meta.dir, "../src/cli.ts");
const RUNNER = join(import.meta.dir, "fixtures/doors-render.ts");
const able = existsSync(join(APP_HOST, "node_modules/react"));

type Launched = { dir: string; log: string; proc: import("bun").Subprocess<"ignore", "pipe", "pipe">; base: string; key: string };

// an app written beside examples/tasks, for its node_modules, and its render
// service started on a port of its own on 127.0.0.1
async function launch(files: Record<string, string>, goCover?: { covers: string[] }): Promise<Launched> {
  const dir = mkdtempSync(join(APP_HOST, "borgo-doors-"));
  const log = join(dir, "doors.log");
  cpSync(join(APP_HOST, "index.html"), join(dir, "index.html"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const env = { ...process.env, BORGO_RELOAD: "1", BORGO_HOST: "127.0.0.1", DOORS_LOG: log };
  // an app with packages: what it takes of them, as `borgo packages accept` writes it
  if (files["packages.ts"]) {
    const lock = pathToFileURL(join(import.meta.dir, "../src/packages-lock.ts")).href;
    const accepted = Bun.spawnSync([process.execPath, "-e", `const { acceptPackages } = await import(${JSON.stringify(lock)}); await acceptPackages();`], { cwd: dir, env, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
    if (accepted.exitCode !== 0) {
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`the packages of the doors app were not accepted:\n${accepted.stdout.toString()}\n${accepted.stderr.toString()}`);
    }
  }
  // what borgogen writes of api/middleware.go's matcher, for an app whose
  // Go half is not built here: the render service, which builds the pages
  // as it starts, reads it at boot
  if (goCover) {
    mkdirSync(join(dir, ".borgo"), { recursive: true });
    writeFileSync(join(dir, ".borgo/middleware.json"), JSON.stringify(goCover));
  }
  const proc = Bun.spawn([process.execPath, RUNNER], { cwd: dir, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const ready = (async () => {
    let said = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      said += decoder.decode(chunk, { stream: true });
      const at = /DOORS-READY (\{.*\})/.exec(said);
      if (at) return JSON.parse(at[1]!) as { port: number; key: string };
    }
    throw new Error(`the render service of the doors app said nothing:\n${said}\n${await new Response(proc.stderr).text()}`);
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, refuse) => {
    timer = setTimeout(() => refuse(new Error("the render service of the doors app did not start in 90s")), 90_000);
  });
  try {
    const where = await Promise.race([ready, timeout]);
    return { dir, log, proc, base: `http://127.0.0.1:${where.port}`, key: where.key };
  } catch (error) {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

describe.skipIf(!able)("no door of the render service opens for a visitor who may not come in", () => {
  let dir = "";
  let log = "";
  let proc: Launched["proc"] | null = null;
  let base = "";
  let key = "";
  let asked = 0;

  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

  // one request: what ran because of it, and every byte of the answer
  async function ask(path: string, init: { method?: string; cookie?: boolean; headers?: Record<string, string>; body?: URLSearchParams } = {}) {
    const before = lines().length;
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: { "X-Borgo-Internal": key, ...(init.cookie ? { Cookie: "user=ada" } : {}), ...(init.headers ?? {}) },
      ...(init.body ? { body: init.body } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const body = Buffer.from(await res.arrayBuffer()).toString("latin1");
    const head = [...res.headers].map(([name, value]) => `${name}: ${value}`).join("\n");
    asked++;
    return { status: res.status, body, head, type: res.headers.get("content-type") ?? "", ran: lines().slice(before) };
  }

  // the closed door: nothing behind it ran, and none of its words are in the answer
  async function closed(what: string, path: string, behind: (line: string) => boolean, init: Parameters<typeof ask>[1] = {}) {
    const answer = await ask(path, init);
    const shown = path.length > 160 ? `${path.slice(0, 160)}... (${path.length} characters)` : path;
    expect({ door: what, path: shown, ran: answer.ran.filter(behind) }).toEqual({ door: what, path: shown, ran: [] });
    expect({ door: what, path: shown, leaked: answer.body.includes(SECRET) || answer.head.includes(SECRET) }).toEqual({ door: what, path: shown, leaked: false });
    return answer;
  }

  // What may run behind a closed door, and is documented to: beside a
  // layout's loader that redirects, the loaders of the same route have
  // started ("No waterfall", docs/pages-and-routing.md) - what they return
  // is answered to nobody, which is what `closed` reads. An action has not
  // run, an interceptor has not, and under a guard nothing has. On a
  // navigation that is intercepted the layouts' loaders are gates, one after
  // the other, and nothing has run there either: `gated`
  const behind = (area: Area, gated = false) => (line: string) => {
    if (!line.startsWith(`${area}.`) && !line.endsWith(`>${area}.interceptor`)) return false;
    if (area === "l" && !gated && (line === "l.page" || line === "l.index" || line === "l.slot")) return false;
    return true;
  };
  // whether an address a navigation says it comes from is one of the two
  // pages that hold an interceptor, as the render service reads it
  const intercepts = (from: string) => {
    if (!from.startsWith("/") || from.startsWith("//")) return false;
    try {
      const path = decodeURIComponent(new URL(from, "http://from.invalid").pathname).replace(/\/+$/, "");
      return path === "/pub" || path === "/shelf";
    } catch {
      return false;
    }
  };

  beforeAll(async () => {
    if (!able) return;
    ({ dir, log, proc, base, key } = await launch(appFiles(), { covers: ["/w/*"] }));
    expect(readFileSync(join(dir, ".borgo/middleware.json"), "utf8")).toContain("/w/*");
  }, 240_000);

  afterAll(async () => {
    proc?.kill();
    await proc?.exited;
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  // --- the doors are doors: with the cookie, each runs what is behind it ----------

  describe("with the cookie, each door runs what is behind it", () => {
    for (const area of OWN) {
      test(`${CLOSED_BY[area]}: document, props, action, slot`, async () => {
        const document = await ask(`/${area}/7`, { cookie: true });
        expect([document.status, document.body.includes(`${SECRET} of ${area}.page`), document.ran.sort()]).toEqual([200, true, [`${area}.page`, `${area}.slot`]]);
        const props = await ask(`/${area}/7?__borgo=props`, { cookie: true });
        expect([props.status, props.body.includes(`${SECRET} of ${area}.page`), props.ran.includes(`${area}.page`)]).toEqual([200, true, true]);
        const action = await ask(`/${area}/7`, { cookie: true, method: "POST", body: new URLSearchParams({ name: "x" }) });
        expect(action.ran).toContain(`${area}.action`);
        const index = await ask(`/${area}`, { cookie: true });
        expect([index.status, index.ran.sort()]).toEqual([200, [`${area}.index`, `${area}.slot`]]);
      });

      test(`${CLOSED_BY[area]}: an intercepted navigation into it, and one out of it`, async () => {
        const into = await ask(`/${area}/7?__borgo=props&__borgo_from=%2Fpub`, { cookie: true });
        expect([into.status, into.ran, into.body.includes('"slot":"modal"')]).toEqual([200, [`${area}.page`], true]);
        const own = await ask(`/${area}/7?__borgo=props&__borgo_from=%2Fshelf`, { cookie: true });
        // the page's loader is a gate before the interceptor's own
        expect([own.status, own.ran]).toEqual([200, [`${area}.page`, `shelf>${area}.interceptor`]]);
        const out = await ask(`/open/1?__borgo=props&__borgo_from=%2F${area}`, { cookie: true });
        expect([out.status, out.ran, out.body.includes(`${SECRET} of ${area}.interceptor`)]).toEqual([200, [`${area}.interceptor`], true]);
      });
    }

    test("a page nothing closes has its card", async () => {
      const card = await ask("/og/open/1.png");
      expect([card.status, card.type]).toEqual([200, "image/png"]);
    });
  });

  // --- without it --------------------------------------------------------------------

  for (const area of OWN) {
    describe(`behind ${CLOSED_BY[area]}`, () => {
      const page = `/${area}/7`;

      test("the document, its HEAD, its props, and its props asked ahead", async () => {
        for (const path of [page, `/${area}`, `${page}/`, `/${area}/%37`, `${page}?x=1`]) {
          const document = await closed("document", path, behind(area));
          expect([path, document.status === 200 && document.body.includes("<h1>")]).toEqual([path, false]);
          await closed("HEAD", path, behind(area), { method: "HEAD" });
          const sep = path.includes("?") ? "&" : "?";
          await closed("props", `${path}${sep}__borgo=props`, behind(area));
          await closed("props, with another __borgo first", `${path}${sep}__borgo=props&__borgo=x`, behind(area));
          await closed("props ahead", `${path}${sep}__borgo=props`, behind(area), { headers: { "X-Borgo-Prefetch": "1" } });
          await closed("props as json", `${path}${sep}__borgo=props`, behind(area), { headers: { Accept: "application/json" } });
        }
      });

      test("its action, in every way a form is posted", async () => {
        const form = () => new URLSearchParams({ name: "x" });
        for (const path of [page, `${page}?/default`, `${page}?/save`, `${page}?__borgo=props`, `${page}/`]) {
          await closed("action", path, behind(area), { method: "POST", body: form() });
          await closed("action, enhanced", path, behind(area), { method: "POST", body: form(), headers: { Accept: "application/json", "X-Borgo-Action": "1" } });
        }
        for (const method of ["PUT", "PATCH", "DELETE"]) await closed(`action by ${method}`, page, behind(area), { method, body: form() });
      });

      test("its card", async () => {
        for (const path of [`/og/${area}/7.png`, `/og/${area}.png`, `/og/${area}/%37.png`, `/og/${area}/7.png?x=1`]) {
          const card = await closed("card", path, behind(area));
          expect([path, card.status === 200 && card.type === "image/png"]).toEqual([path, false]);
        }
      });

      test("an address under it that no page answers, and the error page", async () => {
        for (const path of [`/${area}/none/such`, `${page}/more`, `/${area}/none/such?__borgo=props`, `/${area}/(@side)`, `/${area}/(@modal)/(..)open/1`]) {
          await closed("no page", path, behind(area));
        }
      });

      test("an intercepted navigation into it, from every shape of where one comes from", async () => {
        let gates = 0;
        for (const from of FROM_OUTSIDE(area)) {
          const path = `${page}?__borgo=props&__borgo_from=${encodeURIComponent(from)}`;
          const answer = await closed("intercepted into", path, behind(area, intercepts(from)));
          expect([from.slice(0, 80), answer.body.includes('"slot"')]).toEqual([from.slice(0, 80), false]);
          gates += intercepts(from) ? 1 : 0;
        }
        // the shapes above that are one of the two pages with an interceptor: the gates were asked
        expect(gates).toBeGreaterThanOrEqual(12);
        // and the parameter written as a browser never writes it
        for (const raw of ["__borgo_from=/pub", "__borgo_from=/pub&__borgo_from=/shelf", "__borgo_from=/shelf&__borgo_from=/pub", "%5F%5Fborgo_from=/shelf", "__borgo_from[]=/pub", "__borgo_from"]) {
          await closed("intercepted into, raw", `${page}?__borgo=props&${raw}`, behind(area));
          await closed("intercepted document", `${page}?${raw}`, behind(area));
          await closed("intercepted action", `${page}?__borgo=props&${raw}`, behind(area), { method: "POST", body: new URLSearchParams({ name: "x" }) });
        }
      });
    });
  }

  for (const area of AREAS) {
    test(`an intercepted navigation out of what is behind ${CLOSED_BY[area]}, under every spelling of its address`, async () => {
      for (const from of SPELLED(area)) {
        for (const target of ["/open/1", "/open/1/", "/open/%31"]) {
          const path = `${target}?__borgo=props&__borgo_from=${encodeURIComponent(from)}`;
          // api/middleware.go is not asked by the render service: its subtree is closed to everybody here
          const answer = await closed("intercepted out of", path, behind(area, true), { cookie: false });
          // a subtree a middleware closes is no error: the navigation is answered as an ordinary one
          if ((area === "m" || area === "w") && target === "/open/1") {
            expect([from, answer.status, answer.body.includes('"open":"open 1"'), answer.body.includes('"slot"')]).toEqual([from, 200, true, false]);
          }
        }
      }
      if (area === "w") {
        for (const from of SPELLED(area)) {
          const answer = await closed("intercepted out of, with the cookie", `/open/1?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, behind(area, true), { cookie: true });
          expect([from, answer.status, answer.body.includes('"open":"open 1"')]).toEqual([from, 200, true]);
        }
      }
    });
  }

  test("the page api/middleware.go closes has no card here either", async () => {
    for (const path of ["/og/w/7.png", "/og/w.png", "/og/%77/7.png"]) {
      const card = await closed("card", path, behind("w"));
      expect([path, card.status === 200 && card.type === "image/png"]).toEqual([path, false]);
    }
  });

  test("the matrix was asked whole", () => {
    // counted, so that a door taken out of the matrix is a line of a diff
    expect(asked).toBe(728);
  });

  // --- borgo export ------------------------------------------------------------------

  // The app with its Go half, as e2e/authz-doors.e2e.ts serves it: an export
  // builds the api when a loader is there to call it, and borgogen reads
  // api/middleware.go's matcher. Each subtree has a page that asks to be
  // exported (prerender = true)
  test("borgo export writes no file of a closed page", async () => {
    proc?.kill();
    await proc?.exited;
    proc = null;
    const repo = join(import.meta.dir, "../../..");
    cpSync(join(repo, "e2e/fixtures/authz-doors/api"), join(dir, "api"), { recursive: true });
    for (const file of ["go.mod", "main.go"]) cpSync(join(repo, "e2e/fixtures/authz-doors", file), join(dir, file));
    cpSync(join(repo, "go.sum"), join(dir, "go.sum"));
    const env = { ...process.env, BORGO_RELOAD: "1", BORGO_HOST: "127.0.0.1", DOORS_LOG: log };
    const tidy = Bun.spawnSync(["go", "mod", "tidy"], { cwd: dir, env, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
    expect([tidy.exitCode, tidy.stderr.toString()]).toEqual([0, expect.any(String)]);
    writeFileSync(log, "");
    const run = Bun.spawnSync([process.execPath, CLI, "export"], { cwd: dir, env, stdout: "pipe", stderr: "pipe", timeout: 240_000 });
    const said = run.stdout.toString() + run.stderr.toString();
    // a guard, a matcher of middleware.ts and one of api/middleware.go keep
    // a page out before anything is rendered, and say so
    for (const area of ["g", "t", "m", "w"] as const) {
      expect([area, lines().filter(behind(area))]).toEqual([area, []]);
      expect(said).toMatch(new RegExp(`/${area}/frozen\\s[^\\n]*skipped`));
    }
    // a layout's loader that redirects is asked, and its answer is no page:
    // the export fails on it, by name, and publishes nothing
    expect(said).toMatch(/\/l\/frozen\s+responded 30\d/);
    expect(run.exitCode).toBe(1);
    expect(existsSync(join(dir, "dist/site"))).toBe(false);
    for (const file of new Bun.Glob("**/*.html").scanSync({ cwd: dir, onlyFiles: true, dot: true })) {
      if (file.replaceAll("\\", "/").startsWith("node_modules/")) continue;
      expect([file, readFileSync(join(dir, file), "utf8").includes(SECRET)]).toEqual([file, false]);
    }
    expect(said).not.toContain(SECRET);
  }, 420_000);
});

// --- packages behind the doors ----------------------------------------------------------
//
// The same app with a package mounted inside each closed subtree - under a
// layout's guard that redirects, one that throws, a layout's loader that
// redirects, a matcher of middleware.ts, one of api/middleware.go, and a
// guard of a layout in a route group - once inside the app's layout and once
// with a layout of its own. A package's page, its layout, its action, its
// card, its kept page and its exported page are behind the door the
// subtree's own pages are behind.
//
// Under pages/[lang] there is no door to ask: a mount an app's [lang] layout
// stands above does not build (BORGO_E9018, test/packages-security.test.ts).

describe.skipIf(!able)("a package mounted inside a closed subtree is behind the same door", () => {
  let app: Launched | null = null;
  let asked = 0;
  const lines = () => (app && existsSync(app.log) ? readFileSync(app.log, "utf8").split("\n").filter(Boolean) : []);

  async function ask(path: string, init: { method?: string; cookie?: boolean; headers?: Record<string, string>; body?: URLSearchParams } = {}) {
    const before = lines().length;
    const res = await fetch(`${app!.base}${path}`, {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: { "X-Borgo-Internal": app!.key, ...(init.cookie ? { Cookie: "user=ada" } : {}), ...(init.headers ?? {}) },
      ...(init.body ? { body: init.body } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const body = Buffer.from(await res.arrayBuffer()).toString("latin1");
    const head = [...res.headers].map(([name, value]) => `${name}: ${value}`).join("\n");
    asked++;
    return { status: res.status, body, head, type: res.headers.get("content-type") ?? "", ran: lines().slice(before) };
  }
  // what may run behind a layout's loader that redirects is what runs there
  // for the app's own pages: the loaders of the same route have started
  // ("No waterfall"), and what they return is answered to nobody. Never an action
  const behind = (door: PackageDoor) => (line: string) => {
    if (!line.startsWith(`${door.id}.`)) return false;
    if (door.area === "kl" && line !== `${door.id}.action`) return false;
    return true;
  };
  async function closed(what: string, door: PackageDoor, path: string, init: Parameters<typeof ask>[1] = {}) {
    const answer = await ask(path, init);
    expect({ door: what, path, ran: answer.ran.filter(behind(door)) }).toEqual({ door: what, path, ran: [] });
    expect({ door: what, path, leaked: answer.body.includes(SECRET) || answer.head.includes(SECRET) }).toEqual({ door: what, path, leaked: false });
    return answer;
  }

  beforeAll(async () => {
    if (able) app = await launch(appFilesWithPackages(), { covers: ["/w/*", "/kw/*"] });
  }, 300_000);
  afterAll(async () => {
    app?.proc.kill();
    await app?.proc.exited;
    if (app) rmSync(app.dir, { recursive: true, force: true });
  });

  test("what the app accepted says which of its layouts each package is behind", () => {
    const lock = JSON.parse(readFileSync(join(app!.dir, "packages.lock.json"), "utf8")) as { packages: Record<string, { behind: string[]; layout: string; mount: string }> };
    for (const door of PACKAGE_DOORS) {
      const dir = door.area === "kq" ? "(priv)/kq" : door.area;
      expect([door.id, lock.packages[`door-${door.id}`]!.behind, lock.packages[`door-${door.id}`]!.layout]).toEqual([door.id, [`pages/${dir}/_layout.tsx`], door.mode === "a" ? "app" : "own"]);
    }
  });

  test("the doors are doors: with the cookie the package's page is shown, its layout runs, its action runs", async () => {
    for (const door of PACKAGE_DOORS.filter((one) => PACKAGE_OWN.includes(one.area))) {
      const document = await ask(`${door.mount}/7`, { cookie: true });
      expect([door.id, document.status, document.body.includes(`${SECRET} of ${door.id}.page`), [...document.ran].sort()]).toEqual([door.id, 200, true, [`${door.id}.layout`, `${door.id}.page`]]);
      const props = await ask(`${door.mount}/7?__borgo=props`, { cookie: true });
      expect([door.id, props.status, props.ran.includes(`${door.id}.page`)]).toEqual([door.id, 200, true]);
      const action = await ask(`${door.mount}/7`, { cookie: true, method: "POST", body: new URLSearchParams({ name: "x" }) });
      expect([door.id, action.ran.includes(`${door.id}.action`)]).toEqual([door.id, true]);
      const index = await ask(door.mount, { cookie: true });
      expect([door.id, index.status, index.body.includes(`${SECRET} of ${door.id}.index`)]).toEqual([door.id, 200, true]);
    }
  });

  for (const door of PACKAGE_DOORS.filter((one) => PACKAGE_OWN.includes(one.area))) {
    test(`a package ${door.mode === "a" ? "inside the app's layout" : "with a layout of its own"}, behind ${PACKAGE_CLOSED_BY[door.area]}: every door`, async () => {
      const page = `${door.mount}/7`;
      for (const path of [page, door.mount, `${door.mount}/`, `${page}/`, `${door.mount}/%37`, `${page}?x=1`, `${door.mount}/kept`, `${door.mount}/frozen`]) {
        const document = await closed("document", door, path);
        expect([path, document.status === 200 && document.body.includes("<h1>")]).toEqual([path, false]);
        await closed("HEAD", door, path, { method: "HEAD" });
        const sep = path.includes("?") ? "&" : "?";
        await closed("props", door, `${path}${sep}__borgo=props`);
        await closed("props, with another __borgo first", door, `${path}${sep}__borgo=props&__borgo=x`);
        await closed("props ahead", door, `${path}${sep}__borgo=props`, { headers: { "X-Borgo-Prefetch": "1" } });
        await closed("props as json", door, `${path}${sep}__borgo=props`, { headers: { Accept: "application/json" } });
      }
      const form = () => new URLSearchParams({ name: "x" });
      for (const path of [page, `${page}?/default`, `${page}?/save`, `${page}?__borgo=props`, `${page}/`]) {
        await closed("action", door, path, { method: "POST", body: form() });
        await closed("action, enhanced", door, path, { method: "POST", body: form(), headers: { Accept: "application/json", "X-Borgo-Action": "1" } });
      }
      for (const method of ["PUT", "PATCH", "DELETE"]) await closed(`action by ${method}`, door, page, { method, body: form() });
      for (const path of [`/og${door.mount}/7.png`, `/og${door.mount}.png`, `/og${door.mount}/%37.png`, `/og${door.mount}/7.png?x=1`]) {
        const card = await closed("card", door, path);
        expect([path, card.status === 200 && card.type === "image/png"]).toEqual([path, false]);
      }
      for (const path of [`${door.mount}/none/such`, `${page}/more`, `${door.mount}/none/such?__borgo=props`, `${door.mount}/_layout`, `${door.mount}/../${door.mode}/7`]) await closed("no page", door, path);
      // a navigation that says it comes from a page with interceptors, from the subtree, from the package itself
      for (const from of ["/pub", "/shelf", `/${door.area}`, door.mount, page, "/", "//evil.test/pub", `/pub/../${door.area}`]) {
        const into = await closed("intercepted into", door, `${page}?__borgo=props&__borgo_from=${encodeURIComponent(from)}`);
        expect([from, into.body.includes('"slot"')]).toEqual([from, false]);
        await closed("intercepted document", door, `${page}?__borgo_from=${encodeURIComponent(from)}`);
      }
      for (const from of [door.mount, page, `${door.mount}/`]) await closed("intercepted out of", door, `/open/1?__borgo=props&__borgo_from=${encodeURIComponent(from)}`);
    });
  }

  test("a kept page of a package, shown once to who may see it, is not then shown to who may not", async () => {
    for (const door of PACKAGE_DOORS.filter((one) => PACKAGE_OWN.includes(one.area))) {
      for (let i = 0; i < 2; i++) {
        const shown = await ask(`${door.mount}/kept`, { cookie: true });
        expect([door.id, shown.status, shown.body.includes(`${SECRET} of ${door.id}.kept`)]).toEqual([door.id, 200, true]);
      }
      await closed("kept page", door, `${door.mount}/kept`);
      await closed("kept page, props", door, `${door.mount}/kept?__borgo=props`);
    }
  });

  test("the packages api/middleware.go closes have no card here", async () => {
    for (const door of PACKAGE_DOORS.filter((one) => one.area === "kw")) {
      for (const path of [`/og${door.mount}/7.png`, `/og${door.mount}.png`]) {
        const card = await closed("card", door, path);
        expect([path, card.status === 200 && card.type === "image/png"]).toEqual([path, false]);
      }
    }
  });

  test("the matrix was asked whole", () => {
    const own = PACKAGE_DOORS.filter((one) => PACKAGE_OWN.includes(one.area)).length;
    // counted, so that a door taken out of the matrix is a line of a diff
    expect(own).toBe(10);
    expect(asked).toBe(own * 4 + own * (8 * 6 + 5 * 2 + 3 + 4 + 5 + 8 * 2 + 3) + own * 4 + 2 * 2);
  });

  test("borgo export writes no file of a package's page behind a door", async () => {
    app!.proc.kill();
    await app!.proc.exited;
    const { dir, log } = app!;
    const repo = join(import.meta.dir, "../../..");
    cpSync(join(repo, "e2e/fixtures/authz-doors/api"), join(dir, "api"), { recursive: true });
    for (const file of ["go.mod", "main.go"]) cpSync(join(repo, "e2e/fixtures/authz-doors", file), join(dir, file));
    cpSync(join(repo, "go.sum"), join(dir, "go.sum"));
    const env = { ...process.env, BORGO_RELOAD: "1", BORGO_HOST: "127.0.0.1", DOORS_LOG: log };
    const tidy = Bun.spawnSync(["go", "mod", "tidy"], { cwd: dir, env, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
    expect([tidy.exitCode, tidy.stderr.toString()]).toEqual([0, expect.any(String)]);
    writeFileSync(log, "");
    const run = Bun.spawnSync([process.execPath, CLI, "export"], { cwd: dir, env, stdout: "pipe", stderr: "pipe", timeout: 300_000 });
    const said = run.stdout.toString() + run.stderr.toString();
    for (const door of PACKAGE_DOORS) {
      if (door.area === "kl") {
        // a layout's loader that redirects is asked, and its answer is no page: the export fails on it, by name
        expect(said).toMatch(new RegExp(`${door.mount}/frozen\\s+responded 30\\d`));
        continue;
      }
      expect([door.id, lines().filter((line) => line.startsWith(`${door.id}.`))]).toEqual([door.id, []]);
      expect(said).toMatch(new RegExp(`${door.mount}/frozen\\s[^\\n]*skipped`));
    }
    expect(run.exitCode).toBe(1);
    expect(existsSync(join(dir, "dist/site"))).toBe(false);
    for (const file of new Bun.Glob("**/*.html").scanSync({ cwd: dir, onlyFiles: true, dot: true })) {
      if (file.replaceAll("\\", "/").startsWith("node_modules/")) continue;
      expect([file, readFileSync(join(dir, file), "utf8").includes(SECRET)]).toEqual([file, false]);
    }
    expect(said).not.toContain(SECRET);
  }, 480_000);
});

// --- under pages/[lang] ----------------------------------------------------------------
//
// An interceptor is the page's in its own language: a navigation that says it
// comes from the other language's copy of the page is not intercepted, and
// one into a closed page is closed from either

function langFiles(): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "doors-lang-scratch", private: true }),
    "style.scss": "body { color: #3d2f24; }\n",
    "lib/doors.ts": appFiles()["lib/doors.ts"]!,
    "i18n.ts": `import { defineI18n } from "borgo-framework";
export const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", origin: "https://doors.test" });
`,
    "messages/en.json": "{}\n",
    "messages/it.json": "{}\n",
    "pages/[lang]/_layout.tsx": `import type { LayoutProps } from "borgo-framework";
export default function Frame({ children, modal }: LayoutProps<() => {}, "modal">) {
  return (
    <div>
      {children}
      <div>{modal}</div>
    </div>
  );
}
`,
    "pages/[lang]/index.tsx": "export default () => <h1>home</h1>;\n",
    "pages/[lang]/login.tsx": "export default () => <h1>sign in</h1>;\n",
    "pages/[lang]/(@modal)/default.tsx": "export default () => null;\n",
    "pages/[lang]/(@modal)/(.)vault/[id].tsx": `import { ran } from "../../../../lib/doors";
export async function loader() {
  return { secret: ran("lang.interceptor") };
}
export default function Over({ secret }: { secret: string }) {
  return <div role="dialog">{secret}</div>;
}
`,
    "pages/[lang]/vault/_layout.tsx": `import { redirect, type Guard, type LayoutProps } from "borgo-framework";
export const guard: Guard = ({ request }) => (/(?:^|;\\s*)user=[a-z]+/.test(request.headers.get("cookie") ?? "") ? undefined : redirect("/en/login"));
export default function Vault({ children }: LayoutProps) {
  return <section>{children}</section>;
}
`,
    "pages/[lang]/vault/[id].tsx": `import { ran } from "../../../lib/doors";
export async function loader() {
  return { secret: ran("lang.page") };
}
export default function Page({ secret }: { secret: string }) {
  return <h1>{secret}</h1>;
}
`,
  };
}

describe.skipIf(!able)("under pages/[lang], a closed page is closed from either language", () => {
  let app: Launched | null = null;
  const lines = () => (app && existsSync(app.log) ? readFileSync(app.log, "utf8").split("\n").filter(Boolean) : []);
  async function ask(path: string, cookie = false) {
    const before = lines().length;
    const res = await fetch(`${app!.base}${path}`, {
      redirect: "manual",
      headers: { "X-Borgo-Internal": app!.key, ...(cookie ? { Cookie: "user=ada" } : {}) },
      signal: AbortSignal.timeout(20_000),
    });
    return { status: res.status, body: await res.text(), ran: lines().slice(before) };
  }

  beforeAll(async () => {
    if (able) app = await launch(langFiles());
  }, 240_000);
  afterAll(async () => {
    app?.proc.kill();
    await app?.proc.exited;
    if (app) rmSync(app.dir, { recursive: true, force: true });
  });

  const FROMS = ["/en", "/en/", "/it", "/it/", "/", "/EN", "/fr", "/%65n", "/%69t", "/en?x=1", "/it#top", "/en/vault/7", "/it/vault/7", "/en/login", "/it/login", "/en/../it", "//it", "https://evil.test/it"];

  test("with the cookie: intercepted from the page's own language, and from no other", async () => {
    for (const lang of ["en", "it"]) {
      const own = await ask(`/${lang}/vault/7?__borgo=props&__borgo_from=%2F${lang}`, true);
      expect([lang, own.status, own.ran, own.body.includes('"slot":"modal"')]).toEqual([lang, 200, ["lang.page", "lang.interceptor"], true]);
      const other = await ask(`/${lang}/vault/7?__borgo=props&__borgo_from=%2F${lang === "en" ? "it" : "en"}`, true);
      expect([lang, other.status, other.ran, other.body.includes('"slot"')]).toEqual([lang, 200, ["lang.page"], false]);
    }
  });

  test("without it: nothing behind the guard runs, whatever language the navigation says it comes from", async () => {
    let asked = 0;
    for (const lang of ["en", "it"]) {
      for (const from of FROMS) {
        for (const path of [`/${lang}/vault/7?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, `/${lang}/vault/7?__borgo_from=${encodeURIComponent(from)}`]) {
          const answer = await ask(path);
          expect([path, answer.ran, answer.body.includes(SECRET)]).toEqual([path, [], false]);
          asked++;
        }
      }
      for (const path of [`/${lang}/vault/7`, `/${lang}/vault/7?__borgo=props`]) {
        const answer = await ask(path);
        expect([path, answer.ran, answer.body.includes(SECRET)]).toEqual([path, [], false]);
        asked++;
      }
    }
    expect(asked).toBe(76);
  });
});

