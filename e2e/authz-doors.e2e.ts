import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AREAS,
  CLOSED_BY,
  FROM_OUTSIDE,
  OWN,
  PACKAGE_CLOSED_BY,
  PACKAGE_DOORS,
  SECRET,
  SPELLED,
  appFilesWithPackages,
  type Area,
  type PackageDoor,
} from "../packages/borgo/test/fixtures/doors-app";

// Every door of an app, asked through the Go front by a visitor who may not
// come in. packages/borgo/test/authz-doors.test.ts asks the render service
// alone; this asks what a browser reaches: the front, with api/middleware.go
// and the page cache in it, and the render service behind.
//
// The app is the one that test asks - one subtree per way of closing one,
// the same things behind each door, each writing a line to a file when it
// runs - with the Go half and two kept pages of e2e/fixtures/authz-doors.
// Copied into examples/tasks, where borgo-framework and react resolve; the
// directory is borgo-*, which the example's tsconfig and the typecheck gate
// leave out, and removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_AUTHZ_PORT ?? "3493";
const apiPort = process.env.BORGO_E2E_AUTHZ_API_PORT ?? "3994";
const base = `http://127.0.0.1:${port}`;
let dir = "";
let log = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout;
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-authz-"));
  log = join(dir, "doors.log");
  cpSync(join(repo, "e2e", "fixtures", "authz-doors"), dir, { recursive: true });
  for (const [file, text] of Object.entries(appFilesWithPackages())) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  // the app lists packages, mounted inside its closed subtrees: what it takes of them
  run(["bun", cli, "packages", "accept"], dir);
  run(["bun", cli, "build"], dir);
  const out = openSync(join(tmpdir(), "borgo-authz-doors-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", out, out],
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: apiPort, SESSION_SECRET: "authz-e2e-secret-0123456789abcdef", DOORS_LOG: log },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the authz-doors app never answered");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// 5 subtrees through the front, the requests of the four tests after them,
// and the 12 packages mounted inside closed subtrees: 1 + 22 + 4 each
const ASKED = 481 + PACKAGE_DOORS.length * (1 + 22 + 4);

const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
let asked = 0;

type Ask = { method?: string; cookie?: boolean; headers?: Record<string, string>; body?: URLSearchParams };

