import { createServer, type Server, type Socket } from "node:net";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { hydrated } from "./page";

// the contact form of examples/tasks end to end: the page, its action, the
// go route, the queue on Postgres and the letter it sends - to this spec,
// which is the mail server SMTP_HOST and SMTP_PORT name (playwright.config.ts)

const database = process.env.BORGO_E2E_DATABASE_URL;
test.skip(!database && !process.env.CI, "no BORGO_E2E_DATABASE_URL: the contact form has no queue to send from");
test.describe.configure({ mode: "serial" });

type Letter = { from: string; rcpt: string[]; data: string };
const letters: Letter[] = [];
let server: Server;

function speak(socket: Socket) {
  let from = "";
  let rcpt: string[] = [];
  let data: string[] | null = null;
  let buffered = "";
  const say = (line: string) => socket.write(line + "\r\n");
  say("220 e2e");
  socket.on("data", (chunk) => {
    buffered += chunk.toString("utf8");
    let at: number;
    while ((at = buffered.indexOf("\r\n")) >= 0) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 2);
      if (data) {
        if (line === ".") {
          letters.push({ from, rcpt, data: data.join("\r\n") });
          data = null;
          rcpt = [];
          say("250 queued");
        } else data.push(line);
        continue;
      }
      const upper = line.toUpperCase();
      if (upper.startsWith("EHLO") || upper.startsWith("HELO")) say("250 e2e");
      else if (upper.startsWith("MAIL FROM:")) (from = line.slice(10)), say("250 ok");
      else if (upper.startsWith("RCPT TO:")) rcpt.push(line.slice(8)), say("250 ok");
      else if (upper === "DATA") (data = []), say("354 go on");
      else if (upper === "QUIT") say("221 bye"), socket.end();
      else say("250 ok");
    }
  });
  socket.on("error", () => {});
}

test.beforeAll(async () => {
  server = createServer(speak);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(process.env.BORGO_E2E_SMTP_PORT), "127.0.0.1", resolve);
  });
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const unique = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// a letter is in when the queue has run it: at once, behind its wake
async function letterWith(marker: string): Promise<Letter> {
  let found: Letter | undefined;
  await expect.poll(() => (found = letters.find((l) => l.data.includes(marker))), { timeout: 15_000 }).toBeTruthy();
  return found!;
}

const sentOnce = (marker: string) => letters.filter((l) => l.data.includes(marker)).length;

// every letter goes to the site's own address, from the site's own address
function addressedToTheSite(letter: Letter) {
  expect(letter.from).toBe("<site@example.com>");
  expect(letter.rcpt).toEqual(["<owner@example.com>"]);
}

// a client of its own address: the limit counts by it (loopback is a proxy borgo trusts)
async function visitor(browser: Browser, address: string, javaScriptEnabled: boolean): Promise<Page> {
  const context = await browser.newContext({ javaScriptEnabled, extraHTTPHeaders: { "X-Forwarded-For": address } });
  return context.newPage();
}

async function fill(page: Page, values: { name: string; email: string; message: string }) {
  await page.fill('input[name="name"]', values.name);
  await page.fill('input[name="email"]', values.email);
  await page.fill('textarea[name="message"]', values.message);
}

const post = (request: APIRequestContext, address: string, body: Record<string, string>) =>
  request.post("/api/contact", { headers: { "X-Forwarded-For": address }, data: body });

test("with javascript the form is sent in place, and one letter reaches the site", async ({ browser }) => {
  const page = await visitor(browser, "203.0.113.10", true);
  const marker = unique();
  await page.goto("/contact");
  await hydrated(page);
  await page.evaluate(() => ((window as unknown as { __stayed: boolean }).__stayed = true));
  await fill(page, { name: "Ada Lovelace", email: "ada@example.com", message: `Hello ${marker}` });
  await page.click("form button");
  await expect(page.getByTestId("contact-sent")).toBeVisible();
  expect(new URL(page.url()).search).toBe("?sent=1");
  // a native submit would have torn the page down and the marker with it
  expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)).toBe(true);
  const letter = await letterWith(marker);
  addressedToTheSite(letter);
  expect(letter.data).toContain('Reply-To: "Ada Lovelace" <ada@example.com>');
  await page.context().close();
});

