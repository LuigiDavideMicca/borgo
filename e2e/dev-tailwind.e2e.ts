import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectStayed, openMarked, startDev, type DevSession } from "./dev-session";

// Tailwind under borgo dev: a class the last file stopped using leaves the
// stylesheet, one a file starts using enters it, and the page that is open
// has both without being loaded. With the real Tailwind, installed in the copy
let dev: DevSession;
test.setTimeout(240_000);
test.beforeAll(async () => {
  test.setTimeout(300_000);
  dev = await startDev("dev-frames", {}, (dir) => {
    rmSync(join(dir, "style.scss"));
    writeFileSync(join(dir, "style.css"), '@import "tailwindcss" source(none);\n@source "./pages";\n@source "./notes.txt";\n.own { color: red; }\n');
    writeFileSync(join(dir, "notes.txt"), '<p class="pt-[31px]"></p>\n');
    writeFileSync(join(dir, "packages.ts"), 'import { definePackages } from "borgo-framework";\nimport tailwind from "borgo-framework/tailwind";\nexport default definePackages([tailwind()]);\n');
    writeFileSync(join(dir, "pages/index.tsx"), PAGE("mt-[11px]"));
    const run = (argv: string[]) => {
      const done = spawnSync("bun", argv, { windowsHide: true, cwd: dir, encoding: "utf8", shell: process.platform === "win32", timeout: 120_000 });
      if (done.status !== 0) throw new Error(`bun ${argv.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
    };
    run(["add", "-d", "tailwindcss@4", "@tailwindcss/postcss@4", "postcss@8"]);
    run([join(process.cwd(), "packages", "borgo", "src", "cli.ts"), "packages", "accept", "--yes"]);
  });
});
test.afterAll(() => dev?.stop());

const PAGE = (name: string) => `import { useEffect, useState } from "react";
export default function Home() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return <main data-ready={ready ? "yes" : "no"}><h1 className="${name}">Home</h1></main>;
}
`;
// the rules the page is drawn with, and those the server has
const rules = (page: Page) => page.evaluate(() => [...document.styleSheets].map((sheet) => [...sheet.cssRules].map((rule) => rule.cssText).join("\n")).join("\n"));
const served = async (page: Page) => {
  const href = await page.locator('link[rel="stylesheet"]').first().getAttribute("href");
  return (await fetch(new URL(href!, dev.base))).text();
};
const within = { timeout: 30_000 };

test("a class taken out of a page and one put in", async ({ page }) => {
  await openMarked(page, dev.base + "/");
  await expect(page.locator("h1")).toHaveCSS("margin-top", "11px");
  dev.edit("pages/index.tsx", "mt-[11px]", "mt-[22px]");
  await expect(page.locator("h1")).toHaveCSS("margin-top", "22px", within);
  await expect.poll(() => rules(page), within).not.toContain("11px");
  expect(await served(page)).not.toContain("11px");
  await expectStayed(page);
});

test("a class whose last use left with an edit of the stylesheet's own", async ({ page }) => {
  await openMarked(page, dev.base + "/");
  expect(await rules(page)).toContain("31px");
  // not a file of the app that borgo watches as code: the stylesheet is what is saved next
  writeFileSync(join(dev.dir, "notes.txt"), "<p></p>\n");
  dev.edit("style.css", "color: red", "color: blue");
  await expect.poll(() => rules(page), within).toContain("blue");
  expect(await rules(page)).not.toContain("31px");
  await expectStayed(page);
});

test("and one that left while only the stylesheet names it, by @source inline", async ({ page }) => {
  await openMarked(page, dev.base + "/");
  dev.edit("style.css", ".own", '@source inline("pb-[41px]");\n.own');
  await expect.poll(() => rules(page), within).toContain("41px");
  dev.edit("style.css", '@source inline("pb-[41px]");\n', "");
  await expect.poll(() => rules(page), within).not.toContain("41px");
  await expectStayed(page);
});
