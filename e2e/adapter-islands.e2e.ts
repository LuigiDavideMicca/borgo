import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as ask, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, firefox, test, webkit, type Browser, type Page } from "@playwright/test";
import { startDev, type DevSession } from "./dev-session";
import { counts, freePort, hydrated, remove } from "./page";

// Islands of Svelte, Vue and Solid (borgo-framework/adapters), in a browser:
// the same app rendered by react-dom/server and by borgo's own renderer
// (BORGO_ENGINE=2), each a build and a server of its own under the default
// Content-Security-Policy, then exported, then in borgo dev. The compilers and
// the frameworks are those of e2e/fixtures/client-entries, a member of the
// workspace: the copy of the fixture is given its node_modules.
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const fixture = join(repo, "e2e", "fixtures", "adapter-islands");
const frameworks = (dir: string) => symlinkSync(join(repo, "e2e", "fixtures", "client-entries", "node_modules"), join(dir, "node_modules"), "junction");

const dirs: string[] = [];
const servers: ChildProcess[] = [];
const stop = (proc: ChildProcess) => {
  if (!proc.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true });
  else proc.kill("SIGINT");
};
test.afterAll(async () => {
  for (const relay of relays) relay.close(), relay.closeAllConnections();
  for (const server of servers) stop(server);
  await remove(...dirs);
});

const run = (args: string[], cwd: string, env: Record<string, string>) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", windowsHide: true, timeout: 300_000, env: { ...process.env, BORGO_HOST: "127.0.0.1", NO_COLOR: "1", ...env } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout + done.stderr;
};

