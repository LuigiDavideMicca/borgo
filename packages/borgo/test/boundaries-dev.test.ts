// "use client" boundaries under `borgo dev`, without a browser: the render service of a dev session, started as
// dev.ts starts it (serve-entry.ts, which builds and then serves) on a copy of the fixture app, and asked for its
// pages as the go front asks. Each start below is what borgo dev does when a file is saved: it starts the render
// service again, and the page on screen - a hydrate = false page has no fast refresh - is loaded again.
// What is held: the first start of an app that was never built, a client component edited, a server component
// edited, a prop that cannot cross, and a build that is refused and then mended.
// One small app built a few times, on 127.0.0.1, and nothing left running or on disk.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { INTERNAL_KEY_HEADER, freePorts, frontTopology, renderEnv } from "../src/util";

const root = dirname(import.meta.dir);
const fixture = join(import.meta.dir, "fixtures/boundaries-app");
// beside the fixture: react is found from packages/borgo, as the fixture's own measure finds it
let app = "";
const link = () => resolve(app, "node_modules/borgo-framework");

beforeAll(() => {
  app = mkdtempSync(join(import.meta.dir, "fixtures", ".boundaries-dev-"));
  for (const part of ["pages", "components", "islands", "lib", "index.html", "package.json"]) cpSync(join(fixture, part), join(app, part), { recursive: true });
  mkdirSync(join(app, "node_modules"), { recursive: true });
  symlinkSync(root, link(), "junction");
  cpSync(join(fixture, "packages/ui-kit"), join(app, "node_modules/ui-kit"), { recursive: true });
});

