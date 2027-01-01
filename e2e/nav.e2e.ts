import { expect, test, type APIRequestContext, type Page, type Request } from "@playwright/test";
import { hold, hydrated } from "./page";

async function seedTasks(request: APIRequestContext, prefix: string, count: number) {
  const ids: number[] = [];
  for (let i = 0; i < count; i++) {
    const res = await request.post("/api/tasks", { data: { title: `${prefix} ${i}` } });
    ids.push((await res.json()).task.ID);
  }
  return ids;
}

async function deleteTasks(request: APIRequestContext, ids: number[]) {
  for (const id of ids) await request.delete(`/api/tasks/${id}`);
}

// Pressed, the loader has run once more: the number on screen is the one the answer to this very press brought. (The
// counter is the server's, and other specs open the same page meanwhile)
async function again(page: Page, before: number): Promise<number> {
  const asked: string[] = [];
  const note = (r: Request) => void (r.url().includes("__borgo=props") && asked.push(r.url()));
  page.on("request", note);
  const answer = page.waitForResponse((r) => r.url().includes("__borgo=props"));
  await page.getByTestId("again").click();
  const runs = Number(/"runs":(\d+)/.exec(await (await answer).text())![1]);
  expect(runs).toBeGreaterThan(before);
  await expect(page.getByTestId("runs")).toHaveText(String(runs));
  expect(asked).toHaveLength(1);
  page.off("request", note);
  return runs;
}

test("viewport links prefetch their route chunk without interaction", async ({ page }) => {
  const chunk = page.waitForRequest(/\/assets\/(slow|hydration)-\w+\.js/, { timeout: 10_000 });
  await page.goto("/");
  await chunk;
});

test("hover prefetches props once and the click consumes them", async ({ page }) => {
  await page.goto("/");
  await hydrated(page);

  const propsRequests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/slow?__borgo=props")) propsRequests.push(r.url());
  });

  await page.hover('nav a[href="/slow"]');
  await expect.poll(() => propsRequests.length).toBe(1);

  await page.evaluate(() => ((window as any).__stayed = true));
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  expect(new URL(page.url()).pathname).toBe("/slow");
  expect(propsRequests.length).toBe(1); // cached props were reused
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true); // no reload
});

test("scroll position restores on back and forward", async ({ page, request }) => {
  const ids = await seedTasks(request, "nav seed", 25);
  try {
    await page.goto("/");
    // the home page live-updates its task list over sse, so other workers can
    // shrink it mid-test; if the page is short at the moment of the restore,
    // the browser clamps scrollTo(300) and the exact match fails. pin the
    // height so it cannot depend on the shared database - the style tag
    // survives client-side navigations (same document). And no scroll
    // anchoring: other workers insert and delete tasks above the viewport the
    // whole time, and chrome then moves scrollY to keep the content still - a
    // browser feature this test is not about, which moved a correctly restored
    // 357 to 300 while the assertion waited
    await page.addStyleTag({ content: "main { min-height: 3000px; } html { overflow-anchor: none; }" });
    await page.evaluate(() => scrollTo(0, 300));
    await page.waitForTimeout(300);

    const visibleHref = await page.evaluate(() => {
      const links = [...document.querySelectorAll('ul a[href^="/tasks/"]')];
      const hit = links.find((a) => {
        const r = a.getBoundingClientRect();
        return r.top > 0 && r.bottom < innerHeight;
      });
      return hit?.getAttribute("href");
    });
    expect(visibleHref).toBeTruthy();

    // under cpu saturation the scroll writes land late and a history move can
    // briefly destroy the execution context, so poll every position
    const scrollY = () => page.evaluate(() => window.scrollY).catch(() => NaN);

    // read from outside the page, before the click: if anything in the page
    // moved the position on its way out, the restore brings back that value
    // and this still fails, which is the point
    const before = await scrollY();
    expect(before).toBeGreaterThan(0);
    // a dispatched click, no pointer: a pointer click lets the test runner
    // scroll the page for actionability first, and once the position was
    // already 0 before the click (seen once in an instrumented run, never
    // reproduced) - the runtime then saved 0 and restored 0 correctly
    await page.locator(`ul a[href="${visibleHref}"]`).dispatchEvent("click");
    await expect(page.locator("a", { hasText: "Back home" })).toBeVisible();
    await expect.poll(scrollY, { timeout: 15_000 }).toBe(0);

    await page.goBack();
    await expect.poll(scrollY, { timeout: 15_000 }).toBe(before);

    await page.goForward();
    await expect.poll(scrollY, { timeout: 15_000 }).toBeLessThan(5);
  } finally {
    await deleteTasks(request, ids);
  }
});