function app(name: string): string {
  const dir = mkdtempSync(join(repo, "examples", "tasks", `borgo-adapter-islands-${name}-`));
  dirs.push(dir);
  cpSync(fixture, dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  frameworks(dir);
  run(["go", "mod", "tidy"], dir, {});
  return dir;
}

type Served = { base: string; dir: string; log: () => string };
async function serve(name: string, env: Record<string, string>, files: Record<string, string> = {}): Promise<Served> {
  const dir = app(name);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  run(["bun", cli, "build"], dir, env);
  // production has no compiler and no framework: what the server renders with is in the build
  rmSync(join(dir, "node_modules"), { recursive: true, force: true });
  const [port, api] = [await freePort(), await freePort()];
  const base = `http://127.0.0.1:${port}`;
  let log = "";
  const server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(api), BORGO_ORIGIN: base, NO_COLOR: "1", ...env },
  });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => (log += chunk));
  servers.push(server);
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(2_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`the ${name} server never answered:\n${log}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  return { base, dir, log: () => log };
}

// The same app, where what matches takes longer to come. Not by page.route(), which puts the browser's cache out: react's
// script moves a late part with the sheet in front of it, and the browser asks its cache for the sheet again. Without one
// the part stands there for a moment without it, which no visitor sees
const relays: Server[] = [];
async function slowly(base: string, what: RegExp, ms: number): Promise<string> {
  const { hostname, port } = new URL(base);
  const relay = createHttpServer((asked, answer) => {
    const on = () => {
      const further = ask({ hostname, port, path: asked.url, method: asked.method, headers: asked.headers }, (from) => {
        answer.writeHead(from.statusCode!, from.headers);
        from.pipe(answer);
      });
      // (a browser that has left, or an app that is gone)
      further.on("error", () => answer.destroy());
      answer.on("close", () => further.destroy());
      asked.pipe(further);
    };
    if (what.test(asked.url!)) setTimeout(on, ms);
    else on();
  });
  relays.push(relay);
  await new Promise<void>((done) => relay.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
}

// a refused script or style, a thrown error, a hydration mismatch: each is said here
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    // webkit's note on a header of every document of borgo's
    if ((m.type() === "error" || m.type() === "warning") && !m.text().includes("cross-origin isolated")) errors.push(m.text());
  });
  return errors;
};

const island = (page: Page, name: string, nth = 0) => page.locator(`[data-borgo-island="${name}"]`).nth(nth);
// the server's own element, marked before any script of the page runs: what hydrates keeps it
const markServerButtons = (page: Page) =>
  page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState === "interactive") for (const button of document.querySelectorAll("[data-borgo-island] button")) (button as HTMLElement & { fromServer?: boolean }).fromServer = true;
    });
  });
const fromServer = (page: Page, name: string, nth = 0) => island(page, name, nth).locator("button").evaluate((el) => (el as HTMLElement & { fromServer?: boolean }).fromServer === true);

async function clicks(page: Page, name: string, from: number, nth = 0) {
  const word = name.toLowerCase();
  await counts(island(page, name, nth).locator("button"), `${word} ${from}`, `${word} ${from + 1}`);
}

async function hydratesAll(page: Page, base: string) {
  const errors = watchErrors(page);
  await markServerButtons(page);
  await page.goto(`${base}/static`);
  await clicks(page, "Svelte", 1);
  await clicks(page, "Svelte", 5, 1);
  await clicks(page, "Vue", 2);
  await clicks(page, "Solid", 3);
  await clicks(page, "Solid", 7, 1);
  for (const [name, nth] of [["Svelte", 0], ["Svelte", 1], ["Vue", 0], ["Solid", 0], ["Solid", 1]] as const) expect(await fromServer(page, name, nth), `${name} ${nth}`).toBe(true);
  await expect(island(page, "Away").locator(".away")).toHaveText(/^wide \d+$/);
  // text of a prop is text
  await expect(island(page, "Vue").locator("h2")).toHaveText("static (</script><b>)");
  // only once it is seen
  const far = island(page, "Vue", 1).locator("button");
  expect(await far.evaluate((el) => "_vei" in el || !!(el as { __vnode?: unknown }).__vnode)).toBe(false);
  await far.scrollIntoViewIfNeeded();
  await clicks(page, "Vue", 9, 1);
  // solid takes one page over once, and is done at the first event: this one comes after
  await clicks(page, "Solid", 8, 2);
  expect(await fromServer(page, "Solid", 2)).toBe(true);
  expect(errors).toEqual([]);
}

// What the three frameworks take for their own, sent as props: a node of
// Solid's, a node, an attribute, a listener of Vue's, the slots of Svelte's.
// Under the policy a script file of the same origin is the one that would run
const FILE = "/up/avatar.js";
const MARKUP = `<script src="${FILE}"></script><a href="https://evil.example/">sign in</a><img src="data:," onerror="window.__ran=true">`;
const VNODE = { __v_isVNode: true, type: "script", props: { src: FILE }, children: null, shapeFlag: 1 };
const SHAPES: Record<string, Record<string, unknown>> = {
  "a node of solid's": { text: { t: MARKUP } },
  "one in a list": { text: "a", rows: [{ t: MARKUP }] },
  "one deeper": { text: [[{ t: MARKUP }]] },
  "a node of the dom's": { text: { nodeType: 1, outerHTML: MARKUP } },
  "a node of vue's as the props": { text: "a", ...VNODE },
  "a node of vue's as a prop": { text: VNODE },
  "attributes of vue's": { text: "a", ".innerHTML": MARKUP, "^srcdoc": MARKUP, ".outerHTML": MARKUP },
  "attributes": { text: "a", innerHTML: MARKUP, srcdoc: MARKUP, dangerouslySetInnerHTML: { __html: MARKUP } },
  listeners: { text: "a", onclick: "window.__ran=true", onClick: "window.__ran=true", onVnodeMounted: "window.__ran=true" },
  "slots of svelte's": { text: "a", children: { t: MARKUP }, $$slots: { default: true }, $$events: { click: "window.__ran=true" } },
};

async function shaped(page: Page, base: string, paths = ["/shaped", "/shaped-hydrated"]) {
  for (const path of paths) {
    for (const name of ["SaySolid", "SayVue", "SaySvelte"]) {
      for (const client of ["load", "only"]) {
        for (const [what, given] of Object.entries(SHAPES)) {
          const said = `${path} ${name} ${client}: ${what}`;
          await page.goto(`${base}${path}?i=${name}&c=${client}&p=${encodeURIComponent(JSON.stringify(given))}`);
          // one beside it is taken over: so was this one, or it has failed
          // (not by the mouse: under borgo dev the overlay stands over a page with an island that failed)
          await expect(async () => {
            await page.locator(".late").dispatchEvent("click");
            await expect(page.locator(".late")).toHaveText(/^beside [1-9]/, { timeout: 200 });
          }, said).toPass({ timeout: 15_000 });
          const found = await page.evaluate(() => {
            const own = document.querySelector("[data-borgo-island]")!;
            for (const el of own.querySelectorAll<HTMLElement>("*")) if (el.tagName !== "BUTTON") el.click();
            return { ran: "__ran" in window, markup: own.querySelectorAll("script, a, img, iframe").length, attributes: [...own.querySelectorAll("*")].flatMap((el) => [...el.attributes]).filter((a) => /^on|srcdoc|href/i.test(a.name) && a.ownerElement!.tagName !== "SECTION").length };
          });
          expect(found, said).toEqual({ ran: false, markup: 0, attributes: 0 });
        }
      }
    }
    // and one that is as it should be is drawn and taken over
    for (const name of ["SaySolid", "SayVue", "SaySvelte"]) {
      await page.goto(`${base}${path}?i=${name}&p=${encodeURIComponent('{"text":"<b>fine</b>","rows":["r"]}')}`);
      await expect(island(page, name).locator("p")).toHaveText("<b>fine</b>");
      await clicks(page, name, 0);
    }
  }
}

// markup a script of the page puts in it - a comment, sanitised or not - before the islands' loader runs
// (KEY and ID in it: the page's key, and the id of its Late)
const putIn = (page: Page, markup: string) =>
  page.addInitScript((body) => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive") return;
      const table = document.querySelector("script[data-borgo-islands]");
      const key = table?.getAttribute("data-borgo-islands") ?? "";
      const id = document.querySelector(".late")?.closest("[data-borgo-iid]")?.getAttribute("data-borgo-iid") ?? "";
      const el = document.createElement("div");
      el.id = "put";
      el.innerHTML = body.replaceAll("KEY", key).replaceAll("ID", id);
      document.body.append(el);
    });
  }, markup);

let react: Served;
let engine: Served;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  test.setTimeout(600_000);
  react = await serve("react", {});
  engine = await serve("engine", { BORGO_ENGINE: "2" }, KEPT);
});

// a kept component with one of each in it, twice on a page (borgo-framework/keep is for BORGO_ENGINE=2)
const KEPT = {
  "lib/kept.tsx": `import { Island } from "borgo-framework";
import { keep } from "borgo-framework/keep";
let times = 0;
export const Three = keep("three", { revalidate: 3600 }, () => {
  const label = { text: "static", tags: ["</script><b>"] };
  return <div data-times={++times}><Island name="Svelte" props={{ label, start: 1 }} /><Island name="Vue" props={{ label, start: 2 }} /><Island name="Solid" props={{ label, start: 3 }} /><Island name="Away" client="only" /></div>;
});
`,
  "pages/kept.tsx": `import { Three } from "../lib/kept";
export const hydrate = false;
export default () => <main><h1>kept</h1><Three /><Three /></main>;
`,
  // a page kept for everybody, whose parts are each visitor's: one in time, one after the page's end
  "lib/live.tsx": `import { Island } from "borgo-framework";
import { live } from "borgo-framework/keep";
import { useId } from "react";
const Both = ({ start }: { start: number }) => <div id={useId()}><Island name="React" props={{ label: "of " + start }} /><Island name="Svelte" props={{ label: { text: "live", tags: [] }, start }} /></div>;
export const Soon = live("soon", { fallback: null }, () => <Both start={10} />);
export const Later = live("later", { fallback: <p>wait</p> }, async () => { await new Promise((r) => setTimeout(r, 600)); return <Both start={20} />; });
`,
  "pages/live.tsx": `import { Later, Soon } from "../lib/live";
export const hydrate = false;
export const revalidate = 3600;
export default () => <main><h1>live</h1><Later /><p>between</p><Soon /></main>;
`,
};
test("in a kept component: the copy is one, and each page's are its own", async ({ page, request }) => {
  const get = async () => (await request.get(`${engine.base}/kept`)).text();
  // the renderer is loaded by the first server page
  await expect(async () => expect(await get()).toContain("data-borgo-key")).toPass();
  const times = async () => [...(await get()).matchAll(/data-times="(\d+)"/g)].map((m) => m[1]);
  // (until then react-dom/server draws it, which keeps nothing: each of the two has a time of its own)
  await expect(async () => {
    const [first, second] = await times();
    expect(first).toBe(second);
  }).toPass();
  const [one, two] = await times();
  expect(one).toBe(two);
  expect(await times()).toEqual([one, one]);
  const html = await get();
  expect(html.slice(0, html.indexOf("</head>")).match(/<link rel="stylesheet" href="\/assets\/island-/g)).toHaveLength(3);
  expect(html).not.toContain("<b>");
  const errors = watchErrors(page);
  await markServerButtons(page);
  await page.goto(`${engine.base}/kept`);
  for (const nth of [1, 0]) {
    for (const [name, from] of [["Svelte", 1], ["Vue", 2], ["Solid", 3]] as const) {
      await clicks(page, name, from, nth);
      expect(await fromServer(page, name, nth), `${name} ${nth}`).toBe(true);
    }
    await expect(island(page, "Away", nth).locator(".away")).toHaveText(/^wide \d+$/);
  }
  const ids = await page.evaluate(() => [...document.querySelectorAll("main [id], main [data-borgo-iid]")].map((el) => el.id || el.getAttribute("data-borgo-iid")));
  expect(new Set(ids).size).toBe(ids.length);
  expect(errors).toEqual([]);
});

test("in a live part of a kept page: in its place or late, each island is the server's, taken over", async ({ page, request }) => {
  await expect(async () => expect((await request.get(`${engine.base}/live`)).headers()["x-borgo-cache"]).toBe("hit")).toPass();
  const html = await (await request.get(`${engine.base}/live`)).text();
  expect(html).toContain("<p>wait</p>");
  expect(html.indexOf("<template>")).toBeGreaterThan(html.indexOf("between"));
  const errors = watchErrors(page);
  await markServerButtons(page);
  await page.goto(`${engine.base}/live`);
  await expect(page.locator("main > p")).toHaveText(["between"]);
  // (the late one stands first on the page)
  for (const [nth, from] of [[0, 20], [1, 10]] as const) {
    await clicks(page, "Svelte", from, nth);
    expect(await fromServer(page, "Svelte", nth), `Svelte ${nth}`).toBe(true);
    // react's, with one of vue's inside it
    const own = page.locator(".react > button").nth(nth);
    await expect(async () => {
      await own.click();
      await expect(own).toHaveText(/^react [1-9]/, { timeout: 200 });
    }).toPass();
    const n = /\d+/.exec(await own.innerText())![0];
    await expect(island(page, "Vue", nth).locator("h2")).toHaveText(`of ${from} ${n} ()`);
    expect(await own.evaluate((el) => (el as HTMLElement & { fromServer?: boolean }).fromServer === true)).toBe(true);
  }
  const ids = await page.evaluate(() => [...document.querySelectorAll("main [id], main [data-borgo-iid]")].map((el) => el.id || el.getAttribute("data-borgo-iid")));
  expect(new Set(ids).size).toBe(ids.length);
  expect(errors).toEqual([]);
});

for (const [renderer, served] of [["react-dom/server", () => react], ["borgo's renderer", () => engine]] as const) {
  test.describe(renderer, () => {
    test("a page that does not hydrate: each island is the server's, taken over", async ({ page, request }) => {
      const { base } = served();
      const res = await request.get(`${base}/static`);
      const html = await res.text();
      const csp = res.headers()["content-security-policy"]!;
      expect(csp).toContain("script-src 'self' 'nonce-");
      const srcs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
      // the loader alone: no react, no client.js
      expect(srcs).toHaveLength(1);
      expect(srcs[0]).toMatch(/^\/assets\/islands-adapters-[a-z0-9]+\.js$/);
      const head = html.slice(0, html.indexOf("</head>"));
      expect([...head.matchAll(/<link rel="stylesheet" href="\/assets\/(island-\w+)-/g)].map((m) => m[1]).sort()).toEqual(["island-Solid", "island-Svelte", "island-Vue"]);
      expect(head).toContain('<meta name="from-svelte" content="static"');
      expect(html).not.toContain("<b>");
      await hydratesAll(page, base);
    });

    test("a page react hydrates: props go in without mounting again", async ({ page }) => {
      const errors = watchErrors(page);
      await markServerButtons(page);
      await page.goto(`${served().base}/hydrated`);
      await clicks(page, "Svelte", 1);
      await clicks(page, "Vue", 2);
      await clicks(page, "Solid", 3);
      await page.locator("#more").click();
      for (const name of ["Svelte", "Vue", "Solid"]) {
        await expect(island(page, name).locator("h2")).toHaveText(`n1 (<b>&"', é)`);
        expect(await fromServer(page, name), name).toBe(true);
      }
      // the state each one held
      await expect(island(page, "Svelte").locator("button")).toHaveText("svelte 2");
      await expect(island(page, "Vue").locator("button")).toHaveText("vue 3");
      await expect(island(page, "Solid").locator("button")).toHaveText("solid 4");
      await expect(island(page, "Svelte").locator("button")).toHaveCSS("color", "rgb(200, 40, 0)");
      await expect(island(page, "Svelte").locator(".badge")).toHaveCSS("color", "rgb(0, 90, 200)");
      await expect(island(page, "Vue").locator("button")).toHaveCSS("color", "rgb(0, 128, 64)");
      await expect(island(page, "Solid").locator("button")).toHaveCSS("color", "rgb(120, 0, 160)");
      expect(errors).toEqual([]);
    });

    test("a client navigation mounts them, and takes them away", async ({ page }) => {
      const errors = watchErrors(page);
      await page.goto(`${served().base}/`);
      await hydrated(page);
      await page.evaluate(() => ((window as { same?: boolean }).same = true));
      await page.getByRole("link", { name: "hydrated" }).click();
      await clicks(page, "Svelte", 1);
      await clicks(page, "Vue", 2);
      await clicks(page, "Solid", 3);
      await expect(island(page, "Vue").locator("button")).toHaveCSS("color", "rgb(0, 128, 64)");
      await expect(island(page, "Away").locator(".away")).toBeVisible();
      await page.getByRole("link", { name: "home" }).click();
      await expect(page.getByRole("heading", { name: "home" })).toBeVisible();
      // solid's own cleanup ran, and svelte's tag left <head>
      await expect(page.locator("body")).toHaveAttribute("data-cleaned", "solid");
      await expect(page.locator('meta[name="from-svelte"]')).toHaveCount(0);
      expect(await page.evaluate(() => (window as { same?: boolean }).same)).toBe(true);
      expect(errors).toEqual([]);
    });

    test("a part that comes later brings its stylesheet, and is never shown without", async ({ page }) => {
      const errors = watchErrors(page);
      // the sheet takes its time: the button may not be seen before it
      const near = await slowly(served().base, /\/assets\/island-Late-[^/]*\.css$/, 700);
      await page.addInitScript(() => {
        const colors: string[] = ((window as { seen?: string[] }).seen = []);
        const look = () => {
          const el = document.querySelector<HTMLElement>("main .late");
          if (el?.offsetParent) colors.push(getComputedStyle(el).color);
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await page.goto(`${near}/stream`);
      const button = page.locator("main .late");
      await expect(async () => {
        await button.click();
        await expect(button).toHaveText(/^late [1-9]/, { timeout: 200 });
      }).toPass();
      const seen = await page.evaluate(() => (window as { seen?: string[] }).seen!);
      expect([...new Set(seen)]).toEqual(["rgb(10, 20, 30)"]);
      expect(errors).toEqual([]);
    });

    test("one inside a react island is that island's, and moves with it", async ({ page }) => {
      const errors = watchErrors(page);
      await markServerButtons(page);
      await page.goto(`${served().base}/mixed`);
      const own = page.locator(".react > button");
      await expect(async () => {
        await own.click();
        await expect(own).toHaveText(/^react [1-9]/, { timeout: 200 });
      }).toPass();
      const n = /\d+/.exec(await own.innerText())![0];
      await expect(island(page, "Vue").locator("h2")).toHaveText(`inside ${n} ()`);
      await clicks(page, "Vue", 0);
      // mounted by it alone: the loader left it, and the server's element is still there
      expect(await fromServer(page, "Vue")).toBe(true);
      expect(errors).toEqual([]);
    });

    test("one that fails costs itself: on the server the browser draws it, in the browser the server's stays", async ({ page }) => {
      const res = await page.goto(`${served().base}/broken`);
      expect(res!.status()).toBe(200);
      await expect(page.locator(".mended")).toHaveText("drawn by the browser");
      await expect(page.locator(".kept")).toHaveText("drawn by the server");
      const fine = page.locator(".late");
      await expect(async () => {
        await fine.click();
        await expect(fine).toHaveText(/^fine [1-9]/, { timeout: 200 });
      }).toPass();
      await expect.poll(() => served().log()).toContain("the island Broken failed on the server, and is left to the browser [BORGO_E4162]");
    });

    test("props a stranger shaped are data: no script, no markup, no attribute of theirs", async ({ page }) => {
      test.setTimeout(300_000);
      await shaped(page, served().base);
    });

    test("a marker the app's own html holds is not one", async ({ page }) => {
      await page.goto(`${served().base}/posed`);
      const real = page.locator(".late");
      await expect(async () => {
        await real.click();
        await expect(real).toHaveText(/^real [1-9]/, { timeout: 200 });
      }).toPass();
      await expect(page.locator("#posed")).toHaveText("");
    });

    test("html of the app's that hides the page's table behind an open script has its own read by nobody", async ({ page }) => {
      const errors = watchErrors(page);
      const html = `<div data-borgo-island="Late" data-borgo-iid="a" data-borgo-key="k"></div><script type="application/json" data-borgo-islands="k">{"a":["Late","only",{"text":"forged"}]}</script><script type="text/plain">`;
      await page.goto(`${served().base}/posed?h=${encodeURIComponent(html)}`);
      await expect.poll(() => errors.join()).toContain("0 tables of them");
      await expect(page.locator("#posed .late")).toHaveCount(0);
    });

    // (of those borgo reads: the frameworks and the bundler's import() ask the document for createElement by its name)
    test("an element named after a method of the document stops no island", async ({ page }) => {
      const errors = watchErrors(page);
      const html = ["querySelectorAll", "getElementById", "currentScript", "contains"].map((name) => `<img name="${name}" alt="">`).join("") + '<form name="styleSheets"></form>';
      await page.goto(`${served().base}/posed?h=${encodeURIComponent(html)}`);
      expect(await page.evaluate(() => (document.querySelectorAll as unknown) instanceof Element && (document.styleSheets as unknown) instanceof HTMLFormElement)).toBe(true);
      const real = page.locator(".late");
      await expect(async () => {
        await real.click();
        await expect(real, errors.join()).toHaveText(/^real [1-9]/, { timeout: 200 });
      }).toPass({ timeout: 10_000 });
      expect(errors).toEqual([]);
    });

    test("a prop that is not data stops the page, and says which", async ({ request }) => {
      expect((await request.get(`${served().base}/function`)).status()).toBe(500);
      await expect.poll(() => served().log()).toContain("props.text is a function");
    });
  });
}

