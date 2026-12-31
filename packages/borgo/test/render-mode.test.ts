import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isrPolicyTable } from "../src/isr";
import {
  INTERNAL_KEY_HEADER,
  INTERNAL_KEY_MIN_LEN,
  frontTopology,
  goFrontEnv,
  internalKeyRejects,
  renderEnv,
  renderProcesses,
  resolveSwitches,
} from "../src/util";

// the render half of the 0.30 topology: behind the go front, this process
// binds loopback and answers only requests carrying the key the front
// minted for this boot (front.go)

const key = "k".repeat(INTERNAL_KEY_MIN_LEN);

describe("render mode switches", () => {
  test("off by default, and off means the public front server as before", () => {
    const s = resolveSwitches({}, false);
    expect(s.render).toBe(false);
  });

  // no port to fall back to: a fixed one is where two apps on one machine met
  // (render-port.test.ts), so render mode names its port or does not start
  test("render mode without a port refuses the boot by name", () => {
    expect(() => resolveSwitches({ BORGO_RENDER: "1", BORGO_INTERNAL_KEY: key }, false)).toThrow(/BORGO_RENDER_PORT/);
    expect(() => frontTopology({ PORT: "8080", API_PORT: "9000" })).toThrow(/BORGO_RENDER_PORT/);
  });

  test("on with a key of the session secret's floor", () => {
    const s = resolveSwitches({ BORGO_RENDER: "1", BORGO_INTERNAL_KEY: key, BORGO_RENDER_PORT: "3700" }, false);
    expect(s.render).toBe(true);
    expect(s.internalKey).toBe(key);
    expect(s.renderPort).toBe(3700);
  });

  // a render service without a usable key is a loopback listener anyone on
  // the box can drive: it refuses to boot, naming the variable
  test("render mode without a usable key refuses the boot by name", () => {
    expect(() => resolveSwitches({ BORGO_RENDER: "1" }, false)).toThrow(/BORGO_INTERNAL_KEY/);
    expect(() => resolveSwitches({ BORGO_RENDER: "true", BORGO_INTERNAL_KEY: "short" }, false)).toThrow(
      /at least 32 bytes/,
    );
  });

  test("the switch keeps the ParseBool grammar every other switch has", () => {
    expect(() => resolveSwitches({ BORGO_RENDER: "yes" }, false)).toThrow(/BORGO_RENDER/);
    expect(resolveSwitches({ BORGO_RENDER: "0", BORGO_INTERNAL_KEY: "" }, false).render).toBe(false);
  });
});

