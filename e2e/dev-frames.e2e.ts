import { expect, test, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectStayed, openMarked, startDev, stayed, type DevSession } from "./dev-session";

// what a save does to a page that is open, on e2e/fixtures/dev-frames: a
// layout, an island and what only they use are replaced in place, with the
// state of the page kept - and what is on screen afterwards is the code that
// was saved, never a module the browser ran before
// (each begins with the files as the one before left them)
test.describe.configure({ mode: "serial" });
let dev: DevSession;
test.beforeAll(async () => {
  test.setTimeout(240_000);
  dev = await startDev("dev-frames");
});
test.afterAll(() => dev?.stop());

test.setTimeout(240_000);
const within = { timeout: 30_000 };

async function typed(page: Page) {
  await openMarked(page, dev.base + "/");
  await page.fill("input", "kept");
  for (let i = 0; i < 2; i++) await page.getByTestId("open").click();
  for (let i = 0; i < 3; i++) await page.getByTestId("tick").click();
}
async function kept(page: Page) {
  await expectStayed(page);
  await expect(page.locator("input")).toHaveValue("kept");
  await expect(page.getByTestId("open")).toHaveText("opened 2");
  await expect(page.getByTestId("tick")).toContainText("3");
}

test("an edit of a layout is on screen, and the page's state, the layout's and the island's are kept", async ({ page }) => {
  await typed(page);
  dev.edit("pages/_layout.tsx", "FOOTER-0", "FOOTER-1");
  await expect(page.locator("footer")).toHaveText("FOOTER-1", within);
  await kept(page);
  // and it is the layout of the next page too
  await page.click("nav a[href='/other']");
  await expect(page.locator("h1")).toHaveText("OTHER-0");
  await expect(page.locator("footer")).toHaveText("FOOTER-1");
  await expectStayed(page);
});

test("an edit taken back is on screen too: the browser is not handed the module it ran before", async ({ page }) => {
  await typed(page);
  for (const [from, to] of [["FOOTER-1", "FOOTER-2"], ["FOOTER-2", "FOOTER-1"], ["FOOTER-1", "FOOTER-2"], ["FOOTER-2", "FOOTER-0"]] as const) {
    dev.edit("pages/_layout.tsx", from, to);
    await expect(page.locator("footer")).toHaveText(to, within);
  }
  await kept(page);
});

test("a component only the layout uses", async ({ page }) => {
  await typed(page);
  dev.edit("components/Nav.tsx", "NAV-0", "NAV-1");
  await expect(page.locator("nav")).toContainText("NAV-1", within);
  await expect(page.locator("nav")).toHaveAttribute("data-seen", "NAV-STATE");
  await kept(page);
});

test("a component the layout and the page share moves in both, there and back", async ({ page }) => {
  await typed(page);
  for (const [from, to] of [["BADGE-0", "BADGE-1"], ["BADGE-1", "BADGE-0"], ["BADGE-0", "BADGE-1"]] as const) {
    dev.edit("components/Badge.tsx", from, to);
    await expect(page.locator("[data-badge=layout]")).toHaveText(to, within);
    await expect(page.locator("[data-badge=page]")).toHaveText(to, within);
  }
  await kept(page);
});

test("an island of a hydrated page", async ({ page }) => {
  await typed(page);
  dev.edit("islands/Tick.tsx", "TICK-0", "TICK-1");
  await expect(page.getByTestId("tick")).toHaveText("TICK-1 3", within);
  await kept(page);
});

test("a hook added to the layout starts the layout again, and loads nothing", async ({ page }) => {
  await typed(page);
  dev.edit("pages/_layout.tsx", "const [open, setOpen] = useState(0);", 'const [open, setOpen] = useState(0);\n  const [more] = useState("MORE");');
  dev.edit("pages/_layout.tsx", "<footer>FOOTER-0", "<footer>{more} FOOTER-0");
  await expect(page.locator("footer")).toHaveText("MORE FOOTER-0", within);
  await expectStayed(page);
  await expect(page.getByTestId("open")).toHaveText("opened 0");
  await page.getByTestId("open").click();
  await expect(page.getByTestId("open")).toHaveText("opened 1");
});

test("the layout's loader: its new data, and none of its modules run again", async ({ page }) => {
  await typed(page);
  const before = await page.locator("html").getAttribute("data-module");
  dev.edit("pages/_layout.tsx", "LOADED-0", "LOADED-1");
  await expect(page.getByTestId("served")).toHaveText("LOADED-1", within);
  await expect(page.locator("html")).toHaveAttribute("data-module", before!);
  await kept(page);
});