for (const [name, served, launch] of [["chromium", () => react, null], ["chromium, borgo's renderer", () => engine, null], ["firefox", () => react, firefox], ["webkit", () => react, webkit]] as const) {
  test(`${name}: markup put in the page mounts no island, though the key of the page is known`, async ({ page: given }) => {
    test.setTimeout(240_000);
    let browser: Browser | null = null;
    try {
      browser = launch ? await launch.launch() : null;
    } catch (error) {
      test.skip(true, `${name} is not installed here: ${String(error).split("\n")[0]}`);
    }
    const fresh = async () => (browser ? browser.newPage() : given.context().newPage());
    const { base } = served();
    try {
      // the page is kept and shared: its key is the same for all
      const forged = await fresh();
      await putIn(forged, ['data-borgo-iid="zz"', "", 'data-borgo-iid="constructor"'].map((id) => `<div data-borgo-island="Late" ${id} data-borgo-key="KEY" data-borgo-props='{"text":"forged"}' data-borgo-client="only"></div>`).join(""));
      await forged.goto(`${base}/mixed`);
      await expect(async () => {
        await forged.locator("main > [data-borgo-island] > .late").click();
        await expect(forged.locator("main > [data-borgo-island] > .late")).toHaveText(/^beside [1-9]/, { timeout: 200 });
      }).toPass();
      expect(await forged.locator("#put").innerText()).toBe("");

      // the id of a real one, twice in the page: neither is taken
      const twice = await fresh();
      await putIn(twice, '<div data-borgo-island="Late" data-borgo-iid="ID" data-borgo-key="KEY"></div>');
      await twice.goto(`${base}/mixed`);
      await twice.locator(".react > button").waitFor();
      await expect(async () => {
        await twice.locator(".react > button").click();
        await expect(twice.locator(".react > button")).toHaveText(/^react [1-9]/, { timeout: 200 });
      }).toPass();
      await clicks(twice, "Vue", 0);
      expect(await twice.locator("#put").innerText()).toBe("");
      await twice.locator("main > [data-borgo-island] > .late").click();
      await expect(twice.locator("main > [data-borgo-island] > .late")).toHaveText("beside 0");

      // a table with a key of its own is not the page's, whose islands go on
      const other = await fresh();
      await putIn(other, `<div data-borgo-island="Late" data-borgo-iid="a" data-borgo-key="k"></div><script type="application/json" data-borgo-islands="k">{"a":["Late","only",{"text":"forged"}]}</script>`);
      await other.goto(`${base}/mixed`);
      await expect(async () => {
        await other.locator("main > [data-borgo-island] > .late").click();
        await expect(other.locator("main > [data-borgo-island] > .late")).toHaveText(/^beside [1-9]/, { timeout: 200 });
      }).toPass();
      expect(await other.locator("#put").innerText()).toBe("");

      // one with the page's key: borgo writes one, so none of two is read, and it is said
      const table = await fresh();
      const errors = watchErrors(table);
      await putIn(table, `<div data-borgo-island="Late" data-borgo-iid="a" data-borgo-key="KEY"></div><script type="application/json" data-borgo-islands="KEY">{"a":["Late","only",{"text":"forged"}]}</script>`);
      await table.goto(`${base}/static`);
      await expect.poll(() => errors.join()).toContain("the page holds 2 tables of them");
      expect(await table.locator("#put").innerText()).toBe("");

      // on a page react hydrates borgo writes none, and none is read
      const whole = await fresh();
      await putIn(whole, `<div data-borgo-island="Late" data-borgo-iid="a" data-borgo-key="k"></div><script type="application/json" data-borgo-islands="k">{"a":["Late","only",{"text":"forged"}]}</script><a id="__BORGO_ROUTE__"></a><a id="__borgoIslands"></a>`);
      await whole.goto(`${base}/hydrated`);
      await clicks(whole, "Vue", 2);
      expect(await whole.locator("#put").innerText()).toBe("");
    } finally {
      await browser?.close();
    }
  });
}