test("without javascript the same form posts, redirects and sends", async ({ browser }) => {
  const page = await visitor(browser, "203.0.113.11", false);
  const marker = unique();
  await page.goto("/contact");
  await fill(page, { name: "Grace", email: "grace@example.com", message: `Hi ${marker}` });
  await page.click("form button");
  await expect(page.getByTestId("contact-sent")).toBeVisible();
  expect(new URL(page.url()).search).toBe("?sent=1");
  addressedToTheSite(await letterWith(marker));
  await page.context().close();
});

test("a wrong field is said beside it, what was typed stays, and nothing is sent", async ({ browser }) => {
  for (const javaScriptEnabled of [false, true]) {
    const page = await visitor(browser, "203.0.113.12", javaScriptEnabled);
    const marker = unique();
    await page.goto("/contact");
    await fill(page, { name: "Ada", email: "not an address", message: `Hello ${marker}` });
    await page.locator('input[name="email"]').evaluate((input) => input.setAttribute("type", "text"));
    await page.click("form button");
    await expect(page.locator(".error")).toHaveText("an address we can answer, like name@example.com");
    await expect(page.locator('textarea[name="message"]')).toHaveValue(`Hello ${marker}`);
    await page.context().close();
    await new Promise((r) => setTimeout(r, 500));
    expect(sentOnce(marker)).toBe(0);
  }
});

test("the trap: a bot is thanked as a person is, and nothing is sent", async ({ browser, request }) => {
  const page = await visitor(browser, "203.0.113.13", false);
  const caught = unique();
  await page.goto("/contact");
  await fill(page, { name: "Bot", email: "bot@example.com", message: `Buy ${caught}` });
  await page.locator('input[name="website"]').fill("http://spam.example", { force: true });
  await page.click("form button");
  await expect(page.getByTestId("contact-sent")).toBeVisible();
  await page.context().close();
  // a letter sent after it has arrived: the queue claims oldest first, one at a time
  const after = unique();
  expect((await post(request, "203.0.113.14", { name: "A", email: "a@example.com", message: after, website: "", submission: crypto.randomUUID() })).status()).toBe(202);
  await letterWith(after);
  expect(sentOnce(caught)).toBe(0);
});

test("a form sent twice is one letter", async ({ request }) => {
  const marker = unique();
  const submission = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    const res = await post(request, "203.0.113.15", { name: "Twice", email: "t@example.com", message: marker, website: "", submission });
    expect(res.status()).toBe(202);
  }
  const after = unique();
  expect((await post(request, "203.0.113.15", { name: "A", email: "a@example.com", message: after, website: "", submission: crypto.randomUUID() })).status()).toBe(202);
  await letterWith(after);
  expect(sentOnce(marker)).toBe(1);
  expect((await letterWith(marker)).data).toContain(`Message-ID: <contact-${submission}@example.com>`);
});

test("a line break in the name is refused, never a header", async ({ request }) => {
  const marker = unique();
  const res = await post(request, "203.0.113.16", {
    name: "Eve\r\nBcc: victim@example.net",
    email: "eve@example.com",
    message: marker,
    website: "",
    submission: crypto.randomUUID(),
  });
  expect(res.status()).toBe(422);
  expect((await res.json()).fields.name).toBeTruthy();
  const after = unique();
  await post(request, "203.0.113.16", { name: "A", email: "a@example.com", message: after, website: "", submission: crypto.randomUUID() });
  await letterWith(after);
  expect(sentOnce(marker)).toBe(0);
  expect(letters.some((l) => l.rcpt.some((r) => r.includes("victim")) || /^Bcc:/im.test(l.data))).toBe(false);
});

test("past five messages an hour from one address the sixth is refused, and the page says so", async ({ request, browser }) => {
  // (an address of its own for each try: the five of an hour are spent)
  const address = `203.0.113.${100 + 10 * test.info().repeatEachIndex + test.info().retry}`;
  for (let i = 0; i < 5; i++) {
    const res = await post(request, address, { name: "L", email: "l@example.com", message: unique(), website: "", submission: crypto.randomUUID() });
    expect(res.status()).toBe(202);
  }
  const page = await visitor(browser, address, false);
  const marker = unique();
  await page.goto("/contact");
  await fill(page, { name: "Limited", email: "l@example.com", message: marker });
  await page.click("form button");
  await expect(page.getByTestId("contact-error")).toHaveText("Too many messages from your address: try again in an hour.");
  await expect(page.locator('textarea[name="message"]')).toHaveValue(marker);
  await page.context().close();
  // another address is not counted with it
  expect((await post(request, "203.0.113.18", { name: "A", email: "a@example.com", message: unique(), website: "", submission: crypto.randomUUID() })).status()).toBe(202);
});
