import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectStayed, openMarked, startDev, type DevSession } from "./dev-session";

// an app in a monorepo: a save in a package of the workspace, a folder beside
// the app linked into its node_modules, is on the page that is open
let dev: DevSession;
let shared = "";
test.setTimeout(90_000);
test.beforeAll(async () => {
  test.setTimeout(200_000);
  dev = await startDev("dev-frames", {}, (dir) => {
    shared = `${dir}-words`;
    mkdirSync(join(shared, "src"), { recursive: true });
    writeFileSync(join(shared, "package.json"), JSON.stringify({ name: "@acme/words", private: true, type: "module", exports: "./src/index.ts" }));
    writeFileSync(join(shared, "src/index.ts"), 'export const word = "WORD-0";\n');
    mkdirSync(join(dir, "node_modules/@acme"), { recursive: true });
    symlinkSync(shared, join(dir, "node_modules/@acme/words"), "junction");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "web", private: true, type: "module", dependencies: { "@acme/words": "workspace:*" } }));
    writeFileSync(
      join(dir, "components/Badge.tsx"),
      'import { word } from "@acme/words";\nexport default function Badge({ where }: { where: string }) {\n  return <p className={`word-${where}`}>{word}</p>;\n}\n',
    );
  });
});
test.afterAll(() => {
  dev?.stop();
  if (shared) rmSync(shared, { recursive: true, force: true });
});

test("a save in a workspace package is on screen, from the browser and from the server", async ({ page }) => {
  await openMarked(page, dev.base + "/");
  await expect(page.locator(".word-page")).toHaveText("WORD-0");
  await page.locator("input").fill("typed");
  writeFileSync(join(shared, "src/index.ts"), 'export const word = "WORD-1";\n');
  await expect(page.locator(".word-page")).toHaveText("WORD-1", { timeout: 30_000 });
  await expect.poll(async () => (await fetch(dev.base + "/")).text(), { timeout: 30_000 }).toContain("WORD-1");
  await expect(page.locator("input")).toHaveValue("typed");
  await expectStayed(page);
});
