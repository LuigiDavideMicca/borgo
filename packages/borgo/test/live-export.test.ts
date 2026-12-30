// `borgo export` and what is kept or live: a `keep` is drawn in its place, and a page with a `live` part is no file. A
// file has nobody to ask, and one with the fallback in it would be wrong for whoever is signed in, without a word.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canServe, removeApp, writeApp } from "./served-app";

setDefaultTimeout(300_000);
const CLI = join(import.meta.dir, "../src/cli.ts");
const server = "export const hydrate = false;\n";
const parts = 'import { Menu, Top } from "../components/parts";\n';
const files = {
  "api/api.go": "package api\n",
  "components/parts.tsx": `import { keep, live } from "borgo-framework/keep";
export const Top = keep("top", { revalidate: 60 }, async ({ n }: { n: number }) => <b>top {n}</b>);
export const Menu = live("menu", { fallback: <a>Sign in</a> }, async (_: object, { session }) => <i>menu {session ? "in" : "out"}</i>);
`,
  "pages/index.tsx": `${server}${parts}export default () => <main><Top n={3} /></main>;\n`,
  // served by borgo start, and left out as any page with revalidate is
  "pages/kept.tsx": `${server}${parts}export const revalidate = 60;\nexport default () => <main><Menu /></main>;\n`,
};
const plain = `${server}${parts}export default () => <main><p>of the page</p><Menu /></main>;\n`;
const waits = `import { Suspense } from "react";\n${server}${parts}export default () => <main><p>of the page</p><Suspense fallback={<u>wait</u>}><Menu /></Suspense></main>;\n`;

describe.skipIf(!canServe)("borgo export", () => {
  const dirs: string[] = [];
  afterAll(async () => { for (const dir of dirs) await removeApp(dir); }, 60_000);

  test("writes no page with a live part, and says which and why", async () => {
    const app = await writeApp(files, { BORGO_ENGINE: "2" });
    dirs.push(app.dir);
    const site = join(app.dir, "dist/site");
    const run = () => app.run([process.execPath, CLI, "export"], 200_000).then((said) => ({ ok: true, said }), (error: Error) => ({ ok: false, said: error.message }));
    const written = () => (existsSync(site) ? (readdirSync(site, { recursive: true }) as string[]).filter((file) => file.endsWith(".html")).map((file) => file.replaceAll("\\", "/")).sort() : []);
    await app.run(["go", "mod", "tidy"], 120_000);
    const good = await run();
    expect([good.ok, written(), readFileSync(join(site, "index.html"), "utf8").includes("<b>top "), /\/kept\s+skipped . exports `revalidate`/.test(good.said)]).toEqual([true, ["index.html"], true, true]);
    for (const page of [plain, waits]) {
      rmSync(site, { recursive: true, force: true });
      writeFileSync(join(app.dir, "pages/account.tsx"), page);
      const { ok, said } = await run();
      expect([ok, written(), said.includes("not published")]).toEqual([false, [], true]);
      expect(said).toMatch(/\/account +rendered with a failure \(<menu> \(components\/parts.tsx\) is live, .*nobody to ask/);
    }
  });
});