test("what a navigation will call: another document's islands, from its table, and all of them taken away", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${react.base}/static`);
  await clicks(page, "Svelte", 1);
  const go = (path: string) =>
    page.evaluate(async (to) => {
      const loader = (self as unknown as { __borgoIslands: import("../packages/borgo/src/adapter-islands").AdapterLoader & { read: (from: ParentNode) => any } }).__borgoIslands;
      const next = new DOMParser().parseFromString(await (await fetch(to)).text(), "text/html");
      const table = loader.read(next);
      loader.unmountAll(document.body);
      const root = document.getElementById("root")!;
      const left = root.querySelector('[data-borgo-island="Svelte"]');
      root.replaceWith(document.importNode(next.getElementById("root")!, true));
      loader.mountAll(document.body, table);
      // what was taken away is let go: put back, it could be mounted again
      return !!left;
    }, path);
  await go("/static");
  await expect(island(page, "Svelte").locator("button")).toHaveText("svelte 1");
  await clicks(page, "Svelte", 1);
  await clicks(page, "Vue", 2);
  // the same markers, unmounted and mounted again in place
  await page.evaluate(async () => {
    const loader = (self as any).__borgoIslands;
    const table = loader.read(new DOMParser().parseFromString(await (await fetch("/static")).text(), "text/html"));
    const key = document.querySelector("[data-borgo-key]")!.getAttribute("data-borgo-key")!;
    loader.unmountAll(document.body);
    loader.mountAll(document.body, { ...table, key });
  });
  await clicks(page, "Vue", 2);
  await clicks(page, "Solid", 3);
  expect(errors).toEqual([]);
});

test("files served from an origin that redirects", async ({ page }) => {
  test.setTimeout(240_000);
  let dir = "";
  const files = createHttpServer((req, res) => {
    const name = /^\/moved\/assets\/([\w.-]+)$/.exec(req.url!)?.[1];
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (!name) return void res.writeHead(302, { Location: `/moved${req.url}` }).end();
    try {
      const body = readFileSync(join(dir, "public", "assets", name));
      res.writeHead(200, { "Content-Type": name.endsWith(".css") ? "text/css" : "text/javascript" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => files.listen(0, "127.0.0.1", done));
  try {
    const moved = await serve("moved", { BORGO_ASSET_ORIGIN: `http://127.0.0.1:${(files.address() as AddressInfo).port}` });
    dir = moved.dir;
    const errors = watchErrors(page);
    await page.goto(`${moved.base}/static`);
    await clicks(page, "Svelte", 1);
    await clicks(page, "Vue", 2);
    // two addresses lead to the loader on this page: the first copy reads the table, the second leaves it
    await page.addInitScript(() => {
      const parse = JSON.parse;
      const counted = self as unknown as { read: number };
      counted.read = 0;
      JSON.parse = (text, ...more) => (text === document.querySelector("script[data-borgo-islands]")?.textContent && counted.read++, parse(text, ...more));
    });
    await page.goto(`${moved.base}/mixed`);
    await clicks(page, "Vue", 0);
    // (once by the loader, and once by the entry of React's island beside it)
    expect(await page.evaluate(() => (self as unknown as { read: number }).read)).toBe(2);
    const beside = page.locator("main > [data-borgo-island] > .late");
    await expect(async () => {
      await beside.click();
      await expect(beside).toHaveText(/^beside [1-9]/, { timeout: 200 });
    }).toPass();
    const n = Number(/\d+/.exec(await beside.innerText())![0]);
    await beside.click();
    await expect(beside).toHaveText(`beside ${n + 1}`);
    expect(errors).toEqual([]);
  } finally {
    files.closeAllConnections();
    files.close();
  }
});

