import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
const SECRET = "PROTECTED-BYTES";
const able = existsSync(join(APP_HOST, "node_modules/react"));

type Area = "g" | "t" | "l" | "m" | "w";
// how each subtree is closed
const CLOSED_BY: Record<Area, string> = {
  g: "a layout's guard that redirects",
  t: "a layout's guard that throws",
  l: "a layout's loader that redirects",
  m: "a matcher of middleware.ts",
  w: "a matcher of api/middleware.go",
};
const AREAS = Object.keys(CLOSED_BY) as Area[];
// the ones the render service itself closes the document of
const OWN: Area[] = ["g", "t", "l", "m"];

const USER = `function user(request: Request) {
  return /(?:^|;\\s*)user=([a-z]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? null;
}`;

function layoutOf(area: Area): string {
  const frame = `export default function Frame({ children, side, modal }: LayoutProps<() => {}, "side" | "modal">) {
  return (
    <div>
      {children}
      <aside>{side}</aside>
      <div>{modal}</div>
    </div>
  );
}
`;
  if (area === "g") {
    return `import { redirect, type Guard, type LayoutProps } from "borgo-framework";
${USER}
export const guard: Guard = ({ request }) => (user(request) ? undefined : redirect("/login"));
${frame}`;
  }
  if (area === "t") {
    return `import type { Guard, LayoutProps } from "borgo-framework";
${USER}
export const guard: Guard = ({ request }) => {
  if (!user(request)) throw new Error("the session store is down");
};
${frame}`;
  }
  if (area === "l") {
    return `import { redirect, type LayoutProps, type LoaderContext } from "borgo-framework";
${USER}
export async function loader({ request }: LoaderContext) {
  return user(request) ? {} : redirect("/login");
}
${frame}`;
  }
  return `import type { LayoutProps } from "borgo-framework";
${frame}`;
}

function appFiles(): Record<string, string> {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "doors-scratch", private: true }),
    "style.scss": "body { color: #3d2f24; }\n",
    "lib/doors.ts": `import { appendFileSync } from "node:fs";
// a line for each thing behind a door that ran, and the words its answer starts with
export function ran(what: string): string {
  appendFileSync(process.env.DOORS_LOG!, what + "\\n");
  return "${SECRET} of " + what;
}
`,
    "middleware.ts": `import { next, redirect, type PageMiddleware } from "borgo-framework";
export const matcher = ["/m/:path*"];
export const middleware: PageMiddleware = (request) =>
  /(?:^|;\\s*)user=[a-z]+/.test(request.headers.get("cookie") ?? "") ? next() : redirect("/login");
`,
    "pages/index.tsx": "export default () => <h1>home</h1>;\n",
    "pages/login.tsx": "export default () => <h1>sign in</h1>;\n",
    "pages/_500.tsx": `import { ran } from "../lib/doors";
// the error page is nobody's closed page: its line is read, its words are its own
export async function loader() {
  ran("e500");
  return { note: "broke" };
}
export default () => <h1>something broke</h1>;
`,
    "pages/open/[id].tsx": `import { defineCard, type LoaderContext } from "borgo-framework";
export async function loader({ params }: LoaderContext) {
  return { open: "open " + String(params.id) };
}
export const card = defineCard<{ open: string }>({
  render: () => <div style={{ width: "100%", height: "100%", backgroundColor: "#f3e9d7" }} />,
  alt: ({ open }) => open,
  origin: "https://doors.test",
});
export default function Open({ open }: { open: string }) {
  return <h1>{open}</h1>;
}
`,
    "pages/orgs/[org]/index.tsx": "export default () => <h1>an org</h1>;\n",
  };
  const modalLayout = `import type { LayoutProps } from "borgo-framework";
export default function Frame({ children, modal }: LayoutProps<() => {}, "modal">) {
  return (
    <div>
      {children}
      <div>{modal}</div>
    </div>
  );
}
`;
  const shown = `export default function Over({ secret }: { secret?: string }) {
  return <div role="dialog">{secret}</div>;
}
`;
  // two places outside that open the closed pages over themselves: one with
  // the page's own loader, the other with a loader of the interceptor's
  for (const [dir, origin] of [
    ["pages/pub", "pub"],
    ["pages/(grp)/shelf", "shelf"],
  ] as const) {
    files[`${dir}/_layout.tsx`] = modalLayout;
    files[`${dir}/index.tsx`] = `export default () => <h1>${origin}</h1>;\n`;
    files[`${dir}/@modal/default.tsx`] = "export default () => null;\n";
    for (const area of OWN) {
      files[`${dir}/@modal/(..)${area}/[id].tsx`] =
        origin === "pub"
          ? shown
          : `import { ran } from "${"../".repeat(dir.split("/").length + 2)}lib/doors";
export async function loader() {
  return { secret: ran("${origin}>${area}.interceptor") };
}
${shown}`;
    }
  }
  for (const area of AREAS) {
    const dir = `pages/${area}`;
    files[`${dir}/_layout.tsx`] = layoutOf(area);
    files[`${dir}/index.tsx`] = `import { ran } from "../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.index") };
}
export default function Index({ secret }: { secret: string }) {
  return <h1>{secret}</h1>;
}
`;
    files[`${dir}/[id].tsx`] = `import { defineCard } from "borgo-framework";
import { ran } from "../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.page") };
}
export async function action() {
  return { saved: ran("${area}.action") };
}
export const card = defineCard<{ secret: string }>({
  render: () => <div style={{ width: "100%", height: "100%", backgroundColor: "#3d2f24" }} />,
  alt: ({ secret }) => secret,
  origin: "https://doors.test",
});
export default function Page({ secret }: { secret: string }) {
  return <h1>{secret}</h1>;
}
`;
    files[`${dir}/@side/default.tsx`] = `import { ran } from "../../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.slot") };
}
export default function Side({ secret }: { secret: string }) {
  return <p>{secret}</p>;
}
`;
    files[`${dir}/@modal/default.tsx`] = "export default () => null;\n";
    files[`${dir}/@modal/(..)open/[id].tsx`] = `import { ran } from "../../../../lib/doors";
export async function loader() {
  return { secret: ran("${area}.interceptor") };
}
${shown}`;
  }
  return files;
}