// the position goes back two frames after the page is drawn, and on a slow machine those take long. A page that is
// shorter than the one it follows is moved by the browser at once, and that is saved under its entry after 100 ms: where
// it was must have been read before
test("a step back goes where the page was when the frames after it are slow", async ({ page, request }) => {
  const ids = await seedTasks(request, "slow frames seed", 25);
  try {
    await page.addInitScript(() => {
      const frame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (then) => frame(() => setTimeout(() => then(performance.now()), 300));
    });
    await page.goto("/");
    await page.addStyleTag({ content: "main { min-height: 3000px; } html { overflow-anchor: none; }" });
    await page.waitForTimeout(700);
    await page.evaluate(() => window.scrollTo(0, 200));
    const scrollY = () => page.evaluate(() => window.scrollY).catch(() => NaN);
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem(`borgo:scroll:${history.state?.__borgo}`))).toBe("0,200");
    await page.locator('ul a[href^="/tasks/"]').first().dispatchEvent("click");
    await expect(page.locator("a", { hasText: "Back home" })).toBeVisible();
    await expect.poll(scrollY).toBe(0);
    // what the browser does to a page that is shorter, at a moment the test knows: when the page is there again
    await page.evaluate(() => {
      new MutationObserver((_, seen) => {
        if (!document.querySelector('ul a[href^="/tasks/"]')) return;
        seen.disconnect();
        window.scrollTo(0, 90);
        (window as any).__moved = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.goBack();
    // (the page that is left stands at 0: nothing but the restore brings 200)
    await expect.poll(() => page.evaluate(() => [(window as any).__moved, window.scrollY])).toEqual([true, 200]);
  } finally {
    await deleteTasks(request, ids);
  }
});

// going back renders the destination only when its props arrive, and until
// then the page being left is still on screen and still scrollable. A scroll
// of that page in the meantime must be saved as its own position: saved under
// the destination's key, it is what the restore reads back
test("a scroll while going back does not overwrite the position the page returns to", async ({ page, request }) => {
  const ids = await seedTasks(request, "back race seed", 25);
  try {
    await page.goto("/");
    await page.addStyleTag({ content: "main { min-height: 3000px; } html { overflow-anchor: none; }" });
    await hydrated(page);
    await page.evaluate(() => scrollTo(0, 300));
    // the debounced save lands
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem(`borgo:scroll:${history.state?.__borgo}`))).toBe("0,300");
    const href = await page.evaluate(() => {
      const links = [...document.querySelectorAll('ul a[href^="/tasks/"]')];
      const hit = links.find((a) => {
        const r = a.getBoundingClientRect();
        return r.top > 0 && r.bottom < innerHeight;
      });
      return hit?.getAttribute("href");
    });
    expect(href).toBeTruthy();
    const scrollY = () => page.evaluate(() => window.scrollY).catch(() => NaN);

    // a dispatched click: no pointer, so nothing scrolls the page before it
    await page.locator(`ul a[href="${href}"]`).dispatchEvent("click");
    await expect(page.locator("a", { hasText: "Back home" })).toBeVisible();
    await expect.poll(scrollY, { timeout: 15_000 }).toBe(0);

    // hold the props of the page going back to
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/\?__borgo=props/, async (route) => {
      await held;
      await route.continue();
    });
    await page.evaluate(() => history.back());
    await page.waitForURL((url) => url.pathname === "/");
    // the detail page, still on screen, scrolls and its debounced save fires
    await page.evaluate(() => scrollTo(0, 800));
    await page.waitForTimeout(400);
    release();

    await expect(page.locator("h1")).toHaveText("Tasks");
    await expect.poll(scrollY, { timeout: 15_000 }).toBe(300);
  } finally {
    await page.unroute(/\/\?__borgo=props/);
    await deleteTasks(request, ids);
  }
});

