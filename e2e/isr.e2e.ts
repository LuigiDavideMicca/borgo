import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remove } from "./page";

// these tests run in their own serial project: every other spec that touches
// tasks fires RevalidateTag("news") from the go api, and a parallel worker
// dropping the cache between two asserted hits is a flake, not a finding

type Res = { status: () => number; headers: () => Record<string, string>; text: () => Promise<string> };

// native fetch responses expose properties, playwright's expose methods; the
// restart test uses fetch (its server is not the configured baseURL), so it
// adapts to the shape everything here reads
const asRes = (r: Response): Res => ({
  status: () => r.status,
  headers: () => Object.fromEntries([...r.headers.entries()].map(([k, v]) => [k.toLowerCase(), v])),
  text: () => r.text(),
});

const stampOf = (html: string) => {
  const m = /<time data-testid="rendered-at">([^<]+)<\/time>/.exec(html);
  expect(m, "the news page carries no render stamp").not.toBeNull();
  return m![1];
};

// a cached page in two languages: a copy for each, chosen by what the
// browser asks for among the two the page declared
test("a cached page in two languages keeps a copy for each", async ({ request }) => {
  const ask = async (accept: string) => {
    const res = await request.get("/news", { headers: { "Accept-Language": accept } });
    expect(res.status()).toBe(200);
    const html = await res.text();
    return {
      state: res.headers()["x-borgo-cache"],
      spoken: res.headers()["content-language"],
      vary: res.headers()["vary"] ?? "",
      heading: /<h1 data-testid="newsroom">([^<]+)<\/h1>/.exec(html)?.[1],
      lang: /<html[^>]* lang="([^"]+)"/.exec(html)?.[1],
      title: /<title>([^<]+)<\/title>/.exec(html)?.[1],
      stamp: stampOf(html),
    };
  };
  const italian = await ask("it-IT,it;q=0.9,en;q=0.8");
  expect(italian).toMatchObject({ spoken: "it", heading: "Redazione", lang: "it", title: "Notizie · borgo" });
  expect(italian.vary.toLowerCase()).toContain("accept-language");
  // another Italian browser, spelled otherwise: the very same copy
  const again = await ask("it");
  expect(again).toMatchObject({ state: "hit", heading: "Redazione", stamp: italian.stamp });
  // an English one is not handed it
  const english = await ask("en-GB,en;q=0.9");
  expect(english).toMatchObject({ spoken: "en", heading: "Newsroom", lang: "en", title: "News · borgo" });
  expect(english.stamp).not.toBe(italian.stamp);
  // a language the page is not written in gets the first it declared
  const german = await ask("de-DE,de;q=0.9");
  expect(german).toMatchObject({ state: "hit", spoken: "en", heading: "Newsroom", stamp: english.stamp });
  // and what a visitor sends chooses a copy and goes no further
  const odd = await ask("it;q=0.9, <b>x</b>");
  expect(odd).toMatchObject({ state: "hit", stamp: italian.stamp });
});

// a render for one visitor - here a session whose token has to be issued,
// which the cache steps aside for - is asked in the same one tag: the page
// reads one of its own languages whichever way it is answered
test("a page with languages rendered for one visitor is told the same one tag", async ({ playwright, baseURL }) => {
  // the port of the server under test, which BORGO_E2E_PORT may have moved
  const alone = await playwright.request.newContext({ baseURL });
  const res = await alone.get("/news", {
    headers: { Cookie: "borgo_session=not-a-real-one", "Accept-Language": "de-DE,de;q=0.9,it;q=0.8" },
  });
  expect(res.status()).toBe(200);
  const html = await res.text();
  // not from the cache: this visitor's own render
  expect(res.headers()["x-borgo-cache"]).toBe("bypass");
  expect(/<h1 data-testid="newsroom">([^<]+)<\/h1>/.exec(html)?.[1]).toBe("Redazione");
  expect(/<html[^>]* lang="([^"]+)"/.exec(html)?.[1]).toBe("it");
  expect(res.headers()["content-language"]).toBe("it");
  expect((res.headers()["vary"] ?? "").toLowerCase()).toContain("accept-language");
  await alone.dispose();
});

const snap = async (res: Res) => {
  expect(res.status()).toBe(200);
  return { state: res.headers()["x-borgo-cache"], stamp: stampOf(await res.text()) };
};

// the cache may be warm, cold or stale from a previous run (persistence plus
// reuseExistingServer), so tests start from a proven steady state: two
// consecutive hits with the same stamp
async function settleHit(get: () => Promise<Res>) {
  const deadline = Date.now() + 20_000;
  let last = await snap(await get());
  for (;;) {
    const next = await snap(await get());
    if (last.state === "hit" && next.state === "hit" && last.stamp === next.stamp) return next;
    if (Date.now() > deadline) throw new Error(`/news never settled on a hit (last: ${next.state})`);
    last = next;
    await new Promise((r) => setTimeout(r, 250));
  }
}

test("a cached page replays the same render until the go api drops the tag", async ({ request }) => {
  const settled = await snap(await request.get("/news"));
  expect(["miss", "hit", "stale"]).toContain(settled.state);
  const cached = await settleHit(() => request.get("/news"));

  const created = await request.post("/api/tasks", {
    data: { title: `isr probe ${Date.now()}`, body: "" },
  });
  expect(created.status()).toBe(201);
  const { task } = await created.json();

  // RevalidateTag rides the push channel, so the drop is asynchronous: poll
  // until the stamp moves instead of asserting the very next response
  const deadline = Date.now() + 15_000;
  let fresh = await snap(await request.get("/news"));
  while (fresh.stamp === cached.stamp) {
    if (Date.now() > deadline) throw new Error("RevalidateTag never reached the front server");
    await new Promise((r) => setTimeout(r, 250));
    fresh = await snap(await request.get("/news"));
  }
  expect(fresh.stamp).not.toBe(cached.stamp);

  await request.delete(`/api/tasks/${task.ID}`);
});

