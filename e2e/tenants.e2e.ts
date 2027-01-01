import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/tenants: one app and its customers (docs/tenancy.md), built by
// borgo and served by the go front and the render service together. Copied
// into examples/tasks, as sites.e2e.ts does. Three servers: borgo's renderer,
// react's from the same build, and BORGO_ENGINE=2 from a build made with it.
// Each has its own map of hosts, which a test changes through /api/change
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const first = Number(process.env.BORGO_E2E_TENANTS_PORT ?? 3540); // to 3545, and 4040 to 4045: nothing else of the suite is there
const servers: Array<{ name: string; port: number; env: Record<string, string>; dir: () => string }> = [
  { name: "borgo's renderer", port: first, env: {}, dir: () => dirs[0]! },
  { name: "react-dom/server", port: first + 2, env: { BORGO_SSR: "react" }, dir: () => dirs[0]! },
  { name: "BORGO_ENGINE=2", port: first + 4, env: { BORGO_ENGINE: "2" }, dir: () => dirs[1]! },
];
const dirs: string[] = [];
// another engine's than the project's: BORGO_E2E_TENANTS_BROWSER=firefox
test.use({ browserName: (process.env.BORGO_E2E_TENANTS_BROWSER ?? "chromium") as "chromium" | "firefox" | "webkit" });
const running: ChildProcess[] = [];

const run = (args: string[], cwd: string, env: Record<string, string> = {}) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1", ...env } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout + done.stderr;
};

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; text: string };

// a request to a server under a Host of the caller's choosing
const ask = (port: number, host: string, path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: init.method ?? "GET", headers: { Host: host, ...init.headers }, timeout: 20_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString("latin1") }));
    });
    req.on("timeout", () => req.destroy(new Error(`${host}${path} did not answer`)));
    req.on("error", reject);
    req.end(init.body);
  });

const change = async (port: number, query: string) => {
  const done = await ask(port, "acme.localhost", `/api/change?${query}`, { method: "POST", headers: { "Sec-Fetch-Site": "same-origin" } });
  expect(done.text).toBe('{"error":""}\n');
};

// what only one tenant's answers may hold
const marks = { acme: ["Acme", "acme", "#aa0011", "anvils"], globex: ["Globex", "globex", "#0011bb", "domes"] } as const;
type Id = keyof typeof marks;
const other = (id: Id): Id => (id === "acme" ? "globex" : "acme");
const doors: Array<{ path: string; headers?: Record<string, string>; says: (id: Id) => string }> = [
  { path: "/", says: (id) => `id="api">${id}<` },
  { path: "/?__borgo=props", says: (id) => `"loaded":"${id}"` },
  { path: "/?__borgo=props", headers: { "X-Borgo-Prefetch": "1" }, says: (id) => `"loaded":"${id}"` },
  { path: "/account", says: (id) => `id="loaded">${id}<` },
  { path: "/static", says: (id) => `data-tenant="${id}"` },
  { path: "/photos/1", says: (id) => `http://${id}.localhost` },
  { path: "/photos/1?__borgo=props", says: (id) => `"whose":"${id}"` },
  { path: "/photos/1?__borgo=props&__borgo_from=%2Fphotos", says: (id) => `"whose":"${id}"` },
  { path: "/news.xml", says: (id) => `<title>${id} ${id}</title>` },
  { path: "/sitemap.xml", says: (id) => `/photos/${id}</loc>` },
  { path: "/robots.txt", says: (id) => `Sitemap: http://${id}.localhost` },
  { path: "/llms.txt", says: (id) => `[${id} photos]` },
  { path: "/api/who", says: (id) => `{"tenant":"${id}","paid":true` },
];

// what is wrong with an answer, or ""
const wrong = (id: Id, door: (typeof doors)[number], answer: Answer): string => {
  if (answer.status !== 200) return `${id} ${door.path}: ${answer.status} ${answer.text.slice(0, 80)}`;
  const foreign = marks[other(id)].filter((mark) => answer.text.includes(mark));
  if (foreign.length) return `${id} ${door.path}: 200 holding ${foreign.join(", ")} of ${other(id)}`;
  if (/sk-|private/.test(answer.text)) return `${id} ${door.path}: 200 holding the private configuration`;
  return answer.text.includes(door.says(id)) ? "" : `${id} ${door.path}: 200 without ${door.says(id)}`;
};

