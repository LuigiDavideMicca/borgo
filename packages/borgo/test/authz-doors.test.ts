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
import { freePorts } from "../src/util";
import { WHO, permissionAppFiles, sitesPermissionFiles, type Who } from "./fixtures/permission-app";
import { removed, until } from "./patience";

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
    await proc.exited;
    await removed(dir);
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
    await removed(dir);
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
        // the page being left is asked whole, its own loader last
        const out = await ask(`/open/1?__borgo=props&__borgo_from=%2F${area}`, { cookie: true });
        expect([out.status, out.ran, out.body.includes(`${SECRET} of ${area}.interceptor`)]).toEqual([200, [`${area}.index`, `${area}.interceptor`], true]);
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
          // whatever closes the page being left, the navigation is answered as an ordinary one
          if (target === "/open/1") {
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
    await removed(app?.dir);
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
    }, 60_000);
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
    await removed(app?.dir);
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

// --- the app's own permission -------------------------------------------------------
//
// One Go function decides (docs/design/permissions.md), and every door asks
// it: an api route, a guard with all that stands behind one, a loader, an
// action, a server component, one that streams, and one among a client
// component's children. Asked here through the Go front of the app as it is
// deployed - `borgo build` and the binary it makes - by somebody who may, by
// somebody who may not, by one whose question fails and one whose question
// panics, and by nobody; under react-dom/server and with BORGO_ENGINE=2.

const REPO = join(import.meta.dir, "../../..");
type Served = { dir: string; log: string; env: Record<string, string | undefined>; proc: import("bun").Subprocess; base: string; cookies: Record<string, string>; said: () => string };

function permissionApp(engine: string, files = permissionAppFiles()) {
  const dir = mkdtempSync(join(APP_HOST, "borgo-doors-permit-"));
  cpSync(join(APP_HOST, "index.html"), join(dir, "index.html"));
  for (const file of ["go.mod", "main.go"]) cpSync(join(REPO, "e2e/fixtures/authz-doors", file), join(dir, file));
  cpSync(join(REPO, "go.sum"), join(dir, "go.sum"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const log = join(dir, "doors.log");
  writeFileSync(log, "");
  const env = {
    ...process.env,
    NODE_ENV: "production",
    BORGO_HOST: "127.0.0.1",
    BORGO_CSRF: "0",
    BORGO_ENGINE: engine || undefined,
    BORGO_SSR: undefined,
    SESSION_SECRET: "permission-doors-secret-0123456789abcdef",
    DOORS_LOG: log,
  };
  const run = (cmd: string[], timeout: number) => {
    const done = Bun.spawnSync(cmd, { cwd: dir, env, stdout: "pipe", stderr: "pipe", timeout });
    return { code: done.exitCode, said: done.stdout.toString() + done.stderr.toString() };
  };
  return { dir, log, env, run };
}

// `borgo start` is the parent of the front and the render service
async function endApp(dir: string, proc: Served["proc"] | null) {
  if (proc) {
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    else proc.kill("SIGINT");
    await Promise.race([proc.exited, Bun.sleep(15_000)]);
  }
  // Windows lets go of a file a moment after its process ends
  for (let i = 0; existsSync(dir) && i < 40; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      await Bun.sleep(250);
    }
  }
}

async function servePermissionApp(engine: string, files = permissionAppFiles(), command: "start" | "dev" = "start"): Promise<Served> {
  const { dir, log, env, run } = permissionApp(engine, files);
  if (command === "dev") Object.assign(env, { NODE_ENV: undefined });
  let proc: Served["proc"] | null = null;
  try {
    for (const [cmd, limit] of [[["go", "mod", "tidy"], 120_000], [[process.execPath, CLI, "build"], 240_000]] as const) {
      // borgo dev builds as it starts
      if (command === "dev" && cmd[0] !== "go") continue;
      const done = run([...cmd], limit);
      if (done.code !== 0) throw new Error(`${cmd.join(" ")} failed:\n${done.said}`);
    }
    const [port, apiPort] = await freePorts(2);
    const out = join(dir, "server.log");
    proc = Bun.spawn([process.execPath, CLI, command], { cwd: dir, env: { ...env, PORT: String(port), API_PORT: String(apiPort) }, stdin: "ignore", stdout: Bun.file(out), stderr: Bun.file(join(dir, "server.err")) });
    const said = () => [out, join(dir, "server.err")].map((file) => (existsSync(file) ? readFileSync(file, "utf8") : "")).join("\n");
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        if ((await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(5_000) })).ok) break;
      } catch {}
      if (Date.now() > deadline || proc.exitCode !== null) {
        throw new Error(`the permission app never answered:\n${said()}`);
      }
      await Bun.sleep(150);
    }
    const cookies: Record<string, string> = { "": "" };
    for (const who of WHO.filter(Boolean)) {
      const res = await fetch(`${base}/api/login/${who}`, { method: "POST" });
      cookies[who] = res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
      expect([who, res.status, cookies[who]!.startsWith("borgo_session=")]).toEqual([who, 200, true]);
    }
    return { dir, log, env, proc, base, cookies, said };
  } catch (error) {
    await endApp(dir, proc);
    throw error;
  }
}