// production pages carry a csp nonce; a cached copy must re-mint it per
// replay, never freeze one for everyone - the render stamp proves the copy
// is shared while the nonce proves the security header is not
test("two replays of one cached copy carry two different csp nonces", async ({ request }) => {
  await settleHit(() => request.get("/news"));
  const nonceOf = (h: Record<string, string>) =>
    /'nonce-([^']+)'/.exec(h["content-security-policy"] ?? "")?.[1];
  const first = await request.get("/news");
  const second = await request.get("/news");
  const a = nonceOf(first.headers());
  const b = nonceOf(second.headers());
  expect(a).toBeTruthy();
  expect(b).toBeTruthy();
  expect(a).not.toBe(b);
  // the body agrees with its own header, or the scripts would not run
  expect(await first.text()).toContain(`nonce="${a}"`);
});

// the copy is shared by construction - rendered as nobody - so a logged-in
// visitor gets the same bytes as everyone, and nothing personal comes back
test("a request carrying cookies gets the shared copy, nothing personal attached", async ({ request }) => {
  const cached = await settleHit(() => request.get("/news"));
  const res = await request.get("/news", { headers: { cookie: "session=whoever" } });
  expect(res.status()).toBe(200);
  expect(res.headers()["x-borgo-cache"]).toBe("hit");
  expect(stampOf(await res.text())).toBe(cached.stamp);
  expect(res.headers()["set-cookie"]).toBeUndefined();
});

test("pages without a revalidate export are untouched", async ({ request }) => {
  const res = await request.get("/about");
  expect(res.status()).toBe(200);
  expect(res.headers()["x-borgo-cache"]).toBeUndefined();
});

// hunting round 2: /ne%77s IS /news per rfc 3986, and every spelling the
// server accepted became its own cache key - one page, unbounded stored
// renders under an unauthenticated flood. one spelling survives, at the door
test("a percent-alias of a cached page is redirected, never cached apart", async ({ request }) => {
  await settleHit(() => request.get("/news"));
  const res = await request.get("/ne%77s", { maxRedirects: 0 });
  expect(res.status()).toBe(308);
  expect(res.headers().location).toBe("/news");
  // and following it lands on the one shared copy
  const followed = await request.get("/ne%77s");
  expect(followed.status()).toBe(200);
  expect(followed.headers()["x-borgo-cache"]).toBe("hit");
});

// a restart with the same build must come back warm: same stamp, no re-render.
// this needs its own instance - killing the shared webServer is not an option -
// with its own cache dir, or it would trade pages with the :3400 server
test("a restarted server serves the persisted copy of the page", async ({}, testInfo) => {
  testInfo.setTimeout(240_000);
  const appDir = join(process.cwd(), "examples", "tasks");
  const base = "http://localhost:3420";
  const cacheDir = mkdtempSync(join(tmpdir(), "borgo-isr-"));
  const env = {
    ...process.env,
    PORT: "3420",
    API_PORT: "3921",
    DB_PATH: "e2e-isr.db",
    BORGO_CACHE_DIR: cacheDir,
  };

  const boot = async (): Promise<ChildProcess> => {
    const child = spawn("bun", ["run", "start"], {
      windowsHide: true,
      cwd: appDir,
      shell: process.platform === "win32",
      stdio: "ignore",
      env,
    });
    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        const res = await fetch(base + "/news", { signal: AbortSignal.timeout(1_000) });
        // up is not enough: a front that asked the render service for its
        // route table before it answered serves pages fresh, with no cache
        // state, and asks again a second later. A page answered then says
        // nothing of the copy on disk - seen on a loaded machine, where the
        // request after the restart fell in that second
        if (res.ok && res.headers.get("x-borgo-cache")) return child;
      } catch {}
      if (Date.now() > deadline) throw new Error("isr prod server never became ready");
      await new Promise((r) => setTimeout(r, 500));
    }
  };

  const down = async (child: ChildProcess) => {
    const gone = child.exitCode === null && child.signalCode === null ? new Promise((done) => child.once("exit", done)) : null;
    if (child.pid) {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child.kill("SIGINT");
    }
    await Promise.race([gone, new Promise((done) => setTimeout(done, 30_000))]);
    // the port must actually free up before the second boot claims it: refused, and not only slow to answer
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        await fetch(base + "/news", { signal: AbortSignal.timeout(1_000) });
      } catch (error) {
        if ((error as Error).name !== "TimeoutError") return;
      }
      if (Date.now() > deadline) throw new Error("port 3420 never freed after the kill");
      await new Promise((r) => setTimeout(r, 250));
    }
  };

  let server = await boot();
  try {
    const cached = await settleHit(async () => asRes(await fetch(base + "/news")));

    // saving is fire-and-forget behind the response: wait for the meta file
    // to land before pulling the plug
    const saved = Date.now() + 10_000;
    while (!readdirSync(cacheDir).some((f) => f.endsWith(".json"))) {
      if (Date.now() > saved) throw new Error("the cached page never reached the disk");
      await new Promise((r) => setTimeout(r, 250));
    }

    await down(server);
    server = await boot();

    const after = await snap(asRes(await fetch(base + "/news")));
    // a slow runner can cross the revalidate window between the two boots, in
    // which case the copy is served stale - either way it is the same render,
    // which is what proves the disk round-trip
    expect(["hit", "stale"]).toContain(after.state);
    expect(after.stamp).toBe(cached.stamp);
  } finally {
    await down(server);
    await remove(cacheDir, join(appDir, "e2e-isr.db"));
  }
});