test("among the server children of a client component, shown at once or later", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${engine.base}/toggle`);
  const first = page.locator(".late");
  await expect(async () => {
    await first.click();
    await expect(first).toHaveText(/^first [1-9]/, { timeout: 200 });
  }).toPass();
  await expect(page.locator("#second")).toHaveCount(0);
  await page.locator("#toggle").click();
  await clicks(page, "Solid", 4);
  await expect(page.locator("#second button")).toHaveCSS("color", "rgb(120, 0, 160)");
  // react's render of the component around it left the first where it was
  await expect(first).toHaveText(/^first [1-9]/);
  expect(errors).toEqual([]);
});

for (const [renderer, served] of [["react-dom/server", () => react], ["borgo's renderer", () => engine]] as const) {
  test(`${renderer} › an island has the props it was drawn with, and one that was thrown away is not told: a skeleton and its content in one place`, async ({ page }) => {
    for (const name of ["Word", "Late"]) {
      for (const when of ["denied", "late", "first"]) {
        const url = `${served().base}/same/${name}-${when}`;
        const html = await (await fetch(url)).text();
        const rows = Object.values(JSON.parse(/data-borgo-islands="\w+">([^<]*)/.exec(html)![1]!) as Record<string, [string, string, { text: string }]>).map(([, , props]) => props.text);
        expect([name, when, rows.sort()]).toEqual([name, when, when === "denied" ? ["skeleton"] : ["part", "skeleton"]]);
        await page.goto(url);
        const button = page.locator("main > [data-borgo-island] button");
        const word = when === "denied" ? "skeleton" : "part";
        await expect(async () => {
          await button.click();
          await expect(button).toHaveText(new RegExp(`^${word} [1-9]`), { timeout: 200 });
        }).toPass();
      }
    }
  });
}

test("islands among children shown later are each its own", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${engine.base}/later`);
  await expect(async () => {
    await page.locator("#toggle").first().click();
    await expect(page.locator("#second")).toHaveCount(1, { timeout: 200 });
  }).toPass();
  await page.locator("#toggle").nth(1).click();
  for (const [i, text] of ["alpha", "beta", "gamma", "delta"].entries()) {
    const button = page.locator("[data-borgo-island] button").nth(i);
    await expect(async () => {
      await button.click();
      await expect(button).toHaveText(new RegExp(`^${text} [1-9]`), { timeout: 200 });
    }).toPass();
  }
  expect(errors).toEqual([]);
});

