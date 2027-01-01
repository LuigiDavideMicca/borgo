import { rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, type Route } from "@playwright/test";

// What the specs of this directory share: none of it a test.

// In the page: whether the element is React's. react-dom writes __reactFiber$<random> on an element when it takes it
// (hydrates it or makes it), which is after hydrateRoot() was called, and so after the task that called it: mount.ts
// puts its own listeners on the document in that same task. The root says whether React is through with the document:
// isDehydrated is true from hydrateRoot() until the hydration is committed. Neither is ever in the server's HTML, and
// nobody writes them before the element answers a click
type Fiber = { return: Fiber | null; stateNode: { current?: { memoizedState: { isDehydrated?: boolean } | null } } };
const isReacts = (el: Element) => {
  const key = Object.keys(el).find((one) => one.startsWith("__reactFiber$"));
  if (!key) return false;
  let fiber = (el as unknown as Record<string, Fiber>)[key]!;
  while (fiber.return) fiber = fiber.return;
  const state = fiber.stateNode.current?.memoizedState;
  return state != null && state.isDehydrated !== true;
};

/**
 * The page hydrates as a whole and has: a click counts, and a link is the router's. Given an element, that one - an
 * island's, or a client component's of a server page. A click made before is not made again by borgo, so this comes
 * before the first one.
 */
export async function hydrated(on: Page | Locator): Promise<void> {
  const one = "goto" in on ? on.locator("#root > :not(script, style, link, template)").first() : on.first();
  await expect.poll(() => one.evaluate(isReacts, undefined, { timeout: 15_000 }), { message: "hydrated", timeout: 30_000, intervals: [20, 50, 100] }).toBe(true);
}

/**
 * Neither the page nor what its components put in __LOG has changed for a fifth of a second, as the page's own timers
 * count it. For two pages that are compared, after what each of them waits for.
 */
export const quiet = (page: Page) =>
  page.evaluate(async () => {
    const now = () => JSON.stringify((window as unknown as { __LOG?: unknown[] }).__LOG ?? []) + document.body.innerHTML;
    for (let last = "", same = 0; same < 4; ) {
      await new Promise((done) => setTimeout(done, 50));
      const is = now();
      same = is === last ? same + 1 : 0;
      last = is;
    }
  });

/**
 * Presses a button until a press counts, and not once more. Whether it did is read in the page, in the task after the
 * click: what is up has answered by then, however busy the machine, and what is not has lost the click - so no press is
 * counted twice. For what has no sign of its own that it is up (an island of svelte, vue or solid).
 */
export async function counts(button: Locator, before: string, after: string): Promise<void> {
  await expect(button).toHaveText(before);
  await expect(async () => {
    const said = await button.evaluate(async (el: HTMLElement) => {
      el.scrollIntoView({ block: "center" });
      el.click();
      await new Promise((done) => setTimeout(done));
      return el.textContent;
    }, undefined, { timeout: 5_000 });
    expect(said?.trim()).not.toBe(before);
  }).toPass({ timeout: 30_000 });
  await expect(button).toHaveText(after);
}

/**
 * The answers to what matches wait until go() is called: what is on screen meanwhile can be looked at for as long as
 * the looking takes. `asked` is done when the first request has come.
 */
export async function hold(page: Page, what: string | RegExp | ((url: URL) => boolean)) {
  let open!: () => void;
  const door = new Promise<void>((done) => (open = done));
  let came!: () => void;
  const asked = new Promise<void>((done) => (came = done));
  const handler = async (route: Route) => {
    came();
    await door;
    // (the page may have given the request up meanwhile)
    await route.continue().catch(() => {});
  };
  await page.route(what, handler);
  return {
    asked,
    go: async () => {
      open();
      await page.unroute(what, handler);
    },
  };
}

/**
 * The same for what comes late within one answer, which only the app can hold: a fixture that has BORGO_E2E_HOLD in its
 * environment waits while that file is there.
 */
export function door(name: string) {
  const file = join(tmpdir(), `borgo-e2e-hold-${name}-${process.pid}`);
  return {
    file,
    async meanwhile(what: () => Promise<void>) {
      writeFileSync(file, "");
      try {
        await what();
      } finally {
        rmSync(file, { force: true });
      }
    },
  };
}

/**
 * Comes to a link and waits until its page has been asked for ahead, and a tenth of a second more: a click is by data
 * only 75 ms after that (navigation-router.ts, HEAD_START). Made before the page is opened, so that no request is missed.
 */
export function aheadOn(page: Page) {
  let asked: string[] = [];
  const of = (url: URL) => url.pathname + url.search.replace(/[?&]__borgo[^&]*/g, "").replace(/^&/, "?");
  page.on("request", (request) => {
    if (request.resourceType() === "document") asked = [];
    if (request.headers()["x-borgo-prefetch"] === "1") asked.push(of(new URL(request.url())));
  });
  // (from elsewhere: a mouse that stands on the link already comes to nothing)
  return async (link: Locator, come: () => Promise<unknown> = () => page.mouse.move(0, 0).then(() => link.hover())) => {
    const to = of(new URL(await link.evaluate((a: HTMLAnchorElement) => a.href)));
    await come();
    await expect.poll(() => asked, { message: "asked for ahead" }).toContain(to);
    asked = asked.filter((one) => one !== to);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  };
}

const given = new Set<number>();
/** A port nobody holds, and another one each time. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen({ port: 0, host: "127.0.0.1" }, () => {
        const { port } = server.address() as AddressInfo;
        server.close(() => resolve(port));
      });
    });
    if (!given.has(port)) return given.add(port), port;
  }
}

/** Removes them, however long Windows holds the files of a process that has just ended. What stays held is an error. */
export async function remove(...paths: (string | undefined)[]): Promise<void> {
  for (const path of paths) {
    if (!path) continue;
    for (const until = Date.now() + 30_000; ; ) {
      try {
        rmSync(path, { recursive: true, force: true });
        break;
      } catch (error) {
        if (Date.now() > until) throw error;
        await new Promise((done) => setTimeout(done, 250));
      }
    }
  }
}
