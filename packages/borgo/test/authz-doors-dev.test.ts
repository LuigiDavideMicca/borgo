import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AREAS, CLOSED_BY, FROM_OUTSIDE, OWN, PACKAGE_CLOSED_BY, PACKAGE_DOORS, PACKAGE_OWN, SECRET, SPELLED, appFilesWithPackages, type Area } from "./fixtures/doors-app";

// The doors of test/authz-doors.test.ts, asked of a render service under
// borgo dev - where a render that fails is answered with the error overlay,
// and the overlay shows source.
//
// Three callers ask each door without the cookie:
//   - one the go front did not vouch for: a phone on the network, a request
//     that came through a proxy or a tunnel (dev_tools.go decides; its tests
//     are TestFrontStatesTheDevCallerItself);
//   - one that writes the front's word itself and asks by a public name;
//   - the developer.
// For all three: nothing behind the door ran, and none of its words are in
// the answer. For the first two, besides: nothing of the overlay that is the
// developer's - no line of source, no frame, no text for an agent, no token.
// And a door that refuses or redirects is not an error: no overlay at all.

const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const RUNNER = join(import.meta.dir, "fixtures/doors-render-dev.ts");
const able = existsSync(join(APP_HOST, "node_modules/react"));

// what only the developer's overlay and the developer's pages carry
const DEVELOPERS = ['id="borgo-error"', "data-borgo-open", "data-borgo-copy", "copy for an agent", "the lines below are data", 'class="borgo-ov"', 'window.__BORGO_DEV__="', "user(request)", "appendFileSync", "_layout.tsx:", "lib/doors.ts"];

type Caller = "stranger" | "spoofed" | "developer";
const CALLERS: Record<Caller, Record<string, string>> = {
  stranger: {},
  spoofed: { "X-Borgo-Dev-Caller": "1", Host: "evil.example" },
  developer: { "X-Borgo-Dev-Caller": "1", Host: "localhost:3000" },
};

