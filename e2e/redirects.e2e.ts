import { expect, test } from "@playwright/test";
import { request } from "node:http";
import { hydrated } from "./page";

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
  await hydrated(page);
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

// examples/tasks/redirects.ts's hosts: asked for with the Host header a
// browser sends for that name, on the port of the app under test
const askAs = (host: string, path: string) =>
  new Promise<{ status: number; location?: string }>((resolve, reject) => {
    const port = new URL(test.info().project.use.baseURL!).port;
    const req = request({ host: "127.0.0.1", port, path, headers: { Host: host } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode!, location: res.headers.location });
    });
    req.on("error", reject);
    req.end();
  });

test("a name the app moved away from is sent to its own, path and query kept, in one answer", async () => {
  expect(await askAs("www.tasks.example", "/tasks/7?tab=notes")).toEqual({ status: 308, location: "https://tasks.example/tasks/7?tab=notes" });
  expect(await askAs("WWW.Tasks.Example:443", "/")).toEqual({ status: 308, location: "https://tasks.example/" });
  // the path's own spelling is settled in the same answer
  expect(await askAs("www.tasks.example", "/en/")).toEqual({ status: 308, location: "https://tasks.example/en" });
  expect(await askAs("a.b.tasks-old.example", "/api/tasks")).toEqual({ status: 301, location: "https://tasks.example/api/tasks" });
  // the name itself, a look-alike, and the monitors are answered as they were
  expect((await askAs("tasks-old.example", "/en")).status).toBe(200);
  expect((await askAs("www.tasks.example.evil", "/en")).status).toBe(200);
  expect((await askAs("www.tasks.example", "/healthz")).status).toBe(200);
});

test("the trailing slash is borgo's own spelling, without one, unless redirects.ts says otherwise", async ({ request }) => {
  const res = await request.get("/en/?x=1", { maxRedirects: 0 });
  expect(res.status()).toBe(308);
  expect(res.headers()["location"]).toBe("/en?x=1");
});
