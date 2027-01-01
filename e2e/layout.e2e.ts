import { expect, test, type APIRequestContext } from "@playwright/test";
import { hydrated } from "./page";

// pages/tasks/_layout.tsx has a loader: the list of tasks around the one that
// is open. Piazza's F18 - a frame that is data had to be built into every
// page, and so was unmounted between two of them.

async function seed(request: APIRequestContext, titles: string[]) {
  const ids: number[] = [];
  for (const title of titles) {
    const res = await request.post("/api/tasks", { data: { title } });
    ids.push((await res.json()).task.ID);
  }
  return ids;
}

test("a layout's loader data is in the document, and the page under it gets only its own", async ({ page, request }) => {
  const stamp = `frame ${Date.now()}`;
  const [first, second] = await seed(request, [`${stamp} one`, `${stamp} two`]);
  try {
    // without javascript first: it is server rendered, not fetched after
    const html = await (await request.get(`/tasks/${first}`)).text();
    expect(html).toContain(`${stamp} two`);
    expect(html).toContain('aria-current="page"');

    const errors: string[] = [];
    page.on("console", (m) => {
      // the root layout asks /api/me and nobody is signed in: not this test's
      if (m.type() === "error" && !m.text().includes("401")) errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`/tasks/${first}`);
    await expect(page.locator("h1")).toHaveText(`${stamp} one`);
    await expect(page.locator('aside a[aria-current="page"]')).toHaveText(`${stamp} one`);
    await expect(page.locator(`aside a[href="/tasks/${second}"]`)).toHaveText(`${stamp} two`);
    // hydrated with the same data the server rendered with: no mismatch
    await page.fill('aside input[aria-label="Scratch note"]', "kept");
    expect(errors).toEqual([]);

    // the page's props are the page's: the frame's data rides beside them
    const props = await page.evaluate(() => (window as any).__PROPS__);
    expect(Object.keys(props).sort()).toEqual(["borgo:layouts", "task"]);
    expect(props["borgo:layouts"][0]).toBeNull(); // the root layout has no loader
    expect(props["borgo:layouts"][1].open).toBe(String(first));
  } finally {
    for (const id of [first, second]) await request.delete(`/api/tasks/${id}`);
  }
});

test("between two pages under the layout the frame stays mounted and its data follows", async ({ page, request }) => {
  const stamp = `stay ${Date.now()}`;
  const [first, second] = await seed(request, [`${stamp} one`, `${stamp} two`]);
  try {
    await page.goto(`/tasks/${first}`);
    await expect(page.locator("h1")).toHaveText(`${stamp} one`);
    await hydrated(page);
    await page.fill('aside input[aria-label="Scratch note"]', "still here");
    await page.evaluate(() => ((window as any).__stayed = true));

    await page.click(`aside a[href="/tasks/${second}"]`);
    await expect(page.locator("h1")).toHaveText(`${stamp} two`);
    // no reload, the frame's own state survived, and its loader ran again
    expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
    await expect(page.locator('aside input[aria-label="Scratch note"]')).toHaveValue("still here");
    await expect(page.locator('aside a[aria-current="page"]')).toHaveText(`${stamp} two`);

    // from a page outside the layout, on a client navigation: the frame's
    // data arrives with the page's
    await page.goto("/");
    await page.evaluate(() => ((window as any).__stayed = true));
    await page.click(`main a[href="/tasks/${first}"]`);
    await expect(page.locator("h1")).toHaveText(`${stamp} one`);
    expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
    await expect(page.locator('aside a[aria-current="page"]')).toHaveText(`${stamp} one`);
  } finally {
    for (const id of [first, second]) await request.delete(`/api/tasks/${id}`);
  }
});