test.beforeAll(async () => {
  test.setTimeout(420_000);
  for (const env of [{}, { BORGO_ENGINE: "2" }]) {
    const dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-tenants-"));
    dirs.push(dir);
    cpSync(join(repo, "e2e", "fixtures", "tenants"), dir, { recursive: true });
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    run(["go", "mod", "tidy"], dir);
    run(["bun", cli, "build"], dir, env as Record<string, string>);
  }
  const log = openSync(join(tmpdir(), "borgo-tenants-e2e.log"), "a");
  for (const s of servers) {
    running.push(
      spawn("bun", [cli, "start"], {
        windowsHide: true,
        cwd: s.dir(),
        stdio: ["ignore", log, log],
        env: {
          ...process.env,
          NODE_ENV: "production",
          BORGO_HOST: "127.0.0.1",
          PORT: String(s.port),
          API_PORT: String(s.port + 1),
          BORGO_RENDER_PORT: String(s.port + 500),
          BORGO_CACHE_DIR: join(s.dir(), ".borgo", "cache", `html-${s.port}`),
          SESSION_SECRET: "tenants-e2e-secret-0123456789abcdef",
          BORGO_TENANT_TTL: "600s",
          ...s.env,
        },
      }),
    );
  }
  for (const s of servers) {
    const deadline = Date.now() + 120_000;
    // until the page policies are read too: a kept page says so
    for (;;) {
      const answer = await ask(s.port, "acme.localhost", "/photos/warm").catch(() => null);
      if (answer?.status === 200 && answer.headers["x-borgo-cache"]) break;
      if (Date.now() > deadline) throw new Error(`the server of ${s.name} never answered: ${answer?.status}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
});

test.afterAll(async () => {
  for (const server of running) {
    if (!server.pid) continue;
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server.once("exit", () => resolve())));
  }
  await remove(...dirs);
});

for (const s of servers) {
  test(`${s.name}: a page kept for one tenant is no other's, at any door`, async () => {
    // acme first, twice, so that what is kept is acme's when globex asks
    const kept: Record<string, unknown[]> = { "/photos/1": [], "/static": [], "/news.xml": [] };
    for (const id of ["acme", "acme", "globex", "acme"] as const) {
      const said: string[] = [];
      for (const door of doors) {
        const answer = await ask(s.port, `${id}.localhost`, door.path, door.headers ? { headers: door.headers } : {});
        said.push(wrong(id, door, answer));
        kept[door.path]?.push(answer.headers["x-borgo-cache"]);
      }
      expect(said.filter(Boolean)).toEqual([]);
    }
    for (const [path, states] of Object.entries(kept)) expect([path, ...states]).toEqual([path, "miss", "hit", "miss", "hit"]);
    const cards = await Promise.all((["acme", "globex"] as const).map((id) => ask(s.port, `${id}.localhost`, "/og/photos/1.png")));
    expect(cards.map((c) => [c.status, c.headers["content-type"]])).toEqual([[200, "image/png"], [200, "image/png"]]);
    expect(cards[0]!.text).not.toBe(cards[1]!.text);
    expect((await ask(s.port, "acme.localhost", "/og/photos/1.png")).text).toBe(cards[0]!.text);
  });

  test(`${s.name}: an action runs for the tenant of the page, and a post from a sibling is refused`, async () => {
    const page = await ask(s.port, "acme.localhost", "/account");
    expect(page.status).toBe(200);
    for (const id of ["acme", "globex"] as const) {
      const home = await ask(s.port, `${id}.localhost`, "/");
      const cookie = String(home.headers["set-cookie"]).split(";")[0]!;
      const token = /name="__borgo_csrf" value="([^"]+)"/.exec(home.text)![1]!;
      const post = (host: string, headers: Record<string, string> = {}) => ask(s.port, host, "/", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, ...headers }, body: new URLSearchParams({ __borgo_csrf: token }).toString() });
      const acted = await post(`${id}.localhost`);
      expect(acted.status).toBe(200);
      expect(acted.text).toContain(`id="acted">${id} ${id}<`);
      // a page of one posting to the other, cookie and token right: what a
      // cookie set for the parent domain would let through
      expect((await post(`${other(id)}.localhost`, { "Sec-Fetch-Site": "same-site", Origin: `http://${id}.localhost` })).status).toBe(403);
    }
  });

  test(`${s.name}: hundreds of mixed requests of many tenants, each answered with its own`, async () => {
    test.setTimeout(120_000);
    const answers: string[] = [];
    let left = 600;
    const worker = async (n: number) => {
      for (;;) {
        const i = left--;
        if (i <= 0) return;
        const id = (i * 7 + n) % 2 ? "acme" : "globex";
        const door = doors[(i * 5 + n) % doors.length]!;
        answers.push(wrong(id, door, await ask(s.port, `${id}.localhost`, door.path, door.headers ? { headers: door.headers } : {})));
      }
    };
    await Promise.all(Array.from({ length: 24 }, (_, n) => worker(n)));
    expect(answers).toHaveLength(600);
    expect(answers.filter(Boolean)).toEqual([]);
  });

  test(`${s.name}: nobody's host is a 404 the app is not asked about, and an unanswered question a 503`, async () => {
    for (const host of ["nobody.localhost", "127.0.0.1", "localhost", "[::1]"]) {
      const answer = await ask(s.port, host, "/");
      expect([host, answer.status, answer.headers["cache-control"]]).toEqual([host, 404, "no-store"]);
      expect(answer.text).not.toContain("<html");
    }
    expect((await ask(s.port, "ACME.localhost.", "/api/who")).text).toContain('"tenant":"acme"');
    const claims = { "X-Borgo-Tenant": "globex", "X-Forwarded-Host": "acme.localhost", Cookie: "tenant=globex" };
    expect((await ask(s.port, "acme.localhost", "/api/who?tenant=globex", { headers: { ...claims, "X-Forwarded-Host": "acme.localhost" } })).text).toContain('"tenant":"acme"');
    await change(s.port, "do=down");
    try {
      const undecided = await ask(s.port, "never-seen.localhost", "/");
      expect([undecided.status, undecided.headers["retry-after"], undecided.headers["cache-control"]]).toEqual([503, "2", "no-store"]);
    } finally {
      await change(s.port, "do=up");
    }
    expect((await ask(s.port, "never-seen.localhost", "/")).status).toBe(404);
  });
}