afterAll(() => {
  if (!app) return;
  // the link and never what it points at: rmdir takes a junction away and cannot empty a directory. That is
  // Windows; elsewhere the link is a symbolic link, which rmdir refuses (ENOTDIR) and unlink takes away, alone.
  // Left there, the app stayed too, and the next run's e2e/reach.test.ts walked e2e/ through the workspace's
  // link into packages/borgo, into this folder and round again (ELOOP)
  try {
    rmdirSync(link());
  } catch {
    try {
      unlinkSync(link());
    } catch {}
  }
  let linked = true;
  try {
    lstatSync(link());
  } catch {
    linked = false;
  }
  // (were the link still there, nothing below it is deleted: it leads to packages/borgo)
  if (!linked) rmSync(app, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

type Started = { fallback: boolean; get: (path: string) => Promise<{ status: number; html: string }>; said: () => string; stop: () => Promise<void> };
const running: Started[] = [];

async function start(ssr?: "react"): Promise<Started> {
  const [apiPort, frontPort, renderPort] = await freePorts(3);
  const topology = frontTopology({ PORT: String(frontPort), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort) });
  const env: Record<string, string | undefined> = {
    ...process.env,
    NODE_ENV: "development",
    BORGO_ENGINE: "2",
    BORGO_HOST: "127.0.0.1",
    PORT: String(frontPort),
    ...renderEnv(topology),
    BORGO_DEV: "1",
    BORGO_DEV_SECRET: "boundaries-dev-test",
    BORGO_RELOAD: "1",
    // as dev.ts says it: a render service whose parent is gone ends by itself
    BORGO_PARENT_PID: String(process.pid),
  };
  for (const name of ["API_URL", "BORGO_SSR", "BORGO_SSR_STATS", "BORGO_ASSET_ORIGIN", "BORGO_CHANGED"]) delete env[name];
  if (ssr) env.BORGO_SSR = ssr;
  const proc = Bun.spawn([process.execPath, join(root, "src/serve-entry.ts")], { cwd: app, env, stdout: "pipe", stderr: "pipe" });
  let said = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) said += new TextDecoder().decode(chunk);
  };
  void read(proc.stdout).catch(() => {});
  void read(proc.stderr).catch(() => {});
  let exited = false;
  void proc.exited.then(() => (exited = true));
  const headers = { [INTERNAL_KEY_HEADER]: topology.key };
  const base = `http://127.0.0.1:${topology.renderPort}`;
  const started: Started = {
    fallback: false,
    get: async (path) => {
      const res = await fetch(base + path, { headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
      return { status: res.status, html: await res.text() };
    },
    said: () => said,
    stop: async () => {
      proc.kill();
      await proc.exited;
    },
  };
  running.push(started);
  const deadline = Date.now() + 45_000;
  for (;;) {
    if (exited) throw new Error(`the render service exited (${proc.exitCode}):\n${said}`);
    if (Date.now() > deadline) {
      await started.stop();
      throw new Error(`the render service did not answer:\n${said}`);
    }
    try {
      const res = await fetch(`${base}/healthz`, { headers, redirect: "manual", signal: AbortSignal.timeout(1_000) });
      started.fallback = res.headers.has("x-borgo-fallback");
      await res.arrayBuffer();
      return started;
    } catch {}
    await Bun.sleep(100);
  }
}
afterAll(async () => {
  for (const one of running) await one.stop().catch(() => {});
});

const assets = () => (existsSync(join(app, "public/assets")) ? readdirSync(join(app, "public/assets")) : []);
const asset = (name: string) => readFileSync(join(app, "public/assets", name), "utf8");
// the scripts a document names: the page's entry and what the document preloads for it
const named = (html: string) => [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]!);
const boundaryFiles = (html: string) => named(html).filter((name) => name.startsWith("b-"));
const markers = (html: string) => [...html.matchAll(/<!--~([bcsl])\d+\.[0-9a-z]{8}-->/g)].map((m) => m[1]).join("");
const edit = (file: string, from: string, to: string) => {
  const text = readFileSync(join(app, file), "utf8");
  if (!text.includes(from)) throw new Error(`${file} does not hold ${from}`);
  writeFileSync(join(app, file), text.replace(from, to));
};

describe("borgo dev with \"use client\" boundaries", () => {
  let afterClientEdit: string[] = [];

  test("the first start of an app never built: each server page has its boundaries, the files its document names are there, and nothing only the server reads is in any of them", async () => {
    expect(existsSync(join(app, ".borgo"))).toBe(false);
    const dev = await start();
    try {
      expect(dev.fallback).toBe(false);
      const index = await dev.get("/");
      expect(index.status).toBe(200);
      // Intarsio draws the page under borgo dev too: each boundary is marked to be hydrated (b), with its
      // server children where the component drew them: a list, an element whose rows are a slot (s), and a client
      // component, which is an element of the one around it and has no marker of its own
      expect(markers(index.html)).toBe("bbs");
      expect(index.html).toContain("self.__b=");
      // what loads the page again when a file is saved: the dev channel of a page without a bundle of its own
      expect(index.html).toContain('new EventSource("/__borgo/dev")');
      expect(index.html).toMatch(/<output id="[^"]+">2<\/output>/);
      const files = boundaryFiles(index.html);
      expect(files.filter((name) => /^b-index-[a-z0-9]+\.js$/.test(name)).length).toBe(1);
      for (const name of named(index.html)) expect([name, assets().includes(name)]).toEqual([name, true]);
      // a boundary among server children is the entry's own doing: no file is asked for later, by this page or by
      // one whose boundary holds no other
      const entry = asset(files.find((name) => name.startsWith("b-index-"))!);
      expect(entry).not.toMatch(/\bimport\(/);
      expect(assets().filter((name) => /^b--/.test(name))).toEqual([]);
      const flat = await dev.get("/flat");
      expect(markers(flat.html)).toBe("b");
      // an island and a boundary on one page: the islands' entry and the page's own, and the islands' entry leaves the
      // page's boundaries a way to ask for an island shown later
      const both = await dev.get("/both");
      expect(both.status).toBe(200);
      expect(markers(both.html)).toBe("b");
      expect(both.html).toContain('data-borgo-island="Counter"');
      expect(named(both.html)).toContain("islands-client.js");
      expect(boundaryFiles(both.html).some((name) => name.startsWith("b-both-"))).toBe(true);
      expect(asset("islands-client.js")).toContain("__bi");
      // server children a client component did not draw are sent, and said once; the guarded ones are not
      const provider = await dev.get("/provider");
      expect(provider.html).toContain("SENT-HIDDEN-MARKER-2b7e");
      expect(provider.html).not.toContain("NOT-SENT-MARKER-c41d");
      expect(dev.said()).toContain("[BORGO_E4153]");
      // a server page without boundaries has no script of theirs, and a hydrated page is what it was
      const plain = await dev.get("/plain");
      expect(plain.status).toBe(200);
      expect(plain.html).not.toContain("self.__b=");
      expect(boundaryFiles(plain.html)).toEqual([]);
      const hydrated = await dev.get("/hydrated");
      expect(hydrated.status).toBe(200);
      expect(named(hydrated.html)).toContain("client.js");
      expect(boundaryFiles(hydrated.html)).toEqual([]);
      // (the hydrated page of the app imports that module too, and its own chunk holds it: the pages' bundle is another matter)
      for (const name of assets()) if (/^(b-|islands-client)/.test(name)) expect([name, asset(name).includes("SERVER-ONLY-MARKER-7f3a")]).toEqual([name, false]);
      // no page was handed back to react-dom/server
      expect(dev.said()).not.toContain("BORGO_E4154");
    } finally {
      await dev.stop();
    }
    // BORGO_SSR=react: the same pages are react-dom/server's (c), which is what was asked and is not said as a page handed back
    const react = await start("react");
    try {
      const index = await react.get("/");
      expect(markers(index.html)).toBe("ccs");
      expect(index.html).toContain("self.__b=");
      expect(markers((await react.get("/flat")).html)).toBe("c");
      expect(react.said()).not.toContain("BORGO_E4154");
    } finally {
      await react.stop();
    }
  }, 90_000);

  test("a client component edited: the next start renders it and the document names a file that holds the edit", async () => {
    edit("components/Counter.tsx", "<button onClick={() => setN(n + 1)}>+1</button>", "<button onClick={() => setN(n + 1)}>+1 EDITED-CLIENT-3c1a</button>");
    const dev = await start();
    try {
      expect(dev.fallback).toBe(false);
      const index = await dev.get("/");
      expect(index.status).toBe(200);
      expect(index.html).toContain("+1 EDITED-CLIENT-3c1a");
      afterClientEdit = boundaryFiles(index.html);
      for (const name of afterClientEdit) expect([name, assets().includes(name)]).toEqual([name, true]);
      // the entry, or a file the entry imports: what the browser runs is the component as it is now
      const reached = new Set<string>();
      const reach = (name: string) => {
        if (reached.has(name) || !assets().includes(name)) return;
        reached.add(name);
        for (const m of asset(name).matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) reach(m[1]!);
      };
      afterClientEdit.forEach(reach);
      expect([...reached].filter((name) => asset(name).includes("EDITED-CLIENT-3c1a")).length).toBe(1);
    } finally {
      await dev.stop();
    }
  }, 60_000);

  test("a server component edited: the next start renders it, no file of the boundaries holds it, and the page's files keep their names", async () => {
    edit("lib/team.ts", 'role: "engineer"', 'role: "engineer EDITED-SERVER-9d2f"');
    const dev = await start();
    try {
      const index = await dev.get("/");
      expect(index.status).toBe(200);
      expect(index.html).toContain("engineer EDITED-SERVER-9d2f");
      for (const name of assets()) if (/^(b-|islands-client)/.test(name)) expect([name, asset(name).includes("EDITED-SERVER-9d2f")]).toEqual([name, false]);
      expect(boundaryFiles(index.html)).toEqual(afterClientEdit);
    } finally {
      await dev.stop();
    }
  }, 60_000);

  test("a prop that cannot cross is that page's error, with its code and the prop's path, and the other pages answer", async () => {
    writeFileSync(
      join(app, "pages/broken.tsx"),
      'import { Counter } from "../components/Counter";\nexport const hydrate = false;\nexport default function Broken() {\n  return <Counter {...({ onPress: () => {} } as object)} />;\n}\n',
    );
    const dev = await start();
    try {
      expect(dev.fallback).toBe(false);
      const broken = await dev.get("/broken");
      expect(broken.status).toBe(500);
      expect(broken.html).toContain("BORGO_E4151");
      expect(broken.html).toContain("props.onPress of &lt;Counter&gt;");
      expect((await dev.get("/")).status).toBe(200);
    } finally {
      await dev.stop();
      rmSync(join(app, "pages/broken.tsx"), { force: true });
    }
  }, 60_000);

  test("a page that is itself a client module is the build's refusal, shown on every address, and the start after it is mended serves the pages again", async () => {
    edit("pages/plain.tsx", "// a server page with no boundary", '"use client";\n// a server page with no boundary');
    const refused = await start();
    try {
      expect(refused.fallback).toBe(true);
      const index = await refused.get("/");
      expect(index.status).toBe(500);
      expect(index.html).toContain("BORGO_E4150");
      expect(index.html).toContain("pages/plain.tsx");
    } finally {
      await refused.stop();
    }
    edit("pages/plain.tsx", '"use client";\n', "");
    const dev = await start();
    try {
      expect(dev.fallback).toBe(false);
      const index = await dev.get("/");
      expect(index.status).toBe(200);
      expect(markers(index.html)).toBe("bbs");
      for (const name of named(index.html)) expect([name, assets().includes(name)]).toEqual([name, true]);
      expect((await dev.get("/plain")).status).toBe(200);
      // six builds later the folder holds this build's files of the boundaries and none of an earlier one
      expect(assets().filter((name) => /^b-index-/.test(name)).length).toBe(1);
    } finally {
      await dev.stop();
    }
  }, 100_000);
});