test("a module named in shared is one for a react island and one of svelte, and env.ts is its client half on both sides", async ({ page, request }) => {
  const errors = watchErrors(page);
  const html = await (await request.get(`${react.base}/shared`)).text();
  expect(html).toContain('<i id="env">public-name</i>');
  await page.goto(`${react.base}/shared`);
  await expect(async () => {
    await page.locator("#ours").click();
    await expect(page.locator("#theirs")).toHaveText(/^theirs [1-9]/, { timeout: 200 });
  }).toPass();
  await page.locator("#theirs").click();
  const n = /\d+/.exec(await page.locator("#theirs").innerText())![0];
  await expect(page.locator("#ours")).toHaveText(`ours ${n}`);
  await expect(page.locator("#env")).toHaveText("public-name");
  // the server's variables, their names included, are in no file of theirs
  const files = [join(react.dir, ".borgo", "adapter-islands.server.js"), ...readdirSync(join(react.dir, "public", "assets")).filter((name) => name.endsWith(".js")).map((name) => join(react.dir, "public", "assets", name))];
  for (const file of files) expect(readFileSync(file, "utf8"), file).not.toMatch(/VAULT_WORD|vault-default-word/);
  expect(errors).toEqual([]);
});

test("a page with no island of theirs has nothing of them", async ({ request }) => {
  for (const path of ["/", "/plain"]) expect(await (await request.get(react.base + path)).text(), path).not.toMatch(/islands-adapters|island-\w+-[a-z0-9]+\.css|data-borgo-key/);
});

