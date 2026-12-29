// "borgo-framework/client": the calls behind the hooks, with no React. What
// holds the promise is a bundle made with React unresolvable; what holds the
// functions is a document made by hand, since each reads the one the server wrote.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as client from "../src/client";
import * as root from "../src/index";

const SRC = join(import.meta.dir, "..", "src");

const NAMES = ["apiFetch", "csrfToken", "getTheme", "href", "language", "navigate", "onTheme", "resubscribe", "setTheme", "subscribe", "t"];

test("the entry is these eleven names, and the package exports it", async () => {
  expect(Object.keys(client).sort()).toEqual(NAMES);
  const pkg = await Bun.file(join(import.meta.dir, "..", "package.json")).json();
  expect(pkg.exports["./client"]).toBe("./src/client.ts");
});

test("what the root entry also has is the same function, not a copy", () => {
  for (const name of ["apiFetch", "href", "navigate", "resubscribe", "setTheme", "subscribe"] as const) {
    expect(client[name]).toBe(root[name] as never);
  }
});

test("it bundles for a browser with react and react-dom unresolvable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-client-entry-"));
  try {
    const entry = join(dir, "entry.ts");
    writeFileSync(entry, `import { ${NAMES.join(", ")} } from ${JSON.stringify(join(SRC, "client.ts"))};\nconsole.log(${NAMES.join(", ")});\n`);
    const reached: string[] = [];
    const built = await Bun.build({
      entrypoints: [entry],
      minify: true,
      target: "browser",
      define: { "process.env.BORGO_STATIC": '"0"' },
      throw: false,
      plugins: [
        {
          name: "no-react",
          setup(build) {
            build.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args) => {
              reached.push(`${args.path} from ${args.importer}`);
              return undefined;
            });
          },
        },
      ],
    });
    expect(reached).toEqual([]);
    expect(built.logs.map(String)).toEqual([]);
    expect(built.success).toBe(true);
    const text = await built.outputs.find((o) => o.kind === "entry-point")!.text();
    const gzip = Bun.gzipSync(Buffer.from(text)).length;
    console.log(`borgo-framework/client, all ten names, minified: ${text.length} bytes, ${gzip} gzip`);
    // a ceiling with room, so that a module pulled in by accident shows
    expect(gzip).toBeLessThan(9000);
    // and nothing of React's own runtime came through another door
    expect(text).not.toContain("react.transitional.element");
    expect(text).not.toContain("useSyncExternalStore");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("in a document", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { document: g.document, location: g.location, MutationObserver: g.MutationObserver, matchMedia: g.matchMedia, window: g.window };
  afterEach(() => Object.assign(g, saved));

  type Fake = { attrs: Record<string, string>; cookie: string; scripts: Record<string, string>; observers: Array<() => void> };
  const fake = (attrs: Record<string, string>, scripts: Record<string, string> = {}): Fake => {
    const state: Fake = { attrs, cookie: "", scripts, observers: [] };
    const root = {
      getAttribute: (name: string) => state.attrs[name] ?? null,
      setAttribute: (name: string, value: string) => {
        state.attrs[name] = value;
        for (const told of state.observers) told();
      },
      style: {} as Record<string, string>,
      get lang() {
        return state.attrs.lang ?? "";
      },
    };
    g.document = {
      documentElement: root,
      getElementById: (id: string) => (id in state.scripts ? { textContent: state.scripts[id] } : null),
      get cookie() {
        return state.cookie;
      },
      set cookie(value: string) {
        const pair = value.split(";")[0]!;
        const name = pair.slice(0, pair.indexOf("="));
        const rest = state.cookie.split("; ").filter((c) => c && !c.startsWith(`${name}=`));
        if (!/Max-Age=0/.test(value)) rest.push(pair);
        state.cookie = rest.join("; ");
      },
    };
    g.location = { protocol: "http:", origin: "http://127.0.0.1", href: "http://127.0.0.1/" };
    g.MutationObserver = class {
      constructor(private told: () => void) {}
      observe() {
        state.observers.push(this.told);
      }
      disconnect() {
        state.observers = state.observers.filter((o) => o !== this.told);
      }
    };
    g.window = {};
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    return state;
  };

  test("csrfToken reads the cookie, and issues one where the page had none", () => {
    const state = fake({});
    state.cookie = "borgo_csrf=abc123";
    expect(client.csrfToken()).toBe("abc123");
    state.cookie = "";
    const issued = client.csrfToken();
    expect(issued).toMatch(/^[0-9a-f]{32}$/);
    expect(state.cookie).toBe(`borgo_csrf=${issued}`);
    expect(client.csrfToken()).toBe(issued);
  });

  test("getTheme says what <html> says, setTheme repaints, onTheme hears it - and a change made by another copy of borgo", () => {
    const state = fake({ "data-theme": "light" });
    expect(client.getTheme()).toEqual({ theme: "light", resolved: "light", axes: {} });
    const heard: string[] = [];
    const stop = client.onTheme((look) => heard.push(`${look.theme}/${look.resolved}`));
    client.setTheme("dark");
    expect(state.attrs["data-theme"]).toBe("dark");
    expect(state.cookie).toContain("borgo_theme=dark");
    expect(heard).toEqual(["dark/dark"]);
    // the pages' bundle holds its own copy of borgo: what it paints reaches
    // this one through <html>, which both read
    state.attrs["data-theme"] = "light";
    for (const told of [...state.observers]) told();
    expect(heard).toEqual(["dark/dark", "light/light"]);
    stop();
    client.setTheme("dark");
    expect(heard).toEqual(["dark/dark", "light/light"]);
  });

  test("getTheme is null in an app without theme.ts", () => {
    fake({});
    expect(client.getTheme()).toBeNull();
  });
});

// what the page's language is read from is read once and kept by the module,
// as a tab keeps it: a process of its own, so that no other test's document
// is the one it kept
test("language and t read what the server wrote of the page", () => {
  const payload = { lang: "it", alternates: { en: "/en/tasks", it: "/it/tasks" }, messages: { tasks: { title: "Compiti", count: "{count} da fare" } } };
  const script = `
    globalThis.document = {
      documentElement: { lang: "it" },
      querySelector: (what) => (what === "script#borgo-i18n" ? { textContent: ${JSON.stringify(JSON.stringify(payload))} } : null),
    };
    const client = await import(${JSON.stringify(join(SRC, "client.ts"))});
    console.log(JSON.stringify([client.language(), client.t("tasks.title"), client.t("tasks.count", { count: 3 })]));
  `;
  const run = Bun.spawnSync([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString())).toEqual([{ lang: "it", alternates: { en: "/en/tasks", it: "/it/tasks" } }, "Compiti", "3 da fare"]);
});

