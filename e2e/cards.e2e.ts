import { expect, test, type APIRequestContext } from "@playwright/test";
import http from "node:http";

// the cards of examples/tasks - pages/tasks/[id].tsx, pages/[lang]/guide/[...slug].tsx
// and the guarded pages/account.tsx - through the go front of the production build

const metas = (html: string) =>
  Object.fromEntries([...html.matchAll(/<meta (property|name)="((?:og|twitter):image[^"]*|twitter:card)" content="([^"]*)"/g)].map((m) => [m[2], m[3]]));

const png = (body: Buffer) => {
  expect(body.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
};

// a raw request, so the Host header is the one written here
const raw = (baseURL: string, path: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const url = new URL(path, baseURL);
    const req = http.get({ host: url.hostname, port: url.port, path: url.pathname + url.search, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
  });

const createTask = async (request: APIRequestContext, title: string) => {
  const res = await request.post("/api/tasks", { data: { title, body: "" } });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { task: { ID: number } }).task.ID;
};

test("a task's page names its card under i18n.ts's origin, and the card is a png of 1200 by 630", async ({ request, baseURL }) => {
  const id = await createTask(request, `card <probe> & "quotes" ${Date.now()}`);
  try {
    const html = await (await request.get(`/tasks/${id}`)).text();
    const url = `https://example.com/og/tasks/${id}.png`;
    expect(metas(html)).toEqual({
      "og:image": url,
      "og:image:type": "image/png",
      "og:image:width": "1200",
      "og:image:height": "630",
      "og:image:alt": expect.stringMatching(/^The task card &lt;probe&gt; &amp; &quot;quotes&quot; \d+$/),
      "twitter:card": "summary_large_image",
      "twitter:image": url,
      "twitter:image:alt": expect.stringContaining("The task card &lt;probe&gt;"),
    });
    const forgeries: Array<Record<string, string>> = [{ Host: "evil.example" }, { Host: "evil.example", "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "http" }, { Forwarded: "host=evil.example" }];
    for (const headers of forgeries) {
      const forged = await raw(baseURL!, `/tasks/${id}`, headers);
      expect(forged.status, JSON.stringify(headers)).toBe(200);
      expect(metas(forged.body)["og:image"], JSON.stringify(headers)).toBe(url);
      expect(forged.body).not.toContain("evil.example");
    }

    const first = await request.get(`/og/tasks/${id}.png`);
    expect(first.status()).toBe(200);
    expect(first.headers()["content-type"]).toBe("image/png");
    expect(first.headers()["x-content-type-options"]).toBe("nosniff");
    expect(png(await first.body())).toEqual({ width: 1200, height: 630 });
    const head = await request.head(`/og/tasks/${id}.png`);
    expect(head.status()).toBe(200);
    expect(head.headers()["content-type"]).toBe("image/png");
  } finally {
    await request.delete(`/api/tasks/${id}`);
  }
});

test("a card is drawn as nobody: a signed-in visitor gets the copy everyone gets", async ({ request }) => {
  const id = await createTask(request, `nobody ${Date.now()}`);
  try {
    const plain = await (await request.get(`/og/tasks/${id}.png`)).body();
    const cookied = await request.get(`/og/tasks/${id}.png`, { headers: { Cookie: "borgo_session=forged; borgo_csrf=x" } });
    expect(cookied.status()).toBe(200);
    expect(cookied.headers()["set-cookie"]).toBeUndefined();
    expect((await cookied.body()).equals(plain)).toBe(true);
  } finally {
    await request.delete(`/api/tasks/${id}`);
  }
});

test("each language has its card at its own address, drawn in it", async ({ request }) => {
  const en = metas(await (await request.get("/en/guide/start")).text());
  const it = metas(await (await request.get("/it/guida/start")).text());
  expect(en["og:image"]).toBe("https://example.com/og/en/guide/start.png");
  expect(it["og:image"]).toBe("https://example.com/og/it/guida/start.png");
  expect(en["og:image:alt"]).toBe("Guide (en): start");
  expect(it["og:image:alt"]).toBe("Guida (it): start");
  const enPng = await (await request.get("/og/en/guide/start.png")).body();
  // the guide's cards are dropped by no tag: a task card's copy would be, by any spec writing a task meanwhile
  const again = await request.get("/og/en/guide/start.png");
  expect(again.headers()["x-borgo-cache"]).toBe("hit");
  expect((await again.body()).equals(enPng)).toBe(true);
  const itPng = await (await request.get("/og/it/guida/start.png")).body();
  expect(png(enPng)).toEqual({ width: 1200, height: 630 });
  expect(png(itPng)).toEqual({ width: 1200, height: 630 });
  expect(enPng.equals(itPng)).toBe(false);
});

test("no card for a guarded page, a page without one, an address of nothing, or a query", async ({ request, baseURL }) => {
  const account = await request.get("/account", { maxRedirects: 0 });
  expect(account.status()).toBe(303);
  for (const path of ["/og/account.png", "/og/about.png", "/og/tasks/999999999.png", "/og/en/guide/start.png?v=2", "/og/.png", "/og/tasks/1.jpg", "/og/nothing/here.png"]) {
    const res = await raw(baseURL!, path, {});
    expect(res.status, path).toBe(404);
    expect(res.body, path).not.toContain("secret");
  }
  expect((await request.post("/og/en/guide/start.png", { data: "" })).status()).toBe(405);
});

test("a card's text is the data's, as text, and too much of it is refused rather than drawn", async ({ request, baseURL }) => {
  const id = await createTask(request, "x".repeat(10_001));
  try {
    const res = await raw(baseURL!, `/og/tasks/${id}.png`, {});
    expect(res.status).toBe(500);
    // and the page itself is untouched by its card's refusal
    expect((await request.get(`/tasks/${id}`)).status()).toBe(200);
  } finally {
    await request.delete(`/api/tasks/${id}`);
  }
});

test("pages are answered while cards are drawn: the drawing has a thread of its own", async ({ request }) => {
  // the slowest text a card may hold: a script the font does not cover, at the limit
  const slow = String.fromCharCode(0x915, 0x94d).repeat(990);
  const ids = await Promise.all(Array.from({ length: 6 }, (_, i) => createTask(request, `${i}${slow}`)));
  try {
    let drawing = true, pages = 0;
    const cards = Promise.all(ids.map((id) => request.get(`/og/tasks/${id}.png`))).finally(() => (drawing = false));
    while (drawing) {
      expect((await request.get("/about")).status()).toBe(200);
      if (drawing) pages++;
    }
    const drawn = await cards;
    expect(drawn.map((r) => r.status())).toEqual(ids.map(() => 200));
    // six of them take well over a second together. Pages that waited behind them would come one between two cards at
    // the most, whatever the machine; these come as they are asked for
    expect(pages).toBeGreaterThan(2 * ids.length);
  } finally {
    await Promise.all(ids.map((id) => request.delete(`/api/tasks/${id}`)));
  }
});
