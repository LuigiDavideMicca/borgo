import { expect, test } from "@playwright/test";

// examples/tasks/redirects.ts, answered by the go front of the production build

test("a redirect answers with its status and keeps the query, before any render", async ({ request }) => {
  for (const [path, status, location] of [
    ["/todo", 308, "/"],
    ["/todo?filter=open", 308, "/?filter=open"],
    ["/todo/7", 301, "/tasks/7"],
    ["/handbook/install/go?ref=old", 308, "/en/guide/install/go?ref=old"],
    ["/it/manuale/install", 307, "/en/guide/install"],
    ["/todo/%5C%5Cevil.example", 301, "/tasks/%5C%5Cevil.example"],
  ] as const) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(status);
    expect(res.headers()["location"], path).toBe(location);
    expect(res.headers()["x-content-type-options"], path).toBe("nosniff");
  }
  // an address the table does not name is the pages' as before
  expect((await request.get("/it/manuale/other", { maxRedirects: 0 })).status()).toBe(404);
});

test("a browser lands on the new address", async ({ page }) => {
  await page.goto("/handbook/install/go");
  await expect(page).toHaveURL(/\/en\/guide\/install\/go$/);
  await expect(page.locator("p.path")).toHaveText("install / go");
});

test("a client navigation to a redirected address follows it without reloading the page", async ({ page }) => {
  await page.goto("/en");
  await page.evaluate(() => {
    (window as unknown as { __kept: boolean }).__kept = true;
    const a = document.createElement("a");
    a.href = "/it/manuale/install";
    a.className = "moved";
    a.textContent = "moved";
    document.body.append(a);
  });
  await page.locator("a.moved").click();
  await expect(page).toHaveURL(/\/en\/guide\/install$/);
  await expect(page.locator("p.path")).toHaveText("install");
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
});