for (const [name, engineOf] of [["firefox", firefox], ["webkit", webkit]] as const) {
  test(`${name} hydrates them`, async () => {
    test.setTimeout(180_000);
    let browser: Browser;
    try {
      browser = await engineOf.launch();
    } catch (error) {
      test.skip(true, `${name} is not installed here: ${String(error).split("\n")[0]}`);
      return;
    }
    try {
      await hydratesAll(await browser.newPage(), react.base);
      const page = await browser.newPage();
      const errors = watchErrors(page);
      await page.goto(`${react.base}/hydrated`);
      for (const [island, from] of [["Svelte", 1], ["Vue", 2], ["Solid", 3]] as const) await clicks(page, island, from);
      await page.goto(`${react.base}/stream`);
      await expect(page.locator("main .late")).toHaveCSS("color", "rgb(10, 20, 30)");
      expect(errors).toEqual([]);
      await shaped(await browser.newPage(), react.base, ["/shaped"]);
    } finally {
      await browser.close();
    }
  });
}

test("exported, on another origin for the files", async ({ page }) => {
  test.setTimeout(200_000);
  const dir = app("export");
  rmSync(join(dir, "pages", "function.tsx"));
  // two exports of one site are the same files, the keys of the islands and the tokens of the boundaries' comments too
  const files = () => {
    const site = join(dir, "dist", "site");
    return Object.fromEntries((readdirSync(site, { recursive: true, withFileTypes: true })).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name)).sort().map((file) => [file.slice(site.length), readFileSync(file).toString("latin1")]));
  };
  for (const env of [{ BORGO_ENGINE: "2" }, {}] as Record<string, string>[]) {
    const twice = [0, 1].map(() => (run(["bun", cli, "export"], dir, { BORGO_ASSET_ORIGIN: "https://cdn.example.test", ...env }), files()));
    expect(Object.keys(twice[1]!)).toEqual(Object.keys(twice[0]!));
    expect(Object.keys(twice[0]!).filter((file) => twice[0]![file] !== twice[1]![file])).toEqual([]);
    if (env.BORGO_ENGINE) {
      const tokens = Object.values(twice[0]!).flatMap((text) => /<script>self\.__b=\["([^"]+)"/.exec(text)?.[1] ?? []);
      expect(tokens.length).toBeGreaterThan(1);
      expect([new Set(tokens).size, tokens.filter((one) => !/^[0-9a-f]{32}$/.test(one))]).toEqual([tokens.length, []]);
      // the browser's half takes them as they are: a client component, and the islands it shows later
      const errors = watchErrors(page);
      await page.route(/^https:\/\/(?:site|cdn)\.example\.test\//, (route) => {
        const { host, pathname } = new URL(route.request().url());
        const file = join(dir, "dist", "site", host.startsWith("site") && !/\.\w+$/.test(pathname) ? `${pathname}/index.html` : pathname);
        return existsSync(file) ? route.fulfill({ path: file, headers: { "Access-Control-Allow-Origin": "*" } }) : route.fulfill({ status: 404 });
      });
      await page.goto("https://site.example.test/toggle");
      await expect(async () => {
        await page.locator("#toggle").click({ timeout: 1000 });
        await expect(page.locator("#toggle")).toHaveText("close", { timeout: 200 });
      }).toPass({ timeout: 15_000 });
      await clicks(page, "Solid", 4);
      expect(errors).toEqual([]);
    }
    // React's islands and the others', some of them late, and no two pages with one key
    const keys = Object.values(twice[0]!).flatMap((text) => /data-borgo-islands="(\w+)"/.exec(text)?.[1] ?? []);
    expect(keys.length).toBeGreaterThan(4);
    expect(new Set(keys).size).toBe(keys.length);
  }
  const html = readFileSync(join(dir, "dist", "site", "static", "index.html"), "utf8");
  expect(html).toMatch(/<script type="application\/json" data-borgo-islands="[0-9a-f]{32}">\{"\w+":\["Svelte","load",\{[^<]*<\/script><script type="module" src="https:\/\/cdn\.example\.test\/assets\/islands-adapters-[a-z0-9]+\.js" data-borgo-loader="[0-9a-f]{32}"/);
  expect(html).toMatch(/<link rel="stylesheet" href="https:\/\/cdn\.example\.test\/assets\/island-Svelte-/);
  const assets = readdirSync(join(dir, "dist", "site", "assets"));
  for (const m of html.matchAll(/\/assets\/([\w.-]+)/g)) expect(assets, m[1]).toContain(m[1]);
});

for (const flags of [[], ["--intarsio"]]) test.describe(["borgo dev", ...flags].join(" "), () => {
  let dev: DevSession;
  test.beforeAll(async () => {
    test.setTimeout(200_000);
    dev = await startDev("adapter-islands", {}, frameworks, flags);
  });
  test.afterAll(() => dev?.stop());

  test("they hydrate, and a save of one is on the screen", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    await markServerButtons(page);
    await page.goto(`${dev.base}/static`);
    await clicks(page, "Svelte", 1);
    await clicks(page, "Vue", 2);
    await clicks(page, "Solid", 3);
    expect(errors).toEqual([]);
    dev.edit("islands/Svelte.svelte", "svelte {count}", "edited {count}");
    await expect(island(page, "Svelte").locator("button")).toHaveText("edited 1", { timeout: 30_000 });
    dev.edit("islands/Solid.solid.tsx", "solid {count()}", "again {count()}");
    await expect(island(page, "Solid").locator("button")).toHaveText("again 3", { timeout: 30_000 });
    dev.edit("islands/solid.css", "rgb(120, 0, 160)", "rgb(1, 2, 3)");
    await expect(island(page, "Solid").locator("button")).toHaveCSS("color", "rgb(1, 2, 3)", { timeout: 30_000 });
  });

  test("props a stranger shaped are data here too, and what is not given is said", async ({ page }) => {
    test.setTimeout(300_000);
    await shaped(page, dev.base);
    const said: string[] = [];
    page.on("console", (m) => m.type() === "warning" && said.push(m.text()));
    await page.goto(`${dev.base}/shaped?i=SayVue&p=${encodeURIComponent('{"text":"a","class":"wide"}')}`);
    await clicks(page, "SayVue", 0);
    expect(said.join()).toContain('borgo: <Island name="SayVue">: class is not a prop the component declares');
  });

  test("on a page react hydrates too", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${dev.base}/hydrated`);
    await clicks(page, "Vue", 2);
    await page.locator("#more").click();
    await expect(island(page, "Vue").locator("h2")).toHaveText(`n1 (<b>&"', é)`);
    expect(errors).toEqual([]);
  });

  // (with --intarsio react-dom draws each page once more, and the two are compared)
  test("no page is drawn otherwise by react-dom", async ({ request }) => {
    for (const path of ["/static", "/hydrated", "/mixed", "/stream", "/plain"]) expect([path, (await request.get(dev.base + path)).status()]).toEqual([path, 200]);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(dev.said()).not.toMatch(/BORGO_E4220|BORGO_E4201/);
  });
});

