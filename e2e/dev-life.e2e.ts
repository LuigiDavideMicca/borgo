import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectStayed, openMarked, startDev, type DevSession } from "./dev-session";

// What a session of borgo dev meets in a day beside the save of a file: a
// window open over the page while its layout is edited, a package upgraded, a
// branch switched, a second borgo dev started in the same folder
// (a rebuild is waited for thirty seconds and more, and some of these wait for several)
test.describe.configure({ timeout: 240_000 });
let dev: DevSession;
const put = (dir: string, file: string, text: string) => (mkdirSync(join(dir, file, ".."), { recursive: true }), writeFileSync(join(dir, file), text));
const lib = (dir: string, version: string, body: string) => {
  put(dir, "node_modules/acme-kit/package.json", JSON.stringify({ name: "acme-kit", version, type: "module", exports: "./index.js" }));
  put(dir, "node_modules/acme-kit/index.js", `globalThis.__kits = (globalThis.__kits ?? 0) + 1;\n${body}`);
};
test.beforeAll(async () => {
  test.setTimeout(240_000);
  dev = await startDev("dev-frames", {}, (dir) => {
    lib(dir, "1.0.0", `export const said = "KIT-1";\nexport const old = "OLD";\n`);
    put(dir, "pages/shelf/_layout.tsx", `import type { ReactNode } from "react";
export default function Shelf({ children, modal }: { children: ReactNode; modal?: ReactNode }) {
  return <section><p data-testid="shelf">SHELF-0</p><a id="open" href="/shelf/7">seven</a>{children}<div id="over">{modal}</div></section>;
}
`);
    put(dir, "pages/shelf/index.tsx", `export default function Index() { return <input id="note" />; }\n`);
    put(dir, "pages/shelf/[id].tsx", `export default function Whole() { return <h1>whole page</h1>; }\n`);
    put(dir, "pages/shelf/(@modal)/default.tsx", `export default function None() { return null; }\n`);
    put(dir, "pages/shelf/(@modal)/(.)[id].tsx", `import { useState } from "react";
export default function Peek() { const [n, set] = useState(0); return <button id="peek" onClick={() => set(n + 1)}>PEEK-0 {n}</button>; }
`);
    put(dir, "pages/kit.tsx", `import { said, old } from "acme-kit";\nexport default function Kit() { return <main data-ready="yes"><h1>{said} {old}</h1></main>; }\n`);
    // two pages' component takes it too, so that it shares a file with the app's code but for borgo's list
    put(dir, "components/Kit.tsx", `import { said, old } from "acme-kit";\nexport default function KitName() { return <i>{said}{old}</i>; }\n`);
    for (const name of ["kit-a", "kit-b"]) put(dir, `pages/${name}.tsx`, `import KitName from "../components/Kit";\nexport default function P() { return <main data-ready="yes">${name} <KitName /></main>; }\n`);
  });
});
test.afterAll(() => dev?.stop());

const quiet = (page: Page) => {
  const said: string[] = [];
  page.on("pageerror", (e) => said.push(e.message));
  return said;
};
// a page of now, beside the one that was open
async function asLoaded(page: Page, path: string) {
  const fresh = await page.context().newPage();
  await fresh.goto(dev.base + path);
  const text = (one: Page) => one.locator("#root").innerText().catch(() => "");
  await expect(async () => expect(await text(page)).toBe(await text(fresh))).toPass({ timeout: 30_000 });
  await fresh.close();
}

test("a layout edited with a window open over its page: the page is loaded, for the window is drawn by the layout it was opened from", async ({ page }) => {
  const said = quiet(page);
  await openMarked(page, dev.base + "/shelf", "#note");
  await page.fill("#note", "typed");
  await page.click("#open");
  await page.click("#peek");
  await expect(page.locator("#peek")).toHaveText("PEEK-0 1");
  dev.edit("pages/shelf/_layout.tsx", "SHELF-0", "SHELF-1");
  await expect(page.getByTestId("shelf")).toHaveText("SHELF-1", { timeout: 30_000 });
  await asLoaded(page, "/shelf/7");
  // back, and opened again: the new layout, and the new window
  const rebuilds = () => dev.said().split("app rebuilt").length;
  const now = rebuilds();
  dev.edit("pages/shelf/(@modal)/(.)[id].tsx", "PEEK-0", "PEEK-1");
  // an address asked while the render service starts again is answered 503
  await expect.poll(rebuilds, { timeout: 30_000 }).toBeGreaterThan(now);
  await openMarked(page, dev.base + "/shelf", "#note");
  await page.fill("#note", "typed");
  await page.click("#open");
  await expect(page.locator("#peek")).toHaveText("PEEK-1 0");
  // put away, an edit is in place as ever
  await page.goBack();
  await expect(page.locator("#peek")).toHaveCount(0);
  dev.edit("pages/shelf/_layout.tsx", "SHELF-1", "SHELF-2");
  await expect(page.getByTestId("shelf")).toHaveText("SHELF-2", { timeout: 30_000 });
  await expect(page.locator("#note")).toHaveValue("typed");
  expect(said).toEqual([]);
});