for (const engine of ["", "2"]) {
  describe.skipIf(!able)(`the app's own permission, ${engine ? "BORGO_ENGINE=2" : "without BORGO_ENGINE"}`, () => {
    let app: Served | null = null;
    const lines = () => readFileSync(app!.log, "utf8").split("\n").filter(Boolean);

    async function ask(who: Who, path: string, init: { method?: string; headers?: Record<string, string>; body?: URLSearchParams } = {}) {
      const before = lines().length;
      const res = await fetch(`${app!.base}${path}`, {
        method: init.method ?? "GET",
        redirect: "manual",
        headers: { ...(app!.cookies[who] ? { Cookie: app!.cookies[who]! } : {}), ...(init.headers ?? {}) },
        ...(init.body ? { body: init.body } : {}),
        signal: AbortSignal.timeout(30_000),
      });
      const body = Buffer.from(await res.arrayBuffer()).toString("latin1");
      const head = [...res.headers].map(([name, value]) => `${name}: ${value}`).join("\n");
      const since = lines().slice(before);
      return {
        status: res.status,
        body,
        head,
        type: res.headers.get("content-type") ?? "",
        cache: res.headers.get("x-borgo-cache") ?? "",
        control: res.headers.get("cache-control"),
        ran: since.filter((line) => !line.startsWith("decide ")),
        decided: since.filter((line) => line.startsWith("decide ")),
      };
    }
    type Answer = Awaited<ReturnType<typeof ask>>;

    // nobody's but the visitor's: whatever a handler or middleware.ts said
    const isPrivate = (what: string, answer: Answer) => {
      expect([what, answer.status, answer.control, answer.control ? "" : answer.head]).toEqual([what, answer.status, "private, no-store", ""]);
      expect([what, /^([\w-]+-cache-control|surrogate-|cache-tag|expires|x-borgo-private|x-borgo-page)/im.test(answer.head)]).toEqual([what, false]);
    };
    // refused: nothing guarded ran, none of its words left, and the answer is nobody else's
    const refused = (what: string, answer: Answer) => {
      expect([what, answer.ran]).toEqual([what, []]);
      expect([what, answer.body.includes(SECRET) || answer.head.includes(SECRET)]).toEqual([what, false]);
      // another spelling of the address is sent on to the one, and nothing was
      // asked about it: 307 until the front has read the pages (hosts.go)
      if (answer.status === 308 || answer.status === 307) expect([what, answer.decided]).toEqual([what, []]);
      else isPrivate(what, answer);
    };
    const REFUSED: Who[] = ["bob", "eve", "mal", ""];
    // eve's question fails and mal's panics: nobody said no to them
    const open = (who: Who) => who === "eve" || who === "mal";
    const refusal = (who: Who) => (open(who) ? 503 : who ? 403 : 401);

    beforeAll(async () => {
      if (able) app = await servePermissionApp(engine);
    }, 400_000);
    afterAll(async () => {
      if (app) await endApp(app.dir, app.proc);
    }, 30_000);

    test("no asset holds the question, or an action only a guard or a loader names", () => {
      const assets = [...new Bun.Glob("public/assets/**/*.js").scanSync({ cwd: app!.dir })];
      expect(assets.length).toBeGreaterThan(5);
      const held = assets.filter((file) => /__borgo\/permit|borgo\.permissions|secret\.read|doc\.read/.test(readFileSync(join(app!.dir, file), "utf8")));
      expect(held).toEqual([]);
    });

    test("an api route: permit=, on= and borgo.Can", async () => {
      const yes = await ask("ada", "/api/secret");
      expect([yes.status, yes.ran]).toEqual([200, ["api.secret"]]);
      isPrivate("allowed", yes);
      expect((await ask("ada", "/api/docs/7")).ran).toEqual(["api.doc"]);
      const hidden = await ask("ada", "/api/docs/hidden");
      refused("one thing ada may not", hidden);
      expect([hidden.status, hidden.decided]).toEqual([403, ["decide ada doc.read hidden"]]);
      for (const who of REFUSED) {
        for (const path of ["/api/secret", "/api/docs/7", "/api/docs/%37"]) {
          const no = await ask(who, path);
          refused(`${who} ${path}`, no);
          expect([who, no.status, no.body.trim()]).toEqual([who, refusal(who), open(who) ? '{"error":"unavailable"}' : who ? '{"error":"forbidden"}' : '{"error":"unauthenticated"}']);
        }
        const asked = await ask(who, "/api/asked");
        refused(`${who} /api/asked`, asked);
        expect(asked.status).toBe(200);
      }
      isPrivate("asked, and allowed", await ask("ada", "/api/asked"));
    });

    test("a guard: the document, its props, props ahead, the action, the card, slots and interceptors", async () => {
      const yes = await ask("ada", "/p/7");
      expect([yes.status, yes.ran.sort(), yes.body.includes(`${SECRET} of p.page`)]).toEqual([200, ["p.page", "p.slot"], true]);
      isPrivate("allowed", yes);
      expect((await ask("ada", "/p/7", { method: "POST", body: new URLSearchParams({ name: "x" }) })).ran).toContain("p.action");
      expect((await ask("ada", "/p/7?__borgo=props&__borgo_from=%2Fpub")).body).toContain('"slot":"modal"');
      expect((await ask("ada", "/open/1?__borgo=props&__borgo_from=%2Fp")).ran).toEqual(["p.index", "p.interceptor"]);
      for (const who of REFUSED) {
        for (const path of ["/p/7", "/p", "/p/7/", "/p/%37", "/p/7?x=1", "/p/frozen"]) {
          const no = await ask(who, path);
          refused(`${who} ${path}`, no);
          expect([who, path, no.status === 307 ? 308 : no.status]).toEqual([who, path, path === "/p/7/" || path === "/p/%37" ? 308 : refusal(who)]);
          refused(`${who} HEAD ${path}`, await ask(who, path, { method: "HEAD" }));
          const props = `${path}${path.includes("?") ? "&" : "?"}__borgo=props`;
          refused(`${who} props ${path}`, await ask(who, props));
          refused(`${who} props ahead ${path}`, await ask(who, props, { headers: { "X-Borgo-Prefetch": "1" } }));
        }
        for (const path of ["/p/7", "/p/7?/default", "/p/7?__borgo=props"]) {
          refused(`${who} action ${path}`, await ask(who, path, { method: "POST", body: new URLSearchParams({ name: "x" }) }));
          refused(`${who} enhanced action ${path}`, await ask(who, path, { method: "POST", body: new URLSearchParams({ name: "x" }), headers: { Accept: "application/json", "X-Borgo-Action": "1" } }));
        }
        for (const path of ["/og/p/7.png", "/og/p.png"]) {
          const card = await ask(who, path);
          expect([who, path, card.ran, card.status === 200 && card.type === "image/png"]).toEqual([who, path, [], false]);
        }
        refused(`${who} intercepted into`, await ask(who, "/p/7?__borgo=props&__borgo_from=%2Fpub"));
        for (const from of ["/p", "/p/7", "/%70/7", "/pub/../p"]) {
          const out = await ask(who, `/open/1?__borgo=props&__borgo_from=${encodeURIComponent(from)}`);
          expect([who, from, out.ran, out.body.includes(SECRET)]).toEqual([who, from, [], false]);
        }
      }
    }, 60_000);

    test("a guard about one thing asks about the one in the address", async () => {
      expect((await ask("ada", "/docs/7")).ran).toEqual(["doc"]);
      const hidden = await ask("ada", "/docs/hidden");
      refused("hidden", hidden);
      expect([hidden.status, hidden.decided]).toEqual([403, ["decide ada doc.read hidden"]]);
      refused("hidden, as props, percent-encoded", await ask("ada", "/docs/%68idden?__borgo=props"));
      for (const who of REFUSED) refused(who, await ask(who, "/docs/7"));
    });

    test("a loader: the refusal as its answer, and what may be done among its props", async () => {
      expect((await ask("ada", "/loader")).ran).toEqual(["loader"]);
      const props = await ask("ada", "/props");
      expect([props.ran, props.body.includes(`${SECRET} of props`)]).toEqual([["props"], true]);
      isPrivate("props", props);
      // three questions in one request are one: the answer is remembered for it
      expect(props.decided).toEqual(["decide ada secret.read "]);
      expect((await ask("ada", "/props")).decided).toEqual(["decide ada secret.read "]);
      for (const who of REFUSED) {
        const no = await ask(who, "/loader");
        refused(`${who} loader`, no);
        expect([who, no.status]).toEqual([who, refusal(who)]);
        refused(`${who} loader props`, await ask(who, "/loader?__borgo=props"));
        for (const path of ["/props", "/props?__borgo=props"]) {
          const said = await ask(who, path);
          refused(`${who} ${path}`, said);
          expect([who, said.status]).toEqual([who, open(who) ? 503 : 200]);
        }
      }
    });

    test("a server component: at once, streamed, and among a client component's children", async () => {
      for (const page of ["server", "stream", "client", "waits"]) {
        const yes = await ask("ada", `/${page}`);
        // without BORGO_ENGINE a "use client" module is markup like any other,
        // and children it does not draw are never rendered
        const drawn = (page !== "client" && page !== "waits") || engine === "2";
        // (a page borgo's renderer hands to react-dom/server is drawn a second time)
        expect([page, yes.status, [...new Set(yes.ran)], yes.body.includes(`${SECRET} of ${page}`)]).toEqual([page, 200, drawn ? [page] : [], drawn]);
        if (drawn) isPrivate(page, yes);
        for (const who of REFUSED) {
          const no = await ask(who, `/${page}`);
          // the whole source: the templates and the page's script with it
          if (drawn) refused(`${who} ${page}`, no);
          expect([who, page, no.body.includes(SECRET)]).toEqual([who, page, false]);
          // one that streams had left when nobody answered
          const failed = open(who) && page !== "stream" && drawn;
          expect([who, page, no.status, no.body.includes(`<h1>${page}</h1>`)]).toEqual([who, page, failed ? 503 : 200, !failed]);
        }
      }
    });

    test("a list is one question, and one decision", async () => {
      const said = async (who: Who) => {
        const answer = await ask(who, "/each");
        isPrivate(`${who} each`, answer);
        return [JSON.parse(/<h1>(.*?)<\/h1>/.exec(answer.body)![1]!.replaceAll("&quot;", '"')), answer.decided];
      };
      expect(await said("ada")).toEqual([{ may: [true, false, true], shown: ["1", "3"] }, ["decide each ada doc.read 1,hidden,3"]]);
      for (const who of ["bob", ""] as Who[]) expect(await said(who)).toEqual([{ may: [false, false, false], shown: [] }, [`decide each ${who} doc.read 1,hidden,3`]]);
      // the list fails, and each is asked alone before the page gives up
      for (const who of ["eve", "mal"] as Who[]) {
        const none = await ask(who, "/each");
        expect([none.status, none.decided[0], none.decided.slice(1).sort()]).toEqual([503, `decide each ${who} doc.read 1,hidden,3`, ["1", "3", "hidden"].map((id) => `decide ${who} doc.read ${id}`)]);
      }
    });

    test("a question nobody answered is a 503 that says when to come again, at every door, and is kept by nobody", async () => {
      for (const who of ["eve", "mal"] as Who[]) {
        const asked: Array<[string, Parameters<typeof ask>[2]?]> = [
          ["/api/secret"],
          ["/p/7"],
          ["/p/7?__borgo=props"],
          ["/loader"],
          ["/props"],
          ["/props?__borgo=props"],
          ["/each"],
          ["/server"],
          ...(engine === "2" ? [["/client"] as [string]] : []),
          ["/held"],
          ["/slotted"],
          ["/slotted?__borgo=props"],
          ["/kept-loader"],
          ["/cdn/asked"],
          ["/acts", { method: "POST", body: new URLSearchParams({ a: "1" }) }],
          ["/acts", { method: "POST", body: new URLSearchParams({ a: "1" }), headers: { Accept: "application/json", "X-Borgo-Action": "1" } }],
        ];
        for (const [path, init] of asked) {
          const what = `${who} ${init?.method ?? "GET"} ${path}`;
          const answer = await ask(who, path, init);
          refused(what, answer);
          expect([what, answer.status, /^retry-after: 1$/im.test(answer.head), /store is down|nobody tested|secret\.read/.test(answer.body)]).toEqual([what, 503, true, false]);
          // the app's own error page, and what the action wrote before it
          if (["/props", "/server", "/held", "/slotted"].includes(path)) expect([what, answer.body.includes("<h1>trouble</h1>")]).toEqual([what, true]);
          if (path === "/acts") expect([what, /^set-cookie: mark=1/im.test(answer.head)]).toEqual([what, true]);
        }
        const caught = await ask(who, "/caught");
        refused(`${who} caught`, caught);
        expect([caught.status, caught.body.includes("ask again")]).toEqual([200, true]);
        // the page was on its way when it asked: a no, and said in the log
        const late = await ask(who, "/stream");
        refused(`${who} stream`, late);
        expect([late.status, late.body.includes("not for you")]).toEqual([200, true]);
      }
      // and who is told no is told no at the same doors
      for (const path of ["/props", "/server", "/held", "/slotted", "/caught"]) expect([path, (await ask("bob", path)).status, (await ask("ada", path)).status]).toEqual([path, 200, 200]);
      await until("the log's line of /stream", () => /GET \/stream\) was denied, not decided/.test(app!.said()));
      expect(app!.said()).toMatch(/permission secret\.read \(GET \/stream\) was denied, not decided: the store is down/);
    }, 60_000);

    test("an answer that has left for every cache lets nobody in any more, and the log names the route", async () => {
      for (const who of WHO) {
        const late = await ask(who, "/api/flushed");
        expect([who, late.status, late.ran, late.decided]).toEqual([who, 200, [], []]);
      }
      await until("the log's line of /api/flushed", () => /GET \/api\/flushed\) was denied, not decided/.test(app!.said()));
      expect(app!.said()).toMatch(/permission secret\.read \(GET \/api\/flushed\) was denied, not decided: the answer had already left/);
    });

    test("work that outlives its request asks about nobody", async () => {
      expect((await ask("ada", "/shared")).body).toContain("<h1>false</h1>");
      await Bun.sleep(300);
      expect((await ask("bob", "/shared")).body).toContain("<h1>false</h1>");
      await until("what the log says of it", () => app!.said().includes("the request it was asked in has ended"));
    });

    test("many at once: each is answered as itself", async () => {
      const paths = ["/stream", "/server", "/client", "/props"];
      const all = Array.from({ length: 80 }, (_, i) => ({ who: WHO[i % WHO.length]!, path: paths[i % paths.length]! }));
      const answers = await Promise.all(
        all.map(async ({ who, path }) => {
          const res = await fetch(`${app!.base}${path}`, { headers: app!.cookies[who] ? { Cookie: app!.cookies[who]! } : {}, signal: AbortSignal.timeout(30_000) });
          return { who, path, status: res.status, secret: (await res.text()).includes(SECRET) };
        }),
      );
      // a machine with too much to do says so with a 503, at the render queue or for want of time
      const busy = answers.filter(({ who, status }) => status === 503 && who !== "eve" && who !== "mal").length;
      expect(busy).toBeLessThan(answers.length / 2);
      for (const { who, path, status, secret } of answers) if (path !== "/client" || who !== "ada") expect([who, path, status, secret]).toEqual([who, path, status, who === "ada" && status !== 503]);
    }, 60_000);

    test("the page cache keeps no page that asked, and goes on keeping the others", async () => {
      for (const page of ["kept", "kept-loader", "kept-viaapi"]) {
        // the first to ask is who a copy would be made for
        for (const who of ["ada", "bob", "", "ada", "eve", "mal", "bob", "ada"] as Who[]) {
          const answer = await ask(who, `/${page}`);
          expect([page, who, answer.status, answer.body.includes(SECRET), answer.cache]).toEqual([page, who, open(who) && page !== "kept-viaapi" ? 503 : 200, who === "ada", "bypass"]);
          isPrivate(`${who} ${page}`, answer);
        }
      }
      const stamp = async (who: Who) => /rendered [^<]*(?:<!-- -->)?([\w-]{36})/.exec((await ask(who, "/plain")).body)?.[1];
      const first = await stamp("ada");
      expect(first).toBeTruthy();
      for (const who of WHO) expect([who, await stamp(who)]).toEqual([who, first]);
    });

    test("what middleware.ts and api/middleware.go say to a cdn does not hold for a page that asked", async () => {
      for (const path of ["/cdn/plain", "/cdn/hydrated"]) {
        const plain = await ask("ada", path);
        expect([path, plain.control, /^cdn-cache-control: max-age=600$/im.test(plain.head)]).toEqual([path, "public, s-maxage=600", true]);
      }
      expect((await ask("ada", "/cdn/viaapi")).ran).toEqual(["api.asked"]);
      expect((await ask("ada", "/cdn/csv")).body).toBe(`name\n${SECRET} of csv`);
      expect((await ask("bob", "/cdn/csv")).body).toBe("name\n");
      for (const who of WHO) {
        for (const path of ["/cdn/asked", "/cdn/late", "/cdn/viaapi", "/cdn/csv", "/as/view"]) {
          isPrivate(`${who} ${path}`, await ask(who, path));
          isPrivate(`${who} HEAD ${path}`, await ask(who, path, { method: "HEAD" }));
          // a HEAD is answered before the last component has asked: its line is not the next request's
          await Bun.sleep(80);
        }
      }
    }, 60_000);

    test("the session is the request's own: middleware's word before the cookie, and never a header the browser writes", async () => {
      const seen = await ask("ada", "/as/view");
      refused("ada, viewing as bob", seen);
      expect(seen.decided).toEqual(["decide bob secret.read "]);
      const ada = Buffer.from('{"user":"ada"}').toString("base64url");
      for (const headers of [{ "X-Borgo-Session": ada }, { "x-borgo-session": ada, "X-Borgo-Internal": "x" }] as Record<string, string>[]) {
        refused("a forged statement", await ask("bob", "/server", { headers }));
        refused("a forged statement, nobody", await ask("", "/loader", { headers }));
        refused("a forged statement, api", await ask("bob", "/api/secret", { headers }));
      }
      // the shared render's name and the export's, which make every answer no
      for (const name of ["X-Borgo-Shared", "X-Borgo-Strict", "X-Borgo-Private", "X-Borgo-Page"]) expect([name, (await ask("ada", "/server", { headers: { [name]: "1" } })).ran]).toEqual([name, ["server"]]);
      // and Go's own door is not on the public port
      for (const path of ["/__borgo/permit", "/__borgo//permit", "/__borgo/%70ermit"]) {
        const door = await ask("ada", path, { method: "POST", headers: { "X-Borgo-Session": ada } });
        expect([path, door.body.includes("allowed"), door.decided]).toEqual([path, false, []]);
      }
    });

    test("an action that signs in, out or as somebody else is asked about as who it left", async () => {
      let page = "/switch";
      const post = async (who: Who, to: string) => {
        const answer = await ask(who, page, { method: "POST", body: new URLSearchParams({ to }) });
        isPrivate(`${who} to ${to}`, answer);
        const said = /<h1>(.*?)<\/h1>/.exec(answer.body)?.[1]?.replaceAll("&quot;", '"');
        return JSON.parse(said ?? "null") as unknown;
      };
      expect(await post("ada", "")).toEqual({ may: false, before: true, after: false });
      expect(await post("ada", "bob")).toEqual({ may: false, before: true, after: false });
      expect(await post("", "ada")).toEqual({ may: true, before: false, after: true });
      expect(await post("bob", "ada")).toEqual({ may: true, before: false, after: true });
      // where api/middleware.go says who one is, it says so of the new cookie too
      page = "/low/switch";
      expect(await post("", "ada")).toEqual({ may: false, before: false, after: false });
      expect(await post("ada", "ada")).toEqual({ may: false, before: false, after: false });
      expect(await post("ada", "")).toEqual({ may: false, before: false, after: false });
      // and a session ended on the server, whose cookie nobody wrote
      for (page of ["/revoke", "/same/revoke"]) {
        try {
          expect([page, await post("ada", "")]).toEqual([page, { may: false, before: true, after: false }]);
        } finally {
          await fetch(`${app!.base}/api/restore/ada`, { method: "POST" });
        }
      }
    });

    test("nobody gains a right within a response that a request of theirs would not have", async () => {
      const post = async (who: Who, path: string, fields: Record<string, string> = {}, headers: Record<string, string> = {}) => {
        const answer = await ask(who, path, { method: "POST", body: new URLSearchParams(fields), headers });
        const said = /<h1>(.*?)<\/h1>/.exec(answer.body)?.[1]?.replaceAll("&quot;", '"');
        return JSON.parse(said ?? "null") as unknown;
      };
      // api/middleware.go lowers what comes from a form: it is a form still
      expect(await post("ada", "/post/switch", { to: "ada" })).toEqual({ may: false, before: false, after: false });
      const jar = (who: Who, line: string, cookie = "") => post(who, "/jar/page", { line }, cookie ? { Cookie: [app!.cookies[who], cookie].filter(Boolean).join("; ") } : {});
      // a cookie counts where the browser would send it back to this page
      expect(await jar("", "kid=ada; Path=/")).toEqual({ may: true, before: false, after: true });
      expect(await jar("", "kid=ada; Path=/admin")).toEqual({ may: false, before: false, after: false });
      expect(await jar("", "kid=ada; Path=/; Domain=other.example")).toEqual({ may: false, before: false, after: false });
      expect(await jar("", "__Host-kid=ada; Path=/")).toEqual({ may: false, before: false, after: false });
      expect(await jar("ada", "kid=; Path=/admin; Max-Age=0", "kid=bob")).toEqual({ may: false, before: false, after: false });
      // which of two it is only the browser knows
      const said = app!.said().length;
      expect(await jar("", "kid=ada; Path=/", "kid=bob")).toEqual({ may: false, before: false, after: false });
      await Bun.sleep(100);
      expect(app!.said().slice(said)).toContain("only the browser knows whether it is the same cookie");
      // the same person in either case
      expect(await jar("ada", "theme=dark; Path=/", "theme=light")).toEqual({ may: true, before: true, after: true });
    });

    test("an api call that was given up on may have been carried out", async () => {
      try {
        const answer = await ask("ada", "/same/slow", { method: "POST", body: new URLSearchParams() });
        expect(answer.body.replaceAll("&quot;", '"')).toContain('{"may":false,"before":true,"gaveUp":true,"after":false}');
        // the middleware runs again for the questions, and nothing counts it twice
        expect(answer.ran.filter((line) => line.startsWith("middleware POST /same/slow"))).toHaveLength(1);
      } finally {
        await fetch(`${app!.base}/api/restore/ada`, { method: "POST" });
      }
    });

    test("rows that each ask are one question", async () => {
      const answer = await ask("ada", "/rows");
      expect([answer.body.match(/<li>/g)?.length, answer.body.includes("hidden")]).toEqual([299, false]);
      expect(answer.decided).toHaveLength(1);
      expect((await ask("bob", "/rows")).body).not.toContain("<li>");
      expect((await ask("eve", "/rows")).body).not.toContain("<li>");
    });

    test("a loader sees no key of the two processes", async () => {
      const said = (await ask("ada", "/headers")).body.replaceAll("&quot;", '"');
      expect(said).toContain('"key":false');
      expect(said).not.toContain("x-borgo-internal");
    });

    test("a question that is wrong is a no", async () => {
      const wrong = await ask("ada", "/wrong");
      expect(wrong.body).toContain(JSON.stringify(Array(9).fill(false)));
      expect(wrong.decided).toEqual([]);
      expect(app!.said()).toContain("the app declares no such action");
    });
  });
}