// the two lines render mode stands on, pinned in the source: a process-level
// test arrives with borgo dev/start orchestrating render mode (phase 1,
// step 5); until then the verifier's mutations of exactly these lines
// survived every functional test, and a pin is what closes that
describe("render mode is wired where it must be", () => {
  const server = readFileSync(join(import.meta.dir, "../src/server.ts"), "utf8");
  const util = readFileSync(join(import.meta.dir, "../src/util.ts"), "utf8");

  test("the key is checked at the top of fetch, before the path is looked at", () => {
    const check = server.indexOf("if (render && internalKeyRejects(req, switches.internalKey))");
    const canonical = server.indexOf("const canonical = canonicalPath(url.pathname);");
    expect(check).toBeGreaterThan(-1);
    expect(canonical).toBeGreaterThan(check);
    expect(server.slice(check, check + 200)).toContain("status: 403");
  });

  // public/ is the front's: a file it refused - a windows short name for a
  // dotfile, a symlink out of public/ - was served from here anyway (hunt 3)
  test("render mode serves no file from public/", () => {
    expect(server).toContain('if (!render && (req.method === "GET" || req.method === "HEAD")) {');
    expect(server.match(/serveAsset\(/g)?.length).toBe(2);
    expect(server.indexOf("probeLate = assetPath;")).toBeGreaterThan(server.indexOf("if (!render && (req.method"));
  });

  // started alone it bound every interface and answered /api with a 404
  // under a banner naming a proxy that no longer exists (hunt 3)
  test("the render service refuses to start outside render mode", () => {
    const head = server.slice(server.indexOf("export async function serve("), server.indexOf("const started = performance.now();"));
    expect(head).toContain("if (!switches.render) {");
    expect(head).toContain("throw new Error(");
  });

  test("render mode binds loopback, not every interface", () => {
    expect(server).toContain('const hostname = render ? "127.0.0.1" : process.env.BORGO_HOST || undefined;');
    // (2.0) joined to its front by a directory (BORGO_LINK_DIR) it listens on the socket there and on no port at all
    expect(server).toContain("...(link ? { unix: link.render } : { port, ...(hostname ? { hostname } : {}) }),");
  });

  // there is no cache in this process any more: the front asks for the copy
  // it may share, and this side renders it and drains it, so the
  // errored-render mark can travel as a header on a finished document
  test("a shared render is drained here, and no cache is left to answer from", () => {
    // (2.0) the branch is keptRender's, which borgo export's renders pass through too
    expect(server).toContain('const shared = Boolean(render) && req.headers.get(SHARED_RENDER_HEADER) === "1";');
    expect(server).toContain("if (keeps) return keptRender(req, matched.route, matched.params, 200, shared);");
    const kept = server.indexOf("async function keptRender(");
    expect(kept).toBeGreaterThan(-1);
    const branch = server.slice(kept, kept + 900);
    expect(branch).toContain("const body = await res.arrayBuffer();");
    expect(branch).toContain("RENDER_ERRORED_HEADER");
    expect(server).not.toContain("new Isr(");
    expect(server).not.toContain("isr.handle(");
  });

  test("the key compare is constant time", () => {
    const fn = util.slice(util.indexOf("export function internalKeyRejects"));
    expect(fn.slice(0, fn.indexOf("}"))).toContain("keysEqual(presented, key)");
  });
});

// the orchestrator's half: one object both processes are configured from.
// Not a switch any more - this is the topology every borgo command runs, and
// the go binary reads it from BORGO_RENDER_URL rather than from a flag
describe("BORGO_RENDER_PROCESSES", () => {
  test("one unless asked, a whole number from 1 to 64, anything else refused", () => {
    expect(renderProcesses({})).toBe(1);
    expect(renderProcesses({ BORGO_RENDER_PROCESSES: "4" })).toBe(4);
    for (const bad of ["0", "65", "-1", "2.5", "auto"]) {
      expect(() => renderProcesses({ BORGO_RENDER_PROCESSES: bad })).toThrow(/BORGO_RENDER_PROCESSES/);
    }
  });

  test("the front is told every process, the first one first", () => {
    const t = { ...frontTopology({ BORGO_RENDER_PORT: "9100" }), otherRenderPorts: [9101, 9102] };
    expect(goFrontEnv(t).BORGO_RENDER_URL).toBe("http://127.0.0.1:9100,http://127.0.0.1:9101,http://127.0.0.1:9102");
  });
});

describe("frontTopology", () => {
  test("mints a key of the go side's floor and hands both halves the same addresses", () => {
    const t = frontTopology({ PORT: "8080", API_PORT: "9000", BORGO_RENDER_PORT: "9100" });
    expect(t.key.length).toBeGreaterThanOrEqual(INTERNAL_KEY_MIN_LEN);
    expect(t.key).toMatch(/^[0-9a-f]{64}$/);
    expect(goFrontEnv(t)).toEqual({
      PORT: "8080",
      API_PORT: "9000",
      BORGO_INTERNAL_KEY: t.key,
      BORGO_RENDER_URL: "http://127.0.0.1:9100",
    });
    expect(renderEnv(t)).toEqual({
      BORGO_RENDER: "1",
      BORGO_RENDER_PORT: "9100",
      BORGO_INTERNAL_KEY: t.key,
      API_PORT: "9000",
    });
    // and the render half boots on what it was handed
    expect(resolveSwitches({ ...renderEnv(t) }, false).render).toBe(true);
  });

  test("an operator's own key is kept when usable, replaced when not", () => {
    const own = "o".repeat(INTERNAL_KEY_MIN_LEN);
    expect(frontTopology({ BORGO_INTERNAL_KEY: own, BORGO_RENDER_PORT: "9100" }).key).toBe(own);
    expect(frontTopology({ BORGO_INTERNAL_KEY: "short", BORGO_RENDER_PORT: "9100" }).key).not.toBe("short");
  });

  // the render port has no default: it is the one the launcher resolved
  // (render-port.test.ts), and a topology without it is refused
  test("defaults: 3000 public, 3501 internal, the render port as resolved; two boots mint two keys", () => {
    const a = frontTopology({ BORGO_RENDER_PORT: "9100" });
    const b = frontTopology({ BORGO_RENDER_PORT: "9100" });
    expect([a.publicPort, a.apiPort, a.renderPort]).toEqual([3000, 3501, 9100]);
    expect(a.key).not.toBe(b.key);
  });
});

// the three commands hand the two halves their environments from the one
// object, pinned in the source
describe("the orchestrators wire the topology", () => {
  const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf8");
  const dev = readFileSync(join(import.meta.dir, "../src/dev.ts"), "utf8");
  const exp = readFileSync(join(import.meta.dir, "../src/export.ts"), "utf8");

  // the render port is resolved before the topology in every launcher, or the
  // topology refuses: start refuses a named port that answers, dev picks and
  // asks after its session lock, export takes three free ports
  test("every launcher resolves the render port before building the topology", () => {
    const before = (source: string, first: string, then: string) =>
      source.indexOf(first) >= 0 && source.indexOf(first) < source.indexOf(then);
    // (2.0) start's is assigned in a try, a refusal of the link's key being said as the port's is; a render
    // service alone (--render) has the directory's socket and no port to resolve
    expect(before(cli, "await resolveRenderPort(process.env)", "topology = frontTopology(process.env);")).toBe(true);
    expect(cli).not.toContain("const topology = frontTopology(");
    expect(before(dev, "await pickRenderPort(process.env)", "const topology = frontTopology(process.env)")).toBe(true);
    expect(before(exp, "process.env.BORGO_RENDER_PORT = String(renderPort)", "const topology = frontTopology(process.env)")).toBe(true);
  });

  test("borgo start: go gets the front env, this process becomes the renderer", () => {
    expect(cli).toContain("Object.assign(process.env, renderEnv(topology));");
    expect(cli).toContain("...goFrontEnv(topology),");
  });

  test("borgo dev: go and the front server each get their half, and the pokes carry the key to either port", () => {
    expect(dev).toContain("...goFrontEnv(topology),");
    expect(dev).toContain("...renderEnv(topology),");
    expect(dev).toContain("fetch(`${base}/__borgo/dev/${path}`");
    expect(dev).toContain("headers: renderHeaders,");
    // the css compiles on the render service, the browsers are told by go
    expect(dev).toContain("const notifyFront = (path: string) => poke(renderBase, path);");
    expect(dev).toContain("const notifyGo = (path: string) => poke(goBase, path);");
    expect(dev).toContain('await notifyGo("reload")');
    expect(dev).toContain('await notifyGo("css")');
  });

  // an export has no front: the pages come from the render service itself,
  // and a go binary is built only when a loader needs the api - an app of
  // pages alone has no go module, and the suite caught that export dying
  test("borgo export: the pages come from the render service, go only when a loader needs it", () => {
    expect(exp).toContain("if (needApi && !(await startApi())) return 1;");
    expect(exp).toContain("fetch(`${renderBase}${path}`, { headers: renderHeaders, redirect: \"manual\" })");
    expect(exp).toContain("const probe = `http://127.0.0.1:${apiPort}/`;");
    expect(exp).not.toContain("goFrontEnv");
    // the flag is gone: nothing in the three commands asks whether to do this
    // (BORGO_FRONT_DOWN_EXIT is another thing: the exit code of a render service whose front went)
    for (const src of [cli, dev, exp]) expect(src).not.toMatch(/BORGO_FRONT(?!_DOWN_EXIT\b)/);
  });
});

// what the render service declares to the go front's page cache
describe("isrPolicyTable", () => {
  test("every route, its policy or null, invalid opt-ins named once and not cached", () => {
    const warned: string[] = [];
    const table = isrPolicyTable(
      [
        { pattern: "/", module: {} },
        { pattern: "/news", module: { revalidate: 300, tags: [" news ", "posts"] } },
        { pattern: "/docs", module: { revalidate: "manual" } },
        { pattern: "/bad", module: { revalidate: -1 } },
        { pattern: "/worse", module: { revalidate: 10, tags: ["", "x"] } },
      ],
      (line) => warned.push(line),
    );
    expect(table).toEqual([
      { pattern: "/", seconds: null, tags: [] },
      { pattern: "/news", seconds: 300, tags: ["news", "posts"] },
      { pattern: "/docs", seconds: "manual", tags: [] },
      { pattern: "/bad", seconds: null, tags: [] },
      { pattern: "/worse", seconds: null, tags: [] },
    ]);
    expect(warned).toHaveLength(2);
    expect(warned[0]).toContain("/bad");
    expect(warned[1]).toContain("/worse");
  });
});

describe("internalKeyRejects", () => {
  const req = (presented?: string) =>
    new Request("http://127.0.0.1:3600/about", presented === undefined ? {} : { headers: { [INTERNAL_KEY_HEADER]: presented } });

  test("this boot's key passes, anything else is a stranger", () => {
    expect(internalKeyRejects(req(key), key)).toBe(false);
    expect(internalKeyRejects(req(), key)).toBe(true);
    expect(internalKeyRejects(req(""), key)).toBe(true);
    expect(internalKeyRejects(req(key.slice(0, -1)), key)).toBe(true);
    expect(internalKeyRejects(req(key + "k"), key)).toBe(true);
  });
});