test("a package upgraded under the session: the next save loads the page with the new one, once", async ({ page }) => {
  await openMarked(page, dev.base + "/kit");
  await expect(page.locator("h1")).toHaveText("KIT-1 OLD");
  // the new version has lost a name the build had listed
  expect(readFileSync(join(dev.dir, ".borgo/dev-vendor.json"), "utf8")).toMatch(/acme-kit[^}]*"old"/);
  put(dev.dir, "components/Kit.tsx", `import { said } from "acme-kit";\nexport default function KitName() { return <i>{said}</i>; }\n`);
  lib(dev.dir, "2.0.0", `export const said = "KIT-2";\n`);
  put(dev.dir, "pages/kit.tsx", `import { said } from "acme-kit";\nexport default function Kit() { return <main data-ready="yes"><h1>{said} and no more</h1></main>; }\n`);
  await expect(page.locator("h1")).toHaveText("KIT-2 and no more", { timeout: 40_000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __kits?: number }).__kits).catch(() => 0)).toBe(1);
  // and the next is drawn in place again
  await openMarked(page, dev.base + "/kit");
  dev.edit("pages/kit.tsx", "and no more", "as ever");
  await expect(page.locator("h1")).toHaveText("KIT-2 as ever", { timeout: 30_000 });
  await expectStayed(page);
});

test("a package the app has left, and that no longer bundles, stops no build", async ({ page }) => {
  await openMarked(page, dev.base + "/kit");
  const before = readFileSync(join(dev.dir, "components/Kit.tsx"), "utf8");
  // every use of it goes, and then what it needs
  put(dev.dir, "components/Kit.tsx", `export default function KitName() { return <i>none</i>; }\n`);
  put(dev.dir, "pages/kit.tsx", `export default function Kit() { return <main data-ready="yes"><h1>no kit</h1></main>; }\n`);
  await expect(page.locator("h1")).toHaveText("no kit", { timeout: 30_000 });
  expect(readFileSync(join(dev.dir, ".borgo/dev-vendor.json"), "utf8")).toContain("acme-kit");
  lib(dev.dir, "3.0.0", `import { gone } from "acme-gone";\nexport const said = gone;\n`);
  dev.edit("pages/kit.tsx", "no kit", "no kit at all");
  await expect(page.locator("h1")).toHaveText("no kit at all", { timeout: 30_000 });
  await expect(page.locator("#borgo-overlay")).toHaveCount(0);
  // installed whole, and taken again
  lib(dev.dir, "3.0.1", `export const said = "KIT-3";\n`);
  put(dev.dir, "components/Kit.tsx", before);
  put(dev.dir, "pages/kit.tsx", `import { said } from "acme-kit";\nexport default function Kit() { return <main data-ready="yes"><h1>{said}</h1></main>; }\n`);
  await expect(page.locator("h1")).toHaveText("KIT-3", { timeout: 30_000 });
});

test("a branch switched with a page open, and switched back", async ({ page }) => {
  const git = (...args: string[]) => {
    const ran = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { windowsHide: true, cwd: dev.dir, encoding: "utf8" });
    if (ran.status !== 0) throw new Error(ran.stderr);
  };
  git("init", "-q", "-b", "one");
  git("add", "pages", "components", "lib", "islands");
  git("commit", "-qm", "one");
  git("switch", "-qc", "two");
  dev.edit("pages/_layout.tsx", "FOOTER-0", "FOOTER-TWO");
  dev.edit("pages/index.tsx", /export default function/, 'import { said } from "acme-kit";\nimport Extra from "../components/Extra";\nconst extra = [said, typeof Extra].join();\nif (extra === "") throw new Error(extra);\nexport default function');
  put(dev.dir, "components/Extra.tsx", `import { flushSync } from "react-dom";\nexport default function Extra() { return <b>{typeof flushSync}</b>; }\n`);
  dev.edit("components/Nav.tsx", /NAV-\d/, "NAV-TWO");
  git("rm", "-qr", "--cached", "pages/notes");
  spawnSync(process.execPath, ["-e", "require('fs').rmSync('pages/notes', { recursive: true, force: true })"], { windowsHide: true, cwd: dev.dir });
  git("add", "pages", "components");
  git("commit", "-qm", "two");
  const said = quiet(page);
  await expect.poll(async () => (await fetch(dev.base + "/").then((r) => r.text(), () => "")).includes("FOOTER-TWO"), { timeout: 40_000 }).toBe(true);
  await openMarked(page, dev.base + "/", "footer");
  await expect(page.locator("footer")).toHaveText("FOOTER-TWO", { timeout: 40_000 });
  for (const [branch, footer, nav] of [["one", "FOOTER-0", /NAV-\d/], ["two", "FOOTER-TWO", /NAV-TWO/], ["one", "FOOTER-0", /NAV-\d/]] as const) {
    git("switch", "-q", branch);
    await expect(page.locator("footer")).toHaveText(footer, { timeout: 40_000 });
    await expect(page.locator("nav").first()).toHaveText(nav, { timeout: 40_000 });
    await asLoaded(page, "/");
  }
  expect(said).toEqual([]);
  await page.goto(dev.base + "/notes");
  expect(await page.locator("#root").innerText()).not.toContain("404");
});

test("a second borgo dev in the folder is refused, and the first goes on as it was", async ({ page }) => {
  await openMarked(page, dev.base + "/kit");
  const kept = [".borgo/dev.json", ".borgo/dev-names.json", ".borgo/dev-homes.json"].map((file) => join(dev.dir, file));
  const before = kept.map((file) => readFileSync(file, "utf8"));
  const second = spawnSync("bun", [join(process.cwd(), "packages", "borgo", "src", "cli.ts"), "dev"], { windowsHide: true, cwd: dev.dir, encoding: "utf8", shell: process.platform === "win32", timeout: 60_000, env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: "0", API_PORT: "0", NO_COLOR: "1" } });
  expect(second.status).toBe(1);
  expect(second.stdout + second.stderr).toContain("already running in this directory");
  expect(kept.map((file) => existsSync(file) && readFileSync(file, "utf8"))).toEqual(before);
  dev.edit("pages/kit.tsx", "<main", '<main title="still"');
  await expect(page.locator("main[title=still]")).toHaveCount(1, { timeout: 30_000 });
  await expectStayed(page);
});
