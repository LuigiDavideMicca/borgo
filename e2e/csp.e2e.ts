import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";

// examples/tasks/pages/booking.tsx frames a widget of another origin, served
// here, and adds that origin to the frame-src of its own documents alone

const WIDGET = "http://127.0.0.1:3932";
let widget: Server;

test.beforeAll(async () => {
  widget = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end('<!doctype html><html><body><p id="widget">pick a time</p></body></html>');
  });
  await new Promise<void>((resolve) => widget.listen(3932, "127.0.0.1", resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => widget.close(resolve));
});

// a frame the policy refused, as the page itself saw it
const frameRefused = (src: string) =>
  new Promise<string>((resolve) => {
    document.addEventListener("securitypolicyviolation", (e) => resolve(e.effectiveDirective), { once: true });
    const frame = document.createElement("iframe");
    frame.src = src;
    document.body.append(frame);
    setTimeout(() => resolve("loaded"), 3000);
  });

test("the page that adds the origin frames it, under its own policy", async ({ page }) => {
  const res = await page.goto("/booking");
  const csp = res!.headers()["content-security-policy"]!;
  expect(csp).toContain(`frame-src 'self' ${WIDGET}`);
  expect(csp).toMatch(/script-src 'self' 'nonce-[^']+'/);
  await expect(page.frameLocator("iframe[title=booking]").locator("#widget")).toHaveText("pick a time");
});

test("every other page still refuses it", async ({ page }) => {
  const res = await page.goto("/");
  expect(res!.headers()["content-security-policy"]).not.toContain(WIDGET);
  expect(await page.evaluate(frameRefused, `${WIDGET}/widget`)).toBe("frame-src");
});

test("a client navigation into the page, and out of it, is a load of the whole document", async ({ page }) => {
  const link = (href: string, name: string) =>
    page.evaluate(
      ([href, name]) => {
        (window as unknown as { __kept: boolean }).__kept = true;
        const a = document.createElement("a");
        a.href = href;
        a.className = name;
        a.textContent = name;
        document.body.append(a);
      },
      [href, name],
    );
  const kept = () => page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept ?? false);

  await page.goto("/");
  await link("/booking", "in");
  await page.locator("a.in").click();
  await expect(page).toHaveURL(/\/booking$/);
  await expect(page.frameLocator("iframe[title=booking]").locator("#widget")).toHaveText("pick a time");
  expect(await kept()).toBe(false);

  await link("/", "out");
  await page.locator("a.out").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("h1").first()).toBeVisible();
  expect(await kept()).toBe(false);
  // and the page it came back to frames the widget no more
  expect(await page.evaluate(frameRefused, `${WIDGET}/widget`)).toBe("frame-src");
});