for (const command of ["start", "dev"] as const) {
  describe.skipIf(!able)(`the app's own permission by site and language, under borgo ${command}`, () => {
    let app: Served | null = null;
    beforeAll(async () => {
      if (able) app = await servePermissionApp("", sitesPermissionFiles(), command);
    }, 400_000);
    afterAll(async () => {
      if (app) await endApp(app.dir, app.proc);
    }, 30_000);
    const ask = async (who: Who, host: string, path: string, headers: Record<string, string> = {}) => {
      const before = readFileSync(app!.log, "utf8").length;
      const res = await fetch(`${app!.base}${path}`, { redirect: "manual", headers: { Host: host, ...(app!.cookies[who] ? { Cookie: app!.cookies[who]! } : {}), ...headers }, signal: AbortSignal.timeout(60_000) });
      const body = await res.text();
      return { status: res.status, secret: body.includes(SECRET), control: res.headers.get("cache-control"), decided: readFileSync(app!.log, "utf8").slice(before).split("\n").filter((line) => line.startsWith("decide ")) };
    };

    test("the first page of the process is answered as any other, though nothing had imported the question yet", async () => {
      expect(await ask("ada", "other.test", "/en/loader")).toEqual({ status: 200, secret: true, control: "private, no-store", decided: ["decide ada on other at other.test"] });
    }, 90_000);

    test("the decision knows the site the front chose, in every language, and no name the client only wrote", async () => {
      for (const lang of ["en", "it"]) {
        for (const page of ["loader", "viaapi"]) {
          for (const suffix of ["", "?__borgo=props"]) {
            const path = `/${lang}/${page}${suffix}`;
            const at = async (host: string, headers?: Record<string, string>) => [path, await ask("ada", host, path, headers)];
            const said = (secret: boolean, decided: string) => [path, { status: 200, secret, control: "private, no-store", decided: [`decide ada on ${decided}`] }];
            expect(await at("other.test")).toEqual(said(true, "other at other.test"));
            expect(await at("www.other.test")).toEqual(said(false, "other at www.other.test"));
            expect(await at("family.test", { "X-Forwarded-Host": "other.test", "X-Borgo-Site": "other" })).toEqual(said(false, "family at family.test"));
            expect(await at("localhost", { "X-Borgo-Site": "other" })).toEqual(said(false, "family at family.test"));
          }
        }
      }
      expect((await ask("ada", "nobody.test", "/en/loader")).status).toBe(421);
      for (const who of ["bob", "eve", ""] as Who[]) expect([who, (await ask(who, "other.test", "/en/loader")).secret]).toEqual([who, false]);
    }, 90_000);

    if (command === "dev")
      test("borgo dev's log says why a question was not decided", async () => {
        await ask("eve", "other.test", "/en/loader");
        expect(app!.said()).toContain("the store is down");
      }, 60_000);
  });
}