test("a second navigation wins over a slower first one", async ({ page }) => {
  // must start on a hydrated page: hydrate=false pages have no client nav
  await page.goto("/");
  await hydrated(page);
  // hold the first navigation's props fetch so the second finishes first
  const first = await hold(page, /\/slow\?.*__borgo=props/);

  await page.click('nav a[href="/slow"]');
  await first.asked;
  await page.click('nav a[href="/"]');
  await expect(page.locator("h1")).toHaveText("Tasks");

  // the delayed response lands now: it must not render /slow over home
  await first.go();
  await page.waitForTimeout(1200);
  await expect(page.locator("h1")).toHaveText("Tasks");
  expect(new URL(page.url()).pathname).toBe("/");
});

test("head updates on client navigation", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Tasks · borgo");
  await hydrated(page);
  await page.click('nav a[href="/slow"]');
  await expect(page).toHaveTitle("Streaming · borgo tasks");
});

// hunting round 2: third-party code clobbering history.state (dropping the
// __borgo scroll key) must degrade to a top-scroll, never a crash or a page
// rendered for the wrong url
test("a clobbered history.state degrades to top-scroll, not a crash", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/");
  await page.click('a[href="/about"]');
  await expect(page.locator("h1")).toHaveText("About");
  // an analytics script replacing state wholesale, key gone
  await page.evaluate(() => history.replaceState({ theirOwn: true }, ""));
  await page.goBack();
  // the right page renders for the url, whatever the state carried
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("h1")).not.toHaveText("About");
  expect(errors).toEqual([]);
});

// navigate() and revalidate(): the two things the runtime did for a clicked
// link and a redirecting action, called from a page's own code (piazza's F19)
test("revalidate() runs the loader again and keeps the page's state", async ({ page }) => {
  await page.goto("/steps");
  await hydrated(page);
  await expect(page.getByTestId("clicks")).toHaveText("0");
  const first = Number(await page.getByTestId("runs").textContent());
  await page.evaluate(() => ((window as any).__stayed = true));

  await again(page, await again(page, first));
  await expect(page.getByTestId("clicks")).toHaveText("2"); // state a reload would have lost
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/steps");
});

test("navigate() goes there as a clicked link would, with a history entry", async ({ page }) => {
  await page.goto("/steps");
  await hydrated(page);
  await page.evaluate(() => ((window as any).__stayed = true));
  await page.getByTestId("go").click();
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  expect(new URL(page.url()).pathname).toBe("/slow");
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true); // no reload

  await page.goBack();
  await expect(page.locator("h1")).toHaveText("Steps");
  expect(new URL(page.url()).pathname).toBe("/steps");
});

test("navigate(to, { replace: true }) leaves no entry to come back to", async ({ page }) => {
  await page.goto("/");
  await page.goto("/steps");
  await hydrated(page);
  await page.getByTestId("swap").click();
  await expect(page.locator("h1")).toHaveText("About");
  expect(new URL(page.url()).pathname).toBe("/about");

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});

// api() from the browser: the typed client a loader is handed, for the calls
// a hydrated page makes itself (piazza's F20). A production build enforces
// csrf, so a mutation that arrives proves the header rode along
test("api() from a hydrated page reaches a mutating route, and a refusal is an ApiError", async ({ page, request }) => {
  await page.goto("/steps");
  await hydrated(page);
  await page.getByTestId("make").click();
  await expect(page.getByTestId("made")).toHaveText(/^\d+$/);
  const id = Number(await page.getByTestId("made").textContent());
  const listed = await (await request.get("/api/tasks")).json();
  expect(listed.tasks.some((t: { ID: number; Title: string }) => t.ID === id)).toBe(true);
  await request.delete(`/api/tasks/${id}`);

  await page.getByTestId("missing").click();
  await expect(page.getByTestId("made")).toHaveText("refused 404");
});

