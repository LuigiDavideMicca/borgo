import { expect, test } from "@playwright/test";

test("unknown routes render the custom 404 page with status 404", async ({ page }) => {
  const response = await page.goto("/definitely/not/here");
  expect(response?.status()).toBe(404);
  await expect(page.locator("h1")).toHaveText("404");
  await expect(page.locator("main")).toContainText("Nothing lives at this address");
  // the custom page goes through the layout chain
  await expect(page.locator("header .brand")).toBeVisible();
});

// a route matched and its loader said notFound(): the same page and status
// as an address no route matches, at every door a page has
test("a loader that says notFound() answers with the 404 page", async ({ page, request }) => {
  const response = await page.goto("/tasks/999999");
  expect(response?.status()).toBe(404);
  await expect(page.locator("h1")).toHaveText("404");
  await expect(page.locator("header .brand")).toBeVisible();
  // the mark the loader's answer carried stays in the server
  expect(response?.headers()["x-borgo-not-found"]).toBeUndefined();

  // the props a client navigation fetches: told so, as for no route at all
  const props = await request.get("/tasks/999999?__borgo=props");
  expect(props.status()).toBe(404);
  expect(await props.json()).toEqual({ notFound: true });
  expect(props.headers()["x-borgo-not-found"]).toBeUndefined();
});

test("a client navigation to an address whose loader says notFound() lands on the 404 page", async ({ page }) => {
  await page.goto("/about");
  // a link the runtime takes: the route exists, so it asks for the props first
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/tasks/999999";
    link.textContent = "a task that is not there";
    link.id = "gone";
    document.querySelector("main")?.append(link);
  });
  await page.click("#gone");
  await expect(page.locator("h1")).toHaveText("404");
  expect(new URL(page.url()).pathname).toBe("/tasks/999999");
});

test("api 404s pass through the proxy untouched", async ({ request }) => {
  const res = await request.get("/api/tasks/999999");
  expect(res.status()).toBe(404);
});