// every way of writing "the address I come from", for a navigation into a
// closed page: another subtree, another subtree's params, a language-looking
// prefix, a group, a slot's folder, encoded once and twice, another origin,
// a path with dot segments, a very long one, and nothing
const FROM_OUTSIDE = (area: Area): string[] => [
  "/pub",
  "/pub/",
  "/pub?x=1",
  "/pub#top",
  "/shelf",
  "/shelf/",
  "/orgs/acme",
  "/orgs/other",
  "/it/pub",
  "/en/shelf",
  "/pub/@modal",
  `/pub/@modal/(..)${area}/7`,
  "/(grp)/shelf",
  "/@modal",
  "/%70ub",
  "/%73helf",
  "%2Fpub",
  "/%2570ub",
  "%252Fshelf",
  "http://127.0.0.1/pub",
  "https://evil.test/shelf",
  "//evil.test/pub",
  "/\\evil.test/pub",
  "\\pub",
  "/pub/../shelf",
  "/pub/%2E%2E/shelf",
  "/x/../../pub",
  `/pub${"/x".repeat(1500)}`,
  `/${"p".repeat(3000)}`,
  `/shelf?${"q=1&".repeat(700)}`,
  " ",
  "/pub\u0000",
  "/",
  `/${area}`,
  `/${area}/7`,
  "/open/1",
];

// every spelling of a closed subtree's own address, for a navigation out of
// it: the interceptor that would answer is code of that subtree
const SPELLED = (area: Area): string[] => {
  const hex = `%${area.charCodeAt(0).toString(16).toUpperCase()}`;
  return [
    `/${area}`,
    `/${area}/`,
    `/${area}//`,
    `/${area}/7`,
    `/${area}/7/`,
    `/${area}/%37`,
    `/${area}?x=1`,
    `/${area}#h`,
    `/${hex}`,
    `/${hex}/7`,
    `/${hex.toLowerCase()}/`,
    `/${area}/../${area}`,
    `/pub/../${area}`,
    `/${area}/./`,
    `/${area}/%2E/`,
    `/x/%2E%2E/${area}/7`,
    `/${area}/7?${"q=1&".repeat(300)}`,
  ];
};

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
        for (const path of [`/${area}/none/such`, `${page}/more`, `/${area}/none/such?__borgo=props`, `/${area}/@side`, `/${area}/@modal/(..)open/1`]) {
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

  test("borgo export writes no file of a closed page", async () => {
    proc?.kill();
    await proc?.exited;
    proc = null;
    writeFileSync(log, "");
    const run = Bun.spawnSync([process.execPath, CLI, "export"], {
      cwd: dir,
      env: { ...process.env, BORGO_RELOAD: "1", BORGO_HOST: "127.0.0.1", DOORS_LOG: log },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    const said = run.stdout.toString() + run.stderr.toString();
    // a guard, and a matcher of middleware.ts, keep a page out and say so
    for (const area of ["g", "t", "m"] as const) {
      expect([area, lines().filter(behind(area))]).toEqual([area, []]);
      expect(said).toMatch(new RegExp(`/${area}\\s[^\\n]*skipped`));
    }
    // a layout's loader that redirects is no page to write: the export fails, and publishes nothing
    for (const out of ["dist/site", ".borgo/export-stage"]) {
      if (!existsSync(join(dir, out))) continue;
      for (const file of new Bun.Glob("**/*").scanSync({ cwd: join(dir, out), onlyFiles: true })) {
        expect([file, readFileSync(join(dir, out, file)).includes(SECRET)]).toEqual([file, false]);
      }
    }
    expect(said).not.toContain(SECRET);
  }, 180_000);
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
    "pages/[lang]/@modal/default.tsx": "export default () => null;\n",
    "pages/[lang]/@modal/(.)vault/[id].tsx": `import { ran } from "../../../../lib/doors";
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

