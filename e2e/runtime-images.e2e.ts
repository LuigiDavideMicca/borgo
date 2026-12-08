import { expect, test, type Page } from "@playwright/test";

// /_image: a picture named at run time - of images/, of public/, of the app's
// store - drawn at a width of images.ts's list, in the format asked for, kept
// on disk, and nothing else answered

async function signUp(page: Page) {
  const username = `media${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  await page.goto("/register");
  await page.fill('input[name="username"]', username);
  await page.fill('input[name="email"]', username + "@example.test");
  await page.fill('input[name="password"]', "pw123456");
  await page.click("form button");
  await expect(page).toHaveURL(/\/account$/);
}

const dims = (bytes: Buffer): { w: number; h: number } | null => {
  // a jpeg's first frame header, enough to read the size the answer was drawn at
  for (let i = 2; i + 9 < bytes.length; ) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1]!;
    const len = bytes.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { h: bytes.readUInt16BE(i + 5), w: bytes.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
};

test("a picture of images/ named at run time is a <picture> of /_image addresses, each answered in its format", async ({ page, request }) => {
  await page.goto("/media");
  const picture = page.locator("#runtime-harbour").locator("xpath=..");
  const avif = await picture.locator('source[type="image/avif"]').getAttribute("srcset");
  const webp = await picture.locator('source[type="image/webp"]').getAttribute("srcset");
  expect(avif).toContain("/_image?src=images%2Fharbour.jpg&w=128&f=avif 128w");
  expect(avif).toContain("&w=1080&f=avif 1080w");
  expect(webp).toContain("&w=640&f=webp 640w");
  const img = page.locator("#runtime-harbour");
  await expect(img).toHaveAttribute("width", "640");
  await expect(img).toHaveAttribute("height", "427");
  await expect(img).toHaveAttribute("loading", "lazy");
  // the browser took one of them and drew it: nothing is broken
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 20_000 }).toBeGreaterThan(0);

  for (const [format, type, magic] of [
    ["avif", "image/avif", (b: Buffer) => b.subarray(4, 12).toString("latin1") === "ftypavif"],
    ["webp", "image/webp", (b: Buffer) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP"],
  ] as const) {
    const res = await request.get(`/_image?src=images%2Fharbour.jpg&w=256&f=${format}`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe(type);
    expect(magic(await res.body())).toBe(true);
  }
  // the fallback: a jpeg, 256 wide, the harbour's proportions, no metadata of the original
  const jpg = await request.get("/_image?src=images%2Fharbour.jpg&w=256");
  expect(jpg.headers()["content-type"]).toBe("image/jpeg");
  const body = await jpg.body();
  expect(dims(body)).toEqual({ w: 256, h: 171 });
  expect(body.includes(Buffer.from("Exif"))).toBe(false);
  const h = jpg.headers();
  expect(h["cache-control"]).toBe("public, max-age=3600, stale-while-revalidate=3600");
  expect(h["surrogate-key"]).toMatch(/^borgo-image:[0-9a-f]{16}$/);
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["content-security-policy"]).toContain("sandbox");
  // kept: the second answer is read from the disk
  const again = await request.get("/_image?src=images%2Fharbour.jpg&w=256");
  expect(again.headers()["x-borgo-cache"]).toBe("HIT");
  expect((await again.body()).equals(body)).toBe(true);
});

test("/_image answers no address but the ones <Image> writes, and fetches nothing from elsewhere", async ({ request }) => {
  for (const query of [
    "src=images%2Fharbour.jpg&w=100",
    "src=images%2Fharbour.jpg&w=256&f=gif",
    "src=images%2Fharbour.jpg&w=256&quality=100",
    "src=https%3A%2F%2Fexample.com%2Fa.jpg&w=256",
    "src=%2F%2Fexample.com%2Fa.jpg&w=256",
    "src=http%3A%2F%2F127.0.0.1%3A" + (process.env.BORGO_E2E_API_PORT ?? "3901") + "%2Fapi%2Ftasks&w=256",
    "src=images%2F..%2Fmain.go&w=256",
    "src=%2F..%2F.env&w=256",
    "src=store%3A..%2Fe2e-prod.db&w=256",
  ]) {
    const res = await request.get(`/_image?${query}`);
    expect(res.status(), query).toBe(400);
    expect(res.headers()["cache-control"]).toBe("no-store");
  }
  // a file of public/ that is no picture is refused by its bytes, not shown
  expect((await request.get("/_image?src=%2Flogo.svg&w=256")).status()).toBe(400);
  expect((await request.get("/_image?src=%2Fnothing-here.jpg&w=256")).status()).toBe(404);
  expect((await request.post("/_image?src=images%2Fharbour.jpg&w=256")).status()).toBe(405);
});

test("a photo uploaded through a named action is stored, and shown by /_image from the store", async ({ page }) => {
  await signUp(page);
  await page.goto("/media");
  // the typed form refuses a file whose type is not a picture's, beside the field
  await page.setInputFiles('input[name="photo"]', { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await page.getByTestId("upload").click();
  await expect(page.getByTestId("photo-error")).toContainText("not one of");
  // a real picture: stored, listed, and drawn from the store
  const harbour = await (await page.request.get("/_image?src=images%2Fharbour.jpg&w=640")).body();
  await page.setInputFiles('input[name="photo"]', { name: "pier.jpg", mimeType: "image/jpeg", buffer: harbour });
  await page.getByTestId("upload").click();
  await expect(page).toHaveURL(/\/media$/);
  const shown = page.getByTestId("photos").locator('img[alt="pier.jpg"]').first();
  await expect(shown).toHaveAttribute("src", /^\/_image\?src=store%3A[0-9a-f]{32}&w=/);
  // lazy: drawn once it is near the viewport, made the first time it is asked for
  await shown.scrollIntoViewIfNeeded();
  await expect.poll(() => shown.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 20_000 }).toBeGreaterThan(0);
  const src = (await shown.getAttribute("src"))!;
  const res = await page.request.get(src);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/jpeg");
  // a key the store does not hold is no picture
  expect((await page.request.get("/_image?src=store%3A" + "0".repeat(32) + "&w=256")).status()).toBe(404);
});
