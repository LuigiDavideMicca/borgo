import { expect, test } from "@playwright/test";
import { hydrated } from "./page";

test("form action creates a task and post/redirect/gets home", async ({ page, request }) => {
  const title = `action test ${Date.now()}`;
  await page.goto("/");
  await page.fill('input[name="title"]', title);
  await page.click("form button");

  await expect(page.locator("li", { hasText: title })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");

  const { tasks } = await (await request.get("/api/tasks")).json();
  const created = tasks.find((t: { title: string }) => t.title === title);
  expect(created).toBeTruthy();
  await request.delete(`/api/tasks/${created.ID}`);
});

test("action validation errors re-render with actionData", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="title"]', "");
  await page.click("form button");
  await expect(page.locator(".error")).toHaveText("give the task a title");
  expect(new URL(page.url()).pathname).toBe("/");
});

test("enhanced submit re-renders in place, no full page load", async ({ page, request }) => {
  const title = `enhanced ${Date.now()}`;
  await page.goto("/");
  await hydrated(page);
  await page.evaluate(() => {
    (window as unknown as { __stayed?: boolean }).__stayed = true;
  });
  await page.fill('input[name="title"]', title);
  await page.click("form button");

  await expect(page.locator("li", { hasText: title })).toBeVisible();
  // a native submit would have torn the page down and lost the marker
  expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)).toBe(
    true,
  );

  const { tasks } = await (await request.get("/api/tasks")).json();
  const created = tasks.find((t: { title: string }) => t.title === title);
  await request.delete(`/api/tasks/${created.ID}`);
});

test("a crashing action surfaces the error document, not a silent reload", async ({ page }) => {
  await page.goto("/");
  await hydrated(page);
  // a title past the 1MB bind cap makes the go api answer 413, the action
  // throw, and the enhanced submit must swap in the 500 document
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('input[name="title"]');
    if (input) input.value = "x".repeat(1_050_000);
  });
  await page.click("form button");
  await expect(page.locator("body")).toContainText(/something broke|internal server error/i);
});

test("an enhanced post to a page without an action answers a marked 405", async ({ page }) => {
  await page.goto("/about");
  const res = await page.request.post("/about", {
    form: { anything: "1" },
    headers: { "X-Borgo-Action": "1" },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(405);
  expect(res.headers()["x-borgo"]).toBe("action");
});

test("csrf protects anonymous posts once the token cookie exists", async ({ page }) => {
  // no login: just visiting mints the borgo_csrf cookie; a forged post
  // without the field must be rejected even without a session (login csrf)
  await page.goto("/");
  const forged = await page.request.post("/", {
    form: { title: "anon forged" },
    maxRedirects: 0,
  });
  expect(forged.status()).toBe(403);
});

// the cookie is issued to a browser with a use for it: a page with a form
// field sets it, a page nobody posts from sets none
test("a page without a form sets no csrf cookie, and one with a form does", async ({ page }) => {
  await page.goto("/about");
  expect((await page.context().cookies()).map((c) => c.name)).not.toContain("borgo_csrf");
  // the 404 page has no form either
  await page.goto("/definitely/not/here");
  expect((await page.context().cookies()).map((c) => c.name)).not.toContain("borgo_csrf");
  await page.goto("/login");
  expect((await page.context().cookies()).map((c) => c.name)).toContain("borgo_csrf");
});

// under the token: a visitor who was never issued one is still covered,
// because the browser says who made a post and no page can make it lie
test("a form posted from another origin is refused with no cookie at all", async ({ request }) => {
  const pageDoor = await request.post("/", {
    form: { title: "from elsewhere" },
    headers: { "Sec-Fetch-Site": "cross-site" },
    maxRedirects: 0,
  });
  expect(pageDoor.status()).toBe(403);
  const sibling = await request.post("/", {
    form: { title: "from a sibling" },
    headers: { Origin: "http://blog.localhost:3400" },
    maxRedirects: 0,
  });
  expect(sibling.status()).toBe(403);
  const apiDoor = await request.post("/api/tasks", {
    form: { title: "from elsewhere" },
    headers: { "Sec-Fetch-Site": "cross-site" },
    maxRedirects: 0,
  });
  expect(apiDoor.status()).toBe(403);
});

// a form reached by a client navigation from a page that set no cookie:
// the browser issues itself the token, and the post goes through
test("a form reached by client navigation from a page without one still posts", async ({ page, request }) => {
  // the link goes into a <main> react owns: once it has hydrated, or the
  // hydration takes the link out again (as nav.e2e.ts says)
  await page.goto("/steps");
  await hydrated(page);
  expect((await page.context().cookies()).map((c) => c.name)).not.toContain("borgo_csrf");
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/";
    link.id = "home-by-client";
    link.textContent = "home";
    document.querySelector("main")?.append(link);
  });
  await page.click("#home-by-client");
  await expect(page.locator('form input[name="__borgo_csrf"]').first()).toHaveValue(/^[0-9a-f]{32}$/);
  expect((await page.context().cookies()).map((c) => c.name)).toContain("borgo_csrf");
  const title = `issued in the browser ${Date.now()}`;
  await page.fill('input[name="title"]', title);
  await page.click(`form:has(input[name="title"]) button`);
  await expect(page.locator("body")).toContainText(title);
  const { tasks } = await (await request.get("/api/tasks")).json();
  const made = tasks.find((task: { title: string }) => task.title === title);
  expect(made).toBeTruthy();
  await page.request.delete(`/api/tasks/${made.ID}`, {
    headers: { "X-CSRF-Token": (await page.context().cookies()).find((c) => c.name === "borgo_csrf")?.value ?? "" },
  });
});

test("validation error render also keeps the page instance", async ({ page }) => {
  await page.goto("/");
  await hydrated(page);
  await page.evaluate(() => {
    (window as unknown as { __stayed?: boolean }).__stayed = true;
  });
  await page.fill('input[name="title"]', "");
  await page.click("form button");
  await expect(page.locator(".error")).toHaveText("give the task a title");
  expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)).toBe(
    true,
  );
});