// rewrite(): the server renders one page at another's address. The client
// used to choose what to hydrate from the address bar, so it hydrated the
// page the url names over the document of the one that was rendered
test("a rewritten page hydrates as the page that was rendered, at the address that was asked for", async ({ page }) => {
  const errors: string[] = [];
  // a hydration mismatch is a console error from react; the layout's own
  // 401 from /api/me, signed out, is not this test's
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));

  // /walk has a page of its own, and middleware.ts answers it with /steps
  await page.goto("/walk");
  await expect(page.locator("h1")).toHaveText("Steps");
  expect(new URL(page.url()).pathname).toBe("/walk");
  await hydrated(page);
  await page.evaluate(() => ((window as any).__stayed = true));
  await page.getByTestId("again").click();
  await expect(page.getByTestId("clicks")).toHaveText("1"); // hydrated: the click was heard
  // and revalidating in place asked for /walk's props, which are /steps's
  await expect(page.locator("h1")).toHaveText("Steps");
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
  expect(errors).toEqual([]);
});

test("a client navigation to a rewritten address renders the page the server chose", async ({ page }) => {
  // the layout asks who is signed in once it has hydrated: a link put into a
  // <main> react has not taken over yet is removed by the hydration, and the
  // click then waits for an element that is gone (seen under a loaded machine)
  await page.goto("/steps");
  await hydrated(page);
  await page.evaluate(() => ((window as any).__stayed = true));
  await page.evaluate(() => {
    const a = document.createElement("a");
    a.href = "/walk";
    a.textContent = "elsewhere";
    a.setAttribute("data-testid", "elsewhere");
    document.querySelector("main")!.append(a);
  });
  await page.getByTestId("elsewhere").click();
  await expect(page).toHaveURL(/\/walk$/);
  await expect(page.locator("h1")).toHaveText("Steps");
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true); // no reload
  await page.getByTestId("again").click();
  await expect(page.getByTestId("clicks")).toHaveText("1");
  await expect(page.locator("h1")).toHaveText("Steps");
});

// a bare "#" resolves to the page's own address with no hash to tell it by:
// it read as a link to the page itself and fetched its props again
test('a bare "#" link is the browser\'s: no props are fetched and the page stays', async ({ page }) => {
  await page.goto("/steps");
  await hydrated(page);
  const fetched: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("__borgo=props")) fetched.push(r.url());
  });
  await page.evaluate(() => {
    (window as any).__stayed = true;
    for (const href of ["#", " #", "#top"]) {
      const a = document.createElement("a");
      a.href = href;
      a.setAttribute("href", href);
      a.textContent = `bare ${href}`;
      a.dataset.bare = href.trim();
      document.querySelector("main")!.prepend(a);
    }
  });
  for (const href of ["#", "#top"]) await page.click(`a[data-bare="${href}"]`);
  await page.waitForTimeout(400);
  expect(fetched).toEqual([]);
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/steps");
});

// the same at an address that has no page of its own: nothing in the client's
// routes matches it, and asking for its data again used to hand the page to
// the browser to load whole
test("a rewritten address with no page of its own revalidates in place", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));
  await page.goto("/ramble");
  await expect(page.locator("h1")).toHaveText("Steps");
  expect(new URL(page.url()).pathname).toBe("/ramble");
  await hydrated(page);
  const runs = Number(await page.getByTestId("runs").textContent());
  await page.evaluate(() => ((window as any).__stayed = true));
  await again(page, runs);
  await expect(page.getByTestId("clicks")).toHaveText("1");
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/ramble");
  expect(errors).toEqual([]);
});