const at = (id: string, path = "/", server = servers[0]!) => `http://${id}.localhost:${server.port}${path}`;
const brandOf = (page: Page) => page.evaluate(() => getComputedStyle(document.getElementById("frame")!).color);

test("two tenants in a browser: name, theme, hydration, navigation, and each its own session", async ({ context }) => {
  const errors: string[] = [];
  const [acme, globex] = [await context.newPage(), await context.newPage()];
  for (const page of [acme, globex]) {
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => (m.type() === "error" ? errors.push(m.text()) : undefined));
  }
  for (const [page, id, name, colour] of [
    [acme, "acme", "Acme", "rgb(170, 0, 17)"],
    [globex, "globex", "Globex </script><b>", "rgb(0, 17, 187)"],
  ] as const) {
    await page.goto(at(id));
    await expect(page.locator("#brand")).toHaveText(name);
    expect(await brandOf(page)).toBe(colour);
    await hydrated(page);
    await page.click("#hydrated");
    await expect(page.locator("#hydrated")).toHaveText("clicked 1");
    await page.click("#act");
    await expect(page.locator("#acted")).toHaveText(`${id} ${id}`);
    // a client navigation: the document stays, with its theme and its tenant
    await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
    await page.click("#to-photos");
    await expect(page.locator("#photos")).toBeVisible();
    await page.click("#to-photo");
    await expect(page.locator("#over")).toHaveText(`${name} ${id} 1`);
    expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
    expect(await brandOf(page)).toBe(colour);
  }
  // signed in at one, nobody at the other, in one browser
  expect(await acme.evaluate((headers) => fetch("/api/sign-in", { method: "POST", headers }).then((r) => r.status), { "X-CSRF-Token": (await context.cookies(at("acme"))).find((c) => c.name === "borgo_csrf")!.value })).toBe(200);
  await acme.goto(at("acme", "/account"));
  await expect(acme.locator("#user")).toHaveText("ada of acme");
  await expect(acme.locator("#api-user")).toHaveText("ada of acme");
  await expect(acme.locator("#writes")).toHaveText("true");
  await globex.goto(at("globex", "/account"));
  await expect(globex.locator("#user")).toHaveText("nobody");
  await expect(globex.locator("#api-user")).toHaveText("nobody");
  await expect(globex.locator("#writes")).toHaveText("false");
  // the cookie carried over by hand is nobody's there
  const session = (await context.cookies(at("acme"))).find((c) => c.name.endsWith("borgo_session"))!;
  expect(session.domain).toBe("acme.localhost");
  await context.addCookies([{ name: session.name, value: session.value, url: at("globex") }]);
  await globex.goto(at("globex", "/account"));
  await expect(globex.locator("#user")).toHaveText("nobody");
  await expect(globex.locator("#api-user")).toHaveText("nobody");
  expect(errors).toEqual([]);
});

