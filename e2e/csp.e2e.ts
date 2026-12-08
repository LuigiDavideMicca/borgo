import { expect, test } from "@playwright/test";

// examples/tasks/pages/booking.tsx frames a widget of another origin and adds
// that origin to the frame-src of its own documents alone. The origin never
// answers: what is asked is whether the browser's policy lets it be tried

const WIDGET = "https://booking.example";

// a frame the policy refused, as the page itself saw it
const frameRefused = (src: string) =>
  new Promise<string>((resolve) => {
    document.addEventListener("securitypolicyviolation", (e) => resolve(e.effectiveDirective), { once: true });
    const frame = document.createElement("iframe");
    frame.src = src;
    document.body.append(frame);
    setTimeout(() => resolve("not refused"), 3000);
  });

test("the page that adds the origin frames it, under its own policy", async ({ page }) => {
  const res = await page.goto("/booking");
  const csp = res!.headers()["content-security-policy"]!;
  expect(csp).toContain(`frame-src 'self' ${WIDGET}`);
  expect(csp).toMatch(/script-src 'self' 'nonce-[^']+'/);
  expect(await page.evaluate(frameRefused, `${WIDGET}/widget`)).toBe("not refused");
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
  await expect(page.locator("iframe[title=booking]")).toBeAttached();
  expect(await kept()).toBe(false);
  expect(await page.evaluate(frameRefused, `${WIDGET}/widget`)).toBe("not refused");

  await link("/", "out");
  await page.locator("a.out").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("h1").first()).toBeVisible();
  expect(await kept()).toBe(false);
  // and the page it came back to frames the widget no more
  expect(await page.evaluate(frameRefused, `${WIDGET}/widget`)).toBe("frame-src");
});