test("an edit of the page runs no module of the layout again", async ({ page }) => {
  await typed(page);
  const before = await page.locator("html").getAttribute("data-module");
  dev.edit("pages/index.tsx", "HOME-0", "HOME-1");
  await expect(page.locator("h1")).toHaveText("HOME-1", within);
  await expect(page.locator("html")).toHaveAttribute("data-module", before!);
  await kept(page);
});

test("a layout of a folder the page is not in: the page is left alone, and a visit there finds it", async ({ page }) => {
  await typed(page);
  dev.edit("pages/notes/_layout.tsx", "NOTES-0", "NOTES-1");
  await expect.poll(async () => (await fetch(dev.base + "/notes").then((r) => r.text()).catch(() => "")).includes("NOTES-1"), within).toBe(true);
  await page.waitForTimeout(1_000);
  await kept(page);
  await page.click("nav a[href='/notes']");
  await expect(page.locator("section")).toHaveAttribute("data-notes", "NOTES-1");
  await expectStayed(page);
});

test("_404 and _500 are no part of another page; the 404 page is loaded for the data a layout gives it", async ({ page, context }) => {
  await typed(page);
  const missing = await context.newPage();
  await openMarked(missing, dev.base + "/no/such/page");
  dev.edit("pages/_404.tsx", "GONE-0", "GONE-1");
  await expect(missing.locator("h1")).toHaveText("GONE-1", within);
  expect(await stayed(missing)).toBe(false);
  await expect(missing.getByTestId("served")).toHaveText("LOADED-1");
  await kept(page);
  const rebuilds = () => dev.said().split("app rebuilt in").length;
  const before = rebuilds();
  dev.edit("pages/_500.tsx", "BROKEN-0", "BROKEN-1");
  await expect.poll(rebuilds, within).toBeGreaterThan(before);
  await page.waitForTimeout(1_500);
  await kept(page);
});

test("two saves in a row, the second before the first is drawn: both are on screen", async ({ page }) => {
  await typed(page);
  dev.edit("pages/_layout.tsx", "FOOTER-0", "FOOTER-8");
  // the first build is told, and its files are held back until the second is
  let first = true;
  await page.route("**/assets/dev-frames.js*", async (route) => {
    if (first) {
      first = false;
      dev.edit("pages/index.tsx", "HOME-1", "HOME-2");
      await new Promise((r) => setTimeout(r, 4_000));
    }
    await route.continue();
  });
  await expect(page.locator("h1")).toHaveText("HOME-2", within);
  await expect(page.locator("footer")).toContainText("FOOTER-8", within);
  await page.waitForTimeout(3_500);
  await expect(page.locator("footer")).toContainText("FOOTER-8");
  await expect(page.locator("h1")).toHaveText("HOME-2");
  dev.edit("pages/_layout.tsx", "FOOTER-8", "FOOTER-0");
  await expect(page.locator("footer")).toContainText("FOOTER-0", within);
});

test("with no data on it the 404 page keeps its state", async ({ page }) => {
  dev.edit("pages/_layout.tsx", "export const loader", "const loader");
  await expect.poll(async () => (await fetch(dev.base + "/other").then((r) => r.text()).catch(() => "")).replace(/LOADED-\d/, "still").match(/OTHER-0|still/g), within).toEqual(["OTHER-0"]);
  await openMarked(page, dev.base + "/no/such/page");
  await page.getByTestId("miss").click();
  dev.edit("pages/_404.tsx", /GONE-\d/, "GONE-2");
  await expect(page.locator("h1")).toHaveText("GONE-2", within);
  await expect(page.getByTestId("miss")).toHaveText("missed 1");
  await expectStayed(page);
});

test("an edit of a page whose layout is the only other thing on it", async ({ page }) => {
  await openMarked(page, dev.base + "/other", "footer");
  writeFileSync(join(dev.dir, "pages/other.tsx"), `export default function Other() {\n  return <h1>OTHER-1</h1>;\n}\n`);
  await expect(page.locator("h1")).toHaveText("OTHER-1", within);
  await expectStayed(page);
});

test("index.html loads the page: the document is what the browser already read", async ({ page }) => {
  await typed(page);
  dev.edit("index.html", "</head>", '<meta name="shell" content="SHELL-1" /></head>');
  await expect(page.locator("meta[name=shell]")).toHaveAttribute("content", "SHELL-1", within);
  expect(await stayed(page)).toBe(false);
});

test("a build that breaks shows the overlay, and the page is back with the fix", async ({ page }) => {
  await typed(page);
  dev.edit("pages/_layout.tsx", "<footer>", "<footer><");
  await expect(page.locator(".borgo-ov")).toBeVisible(within);
  await expect(page.locator("[data-borgo-copy]")).toBeVisible();
  dev.edit("pages/_layout.tsx", "<footer><", "<footer>");
  await expect(page.locator("footer")).toContainText("FOOTER-0", within);
});
