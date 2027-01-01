import { expect, test } from "@playwright/test";
import { hold, hydrated } from "./page";

// pages/notes.tsx: two named actions, a typed form whose errors come back per
// field, and useActionPending - enhanced, and the same without JavaScript

test("a named action runs, its errors come back per field, and the address stays the page's", async ({ page }) => {
  await page.goto("/notes");
  await hydrated(page);
  await page.evaluate(() => {
    (window as unknown as { __stayed?: boolean }).__stayed = true;
  });
  await page.fill('input[name="title"]', "ab");
  await page.getByTestId("add").click();
  await expect(page.getByTestId("title-error")).toHaveText("Use at least 3 characters.");
  await expect(page.getByTestId("priority-error")).toHaveText("This field is required.");
  await expect(page.getByTestId("due-error")).toHaveCount(0);
  // re-rendered in place: the address is the page's, not "?/add"
  expect(new URL(page.url()).search).toBe("");

  const title = `note ${Date.now()}`;
  await page.fill('input[name="title"]', title);
  await page.selectOption('select[name="priority"]', "high");
  await page.fill('input[name="due"]', "2026-12-24");
  await page.getByTestId("add").click();
  await expect(page.getByTestId("added")).toHaveText(`Added ${title}`);
  await expect(page.getByTestId("notes")).toContainText(`${title} · high · 2026-12-24`);
  await expect(page.getByTestId("title-error")).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");
  // both posts ran over fetch: the page was never torn down
  expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)).toBe(true);
});

test("useActionPending is true while the action runs, and the form says it is busy", async ({ page }) => {
  await page.goto("/notes");
  await hydrated(page);
  const title = `slow note ${Date.now()}`;
  await page.fill('input[name="title"]', title);
  await page.selectOption('select[name="priority"]', "low");
  const button = page.getByTestId("add");
  const answer = await hold(page, /\/notes\?\/add/);
  await button.click();
  await answer.asked;
  await expect(button).toHaveText("Saving…");
  await expect(button).toBeDisabled();
  await expect(page.locator("#add-note")).toHaveAttribute("aria-busy", "true");
  await answer.go();
  await expect(page.getByTestId("added")).toHaveText(`Added ${title}`);
  await expect(button).toHaveText("Add");
  await expect(button).toBeEnabled();
  await expect(page.locator("#add-note")).not.toHaveAttribute("aria-busy", "true");
});

test("without javascript the same form posts to ?/add, and its errors and values come back", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/notes");
  await page.fill('input[name="title"]', "no");
  await page.selectOption('select[name="priority"]', "low");
  await page.click('[data-testid="add"]');
  // a document of its own: no script ran, the browser posted to the action's address
  expect(new URL(page.url()).search).toBe("?/add");
  await expect(page.getByTestId("title-error")).toHaveText("Use at least 3 characters.");
  await expect(page.getByTestId("priority-error")).toHaveCount(0);
  // what was sent is in the form again
  await expect(page.locator('input[name="title"]')).toHaveValue("no");
  await expect(page.locator('select[name="priority"]')).toHaveValue("low");

  const title = `plain ${Date.now()}`;
  await page.fill('input[name="title"]', title);
  await page.click('[data-testid="add"]');
  await expect(page.getByTestId("added")).toHaveText(`Added ${title}`);
  await context.close();
});

test("a name the page has no action for is refused, and an action needs the csrf field as before", async ({ page, request }) => {
  await page.goto("/notes");
  const token = (await page.context().cookies()).find((c) => c.name === "borgo_csrf")?.value ?? "";
  const unknown = await page.request.post("/notes?/publish", { form: { __borgo_csrf: token, title: "abc" }, maxRedirects: 0 });
  expect(unknown.status()).toBe(404);
  expect(await unknown.text()).toContain('no action named "publish"');
  const odd = await page.request.post("/notes?/%3Cscript%3E", { form: { __borgo_csrf: token }, maxRedirects: 0 });
  expect(odd.status()).toBe(404);
  // the enhanced post of an unknown name is told to go native
  const enhanced = await page.request.post("/notes?/publish", { form: { __borgo_csrf: token }, headers: { "X-Borgo-Action": "1" } });
  expect(enhanced.status()).toBe(405);
  // no token: refused before the named action runs, as any action is
  const page2 = await (await page.context().browser()!.newContext()).newPage();
  await page2.goto("/notes");
  const forged = await page2.request.post("/notes?/clear", { form: { __borgo_csrf: "wrong" }, maxRedirects: 0 });
  expect(forged.status()).toBe(403);
  void request;
});
