import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/sites: three sites from one process, modelled on the
// smart-state family - the family's and two of one framework each - built by
// borgo and served by the go front and the render service together. Copied
// into examples/tasks, where borgo-framework and react resolve; the directory
// is borgo-*, which the example's tsconfig and the typecheck gate leave out,
// and removed afterwards. The browser reaches the names by the project's
// host-resolver rule (playwright.config.ts); node names them in Host
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = 3475;
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; text: string };

// a request to the server under a Host of the caller's choosing
const get = (host: string, path: string, headers: Record<string, string> = {}): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { Host: host, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        resolve({ status: res.statusCode!, headers: res.headers, body, text: body.toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end();
  });

const text = (html: string, id: string) => new RegExp(`id="${id}">([^<]*)<`).exec(html)?.[1];

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-sites-"));
  cpSync(join(repo, "e2e", "fixtures", "sites"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-sites-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: String(port),
      API_PORT: "3976",
      SESSION_SECRET: "sites-e2e-secret-0123456789abcdef",
      BORGO_CDN: "1",
    },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      // a page, not /healthz: the front answers that before the render service is up
      if ((await get("smart-state.test", "/")).status === 200) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the sites app never answered");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
  await remove(dir);
});

test("each name is its site: the loader, the api it calls, the head and the analytics of that site", async () => {
  for (const [host, id, origin, counter] of [
    ["smart-state.test", "family", "https://smart-state.test", "6751d532-family"],
    ["www.smart-state.test", "family", "https://smart-state.test", "6751d532-family"],
    ["react-smart-state.test", "react", "https://react-smart-state.test", "e7231413-react"],
    ["vue-smart-state.test", "vue", "https://vue-smart-state.test", "bb7acf30-vue"],
  ] as const) {
    const res = await get(host, "/");
    expect(res.status).toBe(200);
    expect(text(res.text, "loaded")).toBe(id);
    // borgo.Site and borgo.SiteOrigin in the handler the loader called
    expect(text(res.text, "api")).toBe(id);
    expect(text(res.text, "api-origin")).toBe(origin);
    expect(res.text).toContain(`<link rel="canonical" href="${origin}/"`);
    // href() writes a path of the one route table, never a host: the link
    // is the same on every site, and followed under a site's name it is
    // that site's page
    expect(res.text).toContain('id="to-docs" href="/docs/intro"');
    const doc = await get(host, "/docs/intro");
    expect(doc.status).toBe(200);
    expect(doc.text).toContain(`${origin}/og/docs/intro.png`);
    // the counter of this site, with the document's nonce - or, for a copy
    // a cdn may keep, allowed by 'self' once the nonce is traded for hashes
    expect(res.text).toMatch(new RegExp(`<script nonce="[0-9a-f]+" defer src="/_u/script.js" data-website-id="${counter}"`));
    expect(res.text).toContain(`id="borgo-site"`);
  }
});

test("a name no site answers under goes to the default site, and loopback is the default's", async () => {
  const other = await get("old-name.test", "/docs/intro?x=1");
  expect(other.status).toBe(308);
  expect(other.headers.location).toBe("https://smart-state.test/docs/intro?x=1");
  expect(text((await get(`127.0.0.1:${port}`, "/")).text, "loaded")).toBe("family");
});

test("a client stating the front's header is not believed", async () => {
  const res = await get("react-smart-state.test", "/", { "X-Borgo-Site": "vue" });
  expect(text(res.text, "loaded")).toBe("react");
  expect(JSON.parse((await get("react-smart-state.test", "/api/site", { "X-Borgo-Site": "vue" })).text)).toEqual({ site: "react", origin: "https://react-smart-state.test" });
});