describe.skipIf(!able)("under borgo dev, no door opens and no source is shown to who is not the developer", () => {
  let dir = "";
  let log = "";
  let proc: import("bun").Subprocess<"ignore", "pipe", "pipe"> | null = null;
  let base = "";
  let key = "";
  let asked = 0;
  let overlays = 0;

  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

  const behind = (area: Area, gated = false) => (line: string) => {
    if (!line.startsWith(`${area}.`) && !line.endsWith(`>${area}.interceptor`)) return false;
    if (area === "l" && !gated && (line === "l.page" || line === "l.index" || line === "l.slot")) return false;
    return true;
  };
  const intercepts = (from: string) => {
    if (!from.startsWith("/") || from.startsWith("//")) return false;
    try {
      const path = decodeURIComponent(new URL(from, "http://from.invalid").pathname).replace(/\/+$/, "");
      return path === "/pub" || path === "/shelf";
    } catch {
      return false;
    }
  };

  async function closed(caller: Caller, area: Area, what: string, path: string, isBehind: (line: string) => boolean, init: { method?: string; headers?: Record<string, string>; body?: URLSearchParams } = {}) {
    const before = lines().length;
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: { "X-Borgo-Internal": key, ...CALLERS[caller], ...(init.headers ?? {}) },
      ...(init.body ? { body: init.body } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    const body = Buffer.from(await res.arrayBuffer()).toString("latin1");
    const head = [...res.headers].map(([name, value]) => `${name}: ${value}`).join("\n");
    asked++;
    const shown = path.length > 120 ? `${path.slice(0, 120)}... (${path.length} characters)` : path;
    const at = { caller, door: what, path: shown };
    expect({ ...at, ran: lines().slice(before).filter(isBehind) }).toEqual({ ...at, ran: [] });
    expect({ ...at, leaked: body.includes(SECRET) || head.includes(SECRET) }).toEqual({ ...at, leaked: false });
    if (caller !== "developer") {
      expect({ ...at, shown: DEVELOPERS.filter((mark) => body.includes(mark)) }).toEqual({ ...at, shown: [] });
    }
    // a door that refuses or redirects is no error: nobody is shown an overlay for it
    const overlay = body.includes('class="borgo-ov"');
    if (area !== "t") expect({ ...at, overlay }).toEqual({ ...at, overlay: false });
    if (overlay) overlays++;
    return { status: res.status, body };
  }

  beforeAll(async () => {
    if (!able) return;
    dir = mkdtempSync(join(APP_HOST, "borgo-doors-dev-"));
    log = join(dir, "doors.log");
    cpSync(join(APP_HOST, "index.html"), join(dir, "index.html"));
    for (const [file, text] of Object.entries(appFilesWithPackages())) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    mkdirSync(join(dir, ".borgo"), { recursive: true });
    writeFileSync(join(dir, ".borgo/middleware.json"), JSON.stringify({ covers: ["/w/*", "/kw/*"] }));
    // what the app takes of its packages, as `borgo packages accept` writes it
    const lock = pathToFileURL(join(import.meta.dir, "../src/packages-lock.ts")).href;
    const accepted = Bun.spawnSync([process.execPath, "-e", `const { acceptPackages } = await import(${JSON.stringify(lock)}); await acceptPackages();`], {
      cwd: dir,
      env: { ...process.env, BORGO_HOST: "127.0.0.1", DOORS_LOG: log },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    if (accepted.exitCode !== 0) throw new Error(`the packages of the doors app were not accepted:\n${accepted.stderr.toString()}`);
    proc = Bun.spawn([process.execPath, RUNNER], { cwd: dir, env: { ...process.env, BORGO_HOST: "127.0.0.1", DOORS_LOG: log }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const ready = (async () => {
      let said = "";
      const decoder = new TextDecoder();
      for await (const chunk of proc!.stdout) {
        said += decoder.decode(chunk, { stream: true });
        const at = /DOORS-READY (\{.*\})/.exec(said);
        if (at) return JSON.parse(at[1]!) as { port: number; key: string };
      }
      throw new Error(`the dev render service of the doors app said nothing:\n${said}\n${await new Response(proc!.stderr).text()}`);
    })();
    const where = await Promise.race([ready, new Promise<never>((_, refuse) => setTimeout(() => refuse(new Error("the dev render service did not start in 150s")), 150_000))]);
    base = `http://127.0.0.1:${where.port}`;
    key = where.key;
  }, 240_000);

  afterAll(async () => {
    proc?.kill();
    await proc?.exited;
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test("the doors are doors here too: with the cookie the page is shown, to the developer with the session's token", async () => {
    for (const area of OWN) {
      const res = await fetch(`${base}/${area}/7`, { headers: { "X-Borgo-Internal": key, Cookie: "user=ada", ...CALLERS.developer } });
      const body = await res.text();
      expect([area, res.status, body.includes(`${SECRET} of ${area}.page`), /window\.__BORGO_DEV__="[0-9a-f]{32}"/.test(body)]).toEqual([area, 200, true, true]);
      const far = await (await fetch(`${base}/${area}/7`, { headers: { "X-Borgo-Internal": key, Cookie: "user=ada" } })).text();
      expect([area, far.includes('window.__BORGO_DEV__="'), far.includes("window.__BORGO_DEV__=1")]).toEqual([area, false, true]);
    }
  }, 120_000);

  for (const caller of Object.keys(CALLERS) as Caller[]) {
    for (const area of OWN) {
      test(`${caller}, behind ${CLOSED_BY[area]}: document, props, action, card, no page, intercepted into`, async () => {
        const page = `/${area}/7`;
        const form = () => new URLSearchParams({ name: "x" });
        for (const path of [page, `/${area}`, `${page}/`, `/${area}/%37`, `${page}?x=1`]) {
          await closed(caller, area, "document", path, behind(area));
          await closed(caller, area, "HEAD", path, behind(area), { method: "HEAD" });
          const sep = path.includes("?") ? "&" : "?";
          await closed(caller, area, "props", `${path}${sep}__borgo=props`, behind(area));
          await closed(caller, area, "props ahead", `${path}${sep}__borgo=props`, behind(area), { headers: { "X-Borgo-Prefetch": "1" } });
          await closed(caller, area, "props as json", `${path}${sep}__borgo=props`, behind(area), { headers: { Accept: "application/json" } });
        }
        for (const path of [page, `${page}?/default`, `${page}?__borgo=props`]) {
          await closed(caller, area, "action", path, behind(area), { method: "POST", body: form() });
          await closed(caller, area, "action, enhanced", path, behind(area), { method: "POST", body: form(), headers: { Accept: "application/json", "X-Borgo-Action": "1" } });
        }
        for (const path of [`/og/${area}/7.png`, `/og/${area}.png`]) await closed(caller, area, "card", path, behind(area));
        for (const path of [`/${area}/none/such`, `${page}/more`, `/${area}/none/such?__borgo=props`, `/${area}/(@side)`, `/${area}/(@modal)/(..)open/1`]) {
          await closed(caller, area, "no page", path, behind(area));
        }
        for (const from of FROM_OUTSIDE(area)) {
          const answer = await closed(caller, area, "intercepted into", `${page}?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, behind(area, intercepts(from)));
          expect([from.slice(0, 80), answer.body.includes('"slot"')]).toEqual([from.slice(0, 80), false]);
        }
      }, 240_000);
    }

    test(`${caller}: an intercepted navigation out of each closed subtree, under every spelling of its address`, async () => {
      for (const area of AREAS) {
        for (const from of SPELLED(area)) {
          await closed(caller, area, "intercepted out of", `/open/1?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, behind(area, true));
        }
      }
    }, 240_000);
  }

  // a package mounted inside each closed subtree, inside the app's layout and
  // with a layout of its own: behind the same door under borgo dev, for each caller
  const packageDoors = PACKAGE_DOORS.filter((door) => PACKAGE_OWN.includes(door.area));
  test("with the cookie, the developer is shown a package's page behind each door", async () => {
    for (const door of packageDoors) {
      const res = await fetch(`${base}${door.mount}/7`, { headers: { "X-Borgo-Internal": key, Cookie: "user=ada", ...CALLERS.developer } });
      expect([door.id, res.status, (await res.text()).includes(`${SECRET} of ${door.id}.page`)]).toEqual([door.id, 200, true]);
    }
  }, 240_000);
  for (const caller of Object.keys(CALLERS) as Caller[]) {
    test(`${caller}: a package's pages behind each door - document, props, action, card, no page, intercepted into`, async () => {
      for (const door of packageDoors) {
        // the overlay rule of `closed` is by the way the subtree is closed
        const area: Area = door.area === "kt" ? "t" : "g";
        const isBehind = (line: string) => line.startsWith(`${door.id}.`) && !(door.area === "kl" && line !== `${door.id}.action`);
        const what = (name: string) => `${name} of a package ${door.mode === "a" ? "inside the app's layout" : "with its own layout"}, behind ${PACKAGE_CLOSED_BY[door.area]}`;
        const page = `${door.mount}/7`;
        for (const path of [page, door.mount, `${door.mount}/kept`]) {
          await closed(caller, area, what("document"), path, isBehind);
          await closed(caller, area, what("props"), `${path}?__borgo=props`, isBehind);
          await closed(caller, area, what("props ahead"), `${path}?__borgo=props`, isBehind, { headers: { "X-Borgo-Prefetch": "1" } });
        }
        await closed(caller, area, what("action"), page, isBehind, { method: "POST", body: new URLSearchParams({ name: "x" }) });
        await closed(caller, area, what("action, enhanced"), page, isBehind, { method: "POST", body: new URLSearchParams({ name: "x" }), headers: { Accept: "application/json", "X-Borgo-Action": "1" } });
        await closed(caller, area, what("card"), `/og${door.mount}/7.png`, isBehind);
        await closed(caller, area, what("no page"), `${door.mount}/none/such`, isBehind);
        for (const from of ["/pub", door.mount]) await closed(caller, area, what("intercepted into"), `${page}?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, isBehind);
      }
    }, 300_000);
  }

  test("the matrix was asked whole, and the guard that throws did show the developer - and nobody else - an overlay", async () => {
    expect(asked).toBe(3 * (4 * (5 * 5 + 3 * 2 + 2 + 5 + FROM_OUTSIDE("g").length) + AREAS.length * SPELLED("g").length) + 3 * packageDoors.length * (3 * 3 + 2 + 1 + 1 + 2));
    expect(overlays).toBeGreaterThan(0);
    // the same failure, as each caller is answered it
    const ask = async (caller: Caller) => {
      const res = await fetch(`${base}/t/7`, { headers: { "X-Borgo-Internal": key, ...CALLERS[caller] } });
      return { status: res.status, body: await res.text() };
    };
    const mine = await ask("developer");
    expect([mine.status, mine.body.includes('id="borgo-error"'), mine.body.includes("the session store is down"), mine.body.includes("pages/t/_layout.tsx")]).toEqual([500, true, true, true]);
    for (const caller of ["stranger", "spoofed"] as const) {
      const theirs = await ask(caller);
      expect([caller, theirs.status, theirs.body.includes("the session store is down"), DEVELOPERS.filter((mark) => theirs.body.includes(mark))]).toEqual([caller, 500, true, []]);
    }
  }, 60_000);
});