test("an island knows its tenant, on a page that is never hydrated, whatever rendered it", async ({ page }) => {
  for (const s of servers) {
    await page.goto(at("globex", "/static", s));
    await expect(page.locator("#badge")).toHaveText("globex pro 0");
    await hydrated(page.locator("#badge"));
    await page.click("#badge");
    await expect(page.locator("#badge")).toHaveText("globex pro 1");
  }
});

test("a tab open while its domain moves loads its next page whole, as the new tenant's", async ({ page }) => {
  const port = servers[0]!.port;
  await page.goto(at("shop"));
  await expect(page.locator("#brand")).toHaveText("Acme");
  // (by the router: the browser's own navigation would load it whole whoever it belongs to)
  await hydrated(page);
  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  await change(port, "do=move&host=shop.localhost&id=globex&forget=shop.localhost");
  await page.click("#to-account");
  await expect(page.locator("#account")).toHaveText("Globex </script><b> account");
  await expect(page.locator("#brand")).toHaveText("Globex </script><b>");
  expect(await brandOf(page)).toBe("rgb(0, 17, 187)");
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBeUndefined();
  await change(port, "do=move&host=shop.localhost&id=acme&forget=shop.localhost");
});

test("a tenant renamed is renamed in its kept pages, and one removed answers no open tab", async ({ page }) => {
  const port = servers[0]!.port;
  await change(port, "do=add&id=initech&host=initech.localhost&name=Initech&forget=initech.localhost");
  await page.goto(at("initech"));
  await expect(page.locator("#brand")).toHaveText("Initech");
  await change(port, "do=rename&id=initech&name=Initrode&forget=initech");
  // the tab's next page is whole: its layout would have kept the old name
  await page.click("#to-account");
  await expect(page.locator("#brand")).toHaveText("Initrode");
  await page.goto(at("initech"));
  await expect(page.locator("h1")).toHaveText("Initrode");
  await change(port, "do=remove&id=initech&forget=initech&forget=initech.localhost");
  const gone = page.waitForResponse((r) => r.url() === at("initech", "/account") && r.request().isNavigationRequest());
  await page.click("#to-account");
  expect((await gone).status()).toBe(404);
  await expect(page.locator("body")).toHaveText("nothing is served under that name");
  // and nobody else noticed
  expect((await ask(port, "acme.localhost", "/")).text).toContain("Acme");
});

test("borgo export refuses an app with tenants, and writes nothing", async () => {
  const done = spawnSync("bun", [cli, "export"], { windowsHide: true, cwd: dirs[1]!, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" }, timeout: 100_000 });
  expect(done.status).toBe(1);
  expect(done.stdout + done.stderr).toContain("the app has tenants (//borgo:tenant)");
});