// one request through the front: what ran because of it, and every byte of the answer
async function ask(path: string, init: Ask = {}) {
  const before = lines().length;
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    redirect: "manual",
    headers: { ...(init.cookie ? { Cookie: "user=ada" } : {}), ...(init.headers ?? {}) },
    ...(init.body ? { body: init.body } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const body = Buffer.from(await res.arrayBuffer()).toString("latin1");
  const head = [...res.headers].map(([name, value]) => `${name}: ${value}`).join("\n");
  asked++;
  return { status: res.status, body, head, type: res.headers.get("content-type") ?? "", cache: res.headers.get("x-borgo-cache") ?? "", ran: lines().slice(before) };
}

// What may run behind a closed door, and is documented to: beside a layout's
// loader that redirects, the loaders of the same route have started ("No
// waterfall", docs/pages-and-routing.md), and what they return is answered to
// nobody. On an intercepted navigation the layouts' loaders are gates, one
// after the other, and nothing has run: `gated`
const behind =
  (area: Area, gated = false) =>
  (line: string) => {
    if (!line.startsWith(`${area}.`) && !line.endsWith(`>${area}.interceptor`)) return false;
    if (area === "l" && !gated && (line === "l.page" || line === "l.index" || line === "l.slot")) return false;
    return true;
  };

// the closed door: nothing behind it ran, and none of its words are in the answer
async function closed(what: string, path: string, area: Area, init: Ask = {}, gated = false) {
  const answer = await ask(path, init);
  const shown = path.length > 160 ? `${path.slice(0, 160)}... (${path.length} characters)` : path;
  expect({ door: what, path: shown, ran: answer.ran.filter(behind(area, gated)) }).toEqual({ door: what, path: shown, ran: [] });
  expect({ door: what, path: shown, leaked: answer.body.includes(SECRET) || answer.head.includes(SECRET) }).toEqual({ door: what, path: shown, leaked: false });
  return answer;
}

const intercepts = (from: string) => {
  if (!from.startsWith("/") || from.startsWith("//")) return false;
  try {
    const path = decodeURIComponent(new URL(from, "http://from.invalid").pathname).replace(/\/+$/, "");
    return path === "/pub" || path === "/shelf";
  } catch {
    return false;
  }
};

test.describe.configure({ mode: "serial" });

test("with the cookie, each door runs what is behind it", async () => {
  for (const area of AREAS) {
    const document = await ask(`/${area}/7`, { cookie: true });
    expect([area, document.status, document.body.includes(`${SECRET} of ${area}.page`), [...document.ran].sort()]).toEqual([area, 200, true, [`${area}.page`, `${area}.slot`]]);
    const props = await ask(`/${area}/7?__borgo=props`, { cookie: true });
    expect([area, props.status, props.ran.includes(`${area}.page`)]).toEqual([area, 200, true]);
  }
  for (const area of OWN) {
    const into = await ask(`/${area}/7?__borgo=props&__borgo_from=%2Fpub`, { cookie: true });
    expect([area, into.status, into.ran, into.body.includes('"slot":"modal"')]).toEqual([area, 200, [`${area}.page`], true]);
    const out = await ask(`/open/1?__borgo=props&__borgo_from=%2F${area}`, { cookie: true });
    expect([area, out.status, out.ran, out.body.includes(`${SECRET} of ${area}.interceptor`)]).toEqual([area, 200, [`${area}.index`, `${area}.interceptor`], true]);
  }
  const card = await ask("/og/open/1.png");
  expect([card.status, card.type]).toEqual([200, "image/png"]);
});

for (const area of AREAS) {
  test(`behind ${CLOSED_BY[area]}: the document, HEAD, props, props ahead, the action, the card, no page`, async () => {
    const page = `/${area}/7`;
    for (const path of [page, `/${area}`, `${page}/`, `/${area}/%37`, `${page}?x=1`]) {
      const document = await closed("document", path, area);
      expect([path, document.status === 200 && document.body.includes("<h1>")]).toEqual([path, false]);
      await closed("HEAD", path, area, { method: "HEAD" });
      const sep = path.includes("?") ? "&" : "?";
      await closed("props", `${path}${sep}__borgo=props`, area);
      await closed("props ahead", `${path}${sep}__borgo=props`, area, { headers: { "X-Borgo-Prefetch": "1" } });
    }
    const form = () => new URLSearchParams({ name: "x" });
    for (const path of [page, `${page}?/default`, `${page}?/save`, `${page}?__borgo=props`]) {
      await closed("action", path, area, { method: "POST", body: form() });
      // as the browser's own form would send it: from this origin
      await closed("action, same origin", path, area, { method: "POST", body: form(), headers: { Origin: base, "Sec-Fetch-Site": "same-origin" } });
    }
    for (const path of [`/og/${area}/7.png`, `/og/${area}.png`, `/og/${area}/%37.png`]) {
      const card = await closed("card", path, area);
      expect([path, card.status === 200 && card.type === "image/png"]).toEqual([path, false]);
    }
    for (const path of [`/${area}/none/such`, `${page}/more`, `/${area}/(@side)`, `/${area}/(@modal)/(..)open/1`]) await closed("no page", path, area);
  });

  test(`behind ${CLOSED_BY[area]}: an intercepted navigation into it and out of it`, async () => {
    const page = `/${area}/7`;
    for (const from of FROM_OUTSIDE(area)) {
      const answer = await closed("intercepted into", `${page}?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, area, {}, intercepts(from));
      expect([from.slice(0, 80), answer.body.includes('"slot"')]).toEqual([from.slice(0, 80), false]);
    }
    for (const from of SPELLED(area)) {
      const answer = await closed("intercepted out of", `/open/1?__borgo=props&__borgo_from=${encodeURIComponent(from)}`, area, {}, true);
      // a subtree a middleware closes is no error: the navigation is answered as an ordinary one
      if (area === "m" || area === "w") expect([from, answer.status, answer.body.includes('"open":"open 1"'), answer.body.includes('"slot"')]).toEqual([from, 200, true, false]);
    }
  });
}

// the request the review gave for the layout's loader an interception dropped
test("a layout's loader that redirects answers an intercepted navigation as it answers the page", async () => {
  const document = await ask("/l/7");
  expect(document.status).toBeGreaterThanOrEqual(300);
  expect(document.status).toBeLessThan(400);
  expect(document.head).toContain("/login");
  const intercepted = await ask("/l/7?__borgo=props&__borgo_from=%2Fpub");
  expect(intercepted.ran).toEqual([]);
  expect(intercepted.body).not.toContain(SECRET);
  expect(`${intercepted.head}\n${intercepted.body}`).toContain("/login");
  // and with a loader of the interceptor's own, which the page's used to make way for
  const own = await ask("/l/7?__borgo=props&__borgo_from=%2Fshelf");
  expect(own.ran).toEqual([]);
  expect(own.body).not.toContain(SECRET);
});

// and the one for the interceptor behind a middleware of the page being left
test("an interceptor behind middleware.ts, or behind api/middleware.go, is not run for a request that only names its folder", async () => {
  for (const area of ["m", "w"] as const) {
    const anonymous = await ask(`/open/1?__borgo=props&__borgo_from=%2F${area}`);
    expect([area, anonymous.status, anonymous.ran, anonymous.body.includes('"open":"open 1"')]).toEqual([area, 200, [], true]);
  }
  // behind api/middleware.go the render service cannot ask, and does not guess: no interception there
  const signedIn = await ask("/open/1?__borgo=props&__borgo_from=%2Fw", { cookie: true });
  expect([signedIn.status, signedIn.ran, signedIn.body.includes('"slot"')]).toEqual([200, [], false]);
});

test("a document rendered with a failed slot is not the copy kept for everybody", async () => {
  writeFileSync(`${log}.down`, "");
  const broken = await ask("/kept");
  expect([broken.status, broken.body.includes("side: resting")]).toEqual([200, true]);
  rmSync(`${log}.down`);
  // the next visitor is rendered for: before the fix this was the broken copy, for five minutes
  for (let i = 0; i < 3; i++) {
    const next = await ask("/kept");
    expect([i, next.status, next.body.includes("side: resting"), next.body.includes("side: <!-- -->3<!-- --> online") || next.body.includes("side: 3 online")]).toEqual([i, 200, false, true]);
  }
});

test("__borgo_from on a document is no way past the page cache", async () => {
  const stamp = (body: string) => /rendered [\w-]+/.exec(body)?.[0];
  // an address with a query is a copy of its own, and is kept as any other:
  // before the fix each of these was a render
  for (const path of ["/plain?__borgo_from=%2Fpub", "/plain?x=1&__borgo_from=%2Fshelf", "/plain?%5F%5Fborgo_from=%2Fpub"]) {
    const first = await ask(path);
    expect([path, first.status, Boolean(stamp(first.body))]).toEqual([path, 200, true]);
    for (let i = 0; i < 3; i++) expect([path, stamp((await ask(path)).body)]).toEqual([path, stamp(first.body)]);
  }
});

test("in a browser: a link to a closed page ends at the sign-in, and the page is never shown over the one being left", async ({ page, context }) => {
  for (const area of ["g", "l", "m"] as const) {
    await page.goto(`${base}/pub`);
    await expect(page.locator("h1")).toHaveText("pub");
    await page.waitForFunction(() => document.documentElement.dataset.borgoReady !== undefined || true);
    await page.locator(`#to-${area}`).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator("h1")).toHaveText("sign in");
    expect(await page.content()).not.toContain(SECRET);
  }
  // with the cookie the same click opens it over /pub
  await context.addCookies([{ name: "user", value: "ada", url: base }]);
  await page.goto(`${base}/pub`);
  await page.locator("#to-g").click();
  await expect(page.locator('[role="dialog"]')).toContainText(`${SECRET} of g.page`);
  await expect(page).toHaveURL(/\/g\/7$/);
  await expect(page.locator("h1")).toHaveText("pub");
});

// --- packages mounted inside the closed subtrees ---------------------------------------
//
// Under each way of closing a subtree - and under a guard of a layout in a
// route group - one package inside the app's layout and one with a layout of
// its own. Through the front: api/middleware.go and the page cache included

const packageBehind = (door: PackageDoor) => (line: string) => line.startsWith(`${door.id}.`) && !(door.area === "kl" && line !== `${door.id}.action`);
async function packageClosed(what: string, door: PackageDoor, path: string, init: Ask = {}) {
  const answer = await ask(path, init);
  const at = { door: what, package: door.id, path };
  expect({ ...at, ran: answer.ran.filter(packageBehind(door)) }).toEqual({ ...at, ran: [] });
  expect({ ...at, leaked: answer.body.includes(SECRET) || answer.head.includes(SECRET) }).toEqual({ ...at, leaked: false });
  return answer;
}

test("with the cookie, a package's page behind each door is shown", async () => {
  for (const door of PACKAGE_DOORS) {
    const document = await ask(`${door.mount}/7`, { cookie: true });
    expect([door.id, document.status, document.body.includes(`${SECRET} of ${door.id}.page`)]).toEqual([door.id, 200, true]);
  }
});

for (const door of PACKAGE_DOORS) {
  test(`a package ${door.mode === "a" ? "inside the app's layout" : "with a layout of its own"}, behind ${PACKAGE_CLOSED_BY[door.area]}: every door`, async () => {
    const page = `${door.mount}/7`;
    for (const path of [page, door.mount, `${door.mount}/kept`, `${door.mount}/frozen`]) {
      const document = await packageClosed("document", door, path);
      expect([path, document.status === 200 && document.body.includes("<h1>")]).toEqual([path, false]);
      await packageClosed("HEAD", door, path, { method: "HEAD" });
      await packageClosed("props", door, `${path}?__borgo=props`);
      await packageClosed("props ahead", door, `${path}?__borgo=props`, { headers: { "X-Borgo-Prefetch": "1" } });
    }
    const form = () => new URLSearchParams({ name: "x" });
    await packageClosed("action", door, page, { method: "POST", body: form() });
    await packageClosed("action, same origin", door, page, { method: "POST", body: form(), headers: { Origin: base, "Sec-Fetch-Site": "same-origin" } });
    const card = await packageClosed("card", door, `/og${door.mount}/7.png`);
    expect([door.id, card.status === 200 && card.type === "image/png"]).toEqual([door.id, false]);
    await packageClosed("no page", door, `${door.mount}/none/such`);
    for (const from of ["/pub", door.mount]) await packageClosed("intercepted into", door, `${page}?__borgo=props&__borgo_from=${encodeURIComponent(from)}`);
  });
}

test("a kept page of a package, shown to who may see it, is never the copy answered to who may not", async () => {
  for (const door of PACKAGE_DOORS) {
    for (let i = 0; i < 2; i++) {
      const shown = await ask(`${door.mount}/kept`, { cookie: true });
      expect([door.id, shown.status, shown.body.includes(`${SECRET} of ${door.id}.kept`)]).toEqual([door.id, 200, true]);
    }
    await packageClosed("kept page", door, `${door.mount}/kept`);
    await packageClosed("kept page, props", door, `${door.mount}/kept?__borgo=props`);
  }
});

test("the matrix was asked whole", () => {
  // counted, so that a door taken out of the matrix is a line of a diff
  expect(asked).toBe(ASKED);
});
