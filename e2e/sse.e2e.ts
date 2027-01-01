import { expect, test } from "@playwright/test";

test("a task created elsewhere appears live over sse", async ({ page, request }) => {
  const title = `sse test ${Date.now()}`;
  // (the page's EventSource has been answered: what is created from here on is told)
  const stream = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/events");
  await page.goto("/");
  await stream;

  const res = await request.post("/api/tasks", { data: { title } });
  const { task } = await res.json();

  await expect(page.locator("li", { hasText: title })).toBeVisible();
  await request.delete(`/api/tasks/${task.ID}`);
  await expect(page.locator("li", { hasText: title })).toHaveCount(0, { timeout: 5000 });
});