describe.skipIf(!able)("the app's own permission, built", () => {
  test("borgo export writes no page that asks, and says why", async () => {
    const { dir, log, run } = permissionApp("");
    try {
      const tidy = run(["go", "mod", "tidy"], 120_000);
      expect([tidy.code, tidy.said]).toEqual([0, expect.any(String)]);
      const { code, said } = run([process.execPath, CLI, "export"], 240_000);
      expect(code).toBe(1);
      for (const page of ["server", "stream"]) expect([page, new RegExp(`/${page}\\s+it asks for a permission`).test(said)]).toEqual([page, true]);
      expect(said).toMatch(/\/p\/frozen\s[^\n]*skipped/);
      expect(existsSync(join(dir, "dist/site"))).toBe(false);
      // nobody was asked about: an export is no visitor's
      expect(readFileSync(log, "utf8")).toBe("");
      expect(said).not.toContain(SECRET);
    } finally {
      await endApp(dir, null);
    }
  }, 380_000);

  // each of these would ship the check, or its answer, to who is checked
  const HYDRATED = `import { can } from "borgo-framework/permissions";
export default function Page() {
  return <h1 onClick={() => can("secret.read")}>page</h1>;
}
`;
  const CASES: Record<string, { files: Record<string, string>; names: string; engine?: string }> = {
    "a page that hydrates": { files: { "pages/bad.tsx": HYDRATED }, names: "pages/bad.tsx imports borgo-framework/permissions" },
    "a module such a page draws": {
      files: { "components/Bad.tsx": HYDRATED, "pages/bad.tsx": `import Bad from "../components/Bad";\nexport default () => <Bad />;\n` },
      names: "components/Bad.tsx imports borgo-framework/permissions",
    },
    "an island": {
      files: { "islands/Bad.tsx": HYDRATED, "pages/bad.tsx": `import { Island } from "borgo-framework";\nimport Bad from "../islands/Bad";\nexport const hydrate = false;\nexport default () => <Island component={Bad} />;\n` },
      names: "islands/Bad.tsx imports borgo-framework/permissions",
    },
    'a "use client" module of a server page': {
      files: { "components/Bad.tsx": `"use client";\n${HYDRATED}`, "pages/bad.tsx": `import Bad from "../components/Bad";\nexport const hydrate = false;\nexport default () => <Bad />;\n` },
      names: "components/Bad.tsx imports borgo-framework/permissions",
      engine: "2",
    },
    "the file itself, by its path": {
      files: { "pages/bad.tsx": HYDRATED.replace("borgo-framework/permissions", "../../../../packages/borgo/src/permissions") },
      names: "borgo-framework/permissions, and is sent to the browser",
    },
    "a page, where the build refuses a question nobody waits for": {
      files: { "pages/bad.tsx": `import { can as may } from "borgo-framework/permissions";\nexport const loader = async () => ({ secret: may("secret.read") ? 1 : 0 });\nexport default () => null;\n` },
      names: 'pages/bad.tsx:2:46 may("secret.read") is a promise here',
    },
    "an entry of client/": { files: { "client/bad.ts": `import { can } from "borgo-framework/permissions";\naddEventListener("click", () => can("secret.read"));\n` }, names: "borgo's permissions.ts runs on the server alone" },
  };
  for (const [name, { files, names, engine }] of Object.entries(CASES)) {
    test(`the build refuses the import in ${name}`, async () => {
      const { dir, run } = permissionApp(engine ?? "");
      try {
        for (const [file, text] of Object.entries(files)) {
          mkdirSync(dirname(join(dir, file)), { recursive: true });
          writeFileSync(join(dir, file), text);
        }
        run(["go", "mod", "tidy"], 120_000);
        const { code, said } = run([process.execPath, CLI, "build"], 240_000);
        expect([code === 0, said.includes(names), said]).toEqual([false, true, expect.any(String)]);
      } finally {
        await endApp(dir, null);
      }
    }, 380_000);
  }
});