test("sitemap, robots, feeds and llms.txt are each site's, under its origin", async () => {
  const family = await get("smart-state.test", "/sitemap.xml");
  expect(family.text).toContain("<loc>https://smart-state.test/react</loc>");
  const react = await get("react-smart-state.test", "/sitemap.xml");
  expect(react.text).toContain("<loc>https://react-smart-state.test/docs/intro</loc>");
  expect(react.text).not.toContain("/react</loc>");
  expect((await get("vue-smart-state.test", "/robots.txt")).text).toContain("Sitemap: https://vue-smart-state.test/sitemap.xml");
  const feed = (await get("react-smart-state.test", "/changelog/feed.xml")).text;
  expect(feed).toContain("<title>@smart-state/react releases</title>");
  expect(feed).toContain('href="https://react-smart-state.test/changelog/feed.xml"');
  const llms = (await get("vue-smart-state.test", "/llms.txt")).text;
  expect(llms.startsWith("# vue-smart-state\n")).toBe(true);
  expect(llms).toContain("(https://vue-smart-state.test/docs/intro)");
  // the feed link in the head is the site's too
  expect((await get("vue-smart-state.test", "/")).text).toContain('title="@smart-state/vue releases" href="https://vue-smart-state.test/changelog/feed.xml"');
});

test("a page of one site alone is a 404 on the others", async () => {
  expect((await get("smart-state.test", "/react")).status).toBe(200);
  expect((await get("react-smart-state.test", "/react")).status).toBe(404);
});

test("a card is drawn for the site it is asked for, and named under its origin", async () => {
  const doc = (await get("react-smart-state.test", "/docs/intro")).text;
  expect(doc).toContain('<meta property="og:image" content="https://react-smart-state.test/og/docs/intro.png"');
  expect(doc).toContain('content="react-smart-state: intro"');
  const react = await get("react-smart-state.test", "/og/docs/intro.png");
  const vue = await get("vue-smart-state.test", "/og/docs/intro.png");
  expect(react.status).toBe(200);
  expect(react.headers["content-type"]).toBe("image/png");
  expect(Buffer.compare(react.body, vue.body)).not.toBe(0);
});

test("a cached page is one copy per site, tagged with its site, and dropped by that tag alone", async () => {
  const at = async (host: string) => {
    const res = await get(host, "/");
    return { at: text(res.text, "at"), cache: res.headers["x-borgo-cache"], keys: String(res.headers["surrogate-key"] ?? "") };
  };
  await at("react-smart-state.test");
  await at("vue-smart-state.test");
  const react = await at("react-smart-state.test");
  const vue = await at("vue-smart-state.test");
  expect(react.cache).toBe("hit");
  expect(vue.cache).toBe("hit");
  expect(react.at).not.toBe(vue.at);
  // the page's own tag and its site's, for a cdn's purge
  expect(react.keys.split(" ").sort()).toEqual(["home", "site:react"]);
  expect(JSON.parse((await get("react-smart-state.test", "/api/drop-site?site=react")).text)).toEqual({ error: "" });
  const reactAfter = await at("react-smart-state.test");
  const vueAfter = await at("vue-smart-state.test");
  expect(reactAfter.at).not.toBe(react.at);
  expect(vueAfter.at).toBe(vue.at);
  expect(vueAfter.cache).toBe("hit");
  // every name of a site shares its one copy
  const bare = await at("smart-state.test");
  const www = await at("www.smart-state.test");
  expect(www.cache).toBe("hit");
  expect(www.at).toBe(bare.at);
});

test("useSite hydrates, and a client navigation stays on the site", async ({ page }) => {
  const base = `http://react-smart-state.test:${port}`;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(base + "/");
  await expect(page.locator("h1")).toHaveText("React");
  await hydrated(page);
  await page.locator("#hydrated").click();
  await expect(page.locator("#hydrated")).toHaveText("clicked 1");
  await page.locator("#to-docs").click();
  await expect(page.locator("#doc")).toHaveText("React intro");
  await expect(page.locator("#brand")).toHaveText("react-smart-state");
  await expect(page).toHaveURL(base + "/docs/intro");
  // the analytics script is asked for at the site's own address (a 404 here: no counter runs in the fixture)
  // and a name of plain http is no secure context, which Chrome says of the COOP header
  expect(errors.filter((e) => !/_u\/script\.js|404|Cross-Origin-Opener-Policy/.test(e))).toEqual([]);
});
