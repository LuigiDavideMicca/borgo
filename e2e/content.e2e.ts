import { expect, test } from "@playwright/test";

// examples/tasks/content.ts: a blog in two languages, rendered by the build
// and read by pages/[lang]/blog through `content`

test("the blog lists the posts of its language, newest first, and names its search index", async ({ request }) => {
  const html = await (await request.get("/en/blog")).text();
  const titles = [...html.matchAll(/<li><a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);
  expect(titles).toEqual([
    ["/en/blog/second", "A second post"],
    ["/en/blog/hello", "Hello from the blog"],
  ]);
  const search = html.match(/data-search="(\/assets\/search-blog-en-[a-z0-9]{8}\.json)"/)![1]!;
  const index = await request.get(search);
  expect(index.status()).toBe(200);
  expect(index.headers()["content-type"]).toContain("application/json");
  expect(index.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  const rows = (await index.json()) as { url: string; heading: string; id: string }[];
  expect(rows.find((r) => r.heading === "The end")).toMatchObject({ url: "/en/blog/second", id: "the-end" });
  expect(rows.every((r) => r.url.startsWith("/en/"))).toBe(true);
});

test("a post is the html the build wrote: anchors, coloured code, its picture, its links", async ({ request }) => {
  const res = await request.get("/en/blog/hello");
  expect(res.status()).toBe(200);
  const html = await res.text();
  expect(html).toContain("<h1>Hello from the blog</h1>");
  expect(html).toContain('<meta name="description" content="The first post, written in Markdown and rendered when the app is built." data-borgo-head>');
  expect(html).toContain('<a href="#links" data-depth="2">Links</a>');
  expect(html).toContain('<h2 id="code">Code<a class="anchor" href="#code"');
  expect(html).toContain('<figcaption>content.ts</figcaption><pre class="code" data-lang="ts"><code class="hljs language-ts"><span class="hljs-keyword">export</span>');
  // the link to a file is the address of its entry, in this language and the other
  expect(html).toContain('<a href="/en/blog/second#the-end">last part</a>');
  expect(html).toContain('<a href="/it/blog/hello">in Italian</a>');
  // raw html is text unless the collection asks for it
  expect(html).toContain("&lt;details&gt;&lt;summary&gt;Raw HTML");
  expect(html).not.toContain("<details>");
  // the image beside the Markdown, in the sizes the image build made
  const picture = html.match(/<picture>.*?<\/picture>/)![0];
  expect(picture).toContain('<source type="image/avif" srcset="/assets/mark-64-');
  expect(picture).toContain('alt="The borgo mark" loading="lazy" decoding="async" width="256" height="256"');
  for (const url of new Set([...picture.matchAll(/\/assets\/mark-\d+-[a-z0-9]{8}\.(avif|webp|png)/g)].map((m) => m[0]))) {
    expect((await request.get(url)).status(), url).toBe(200);
  }
});

test("a translation is its own page, and a slug with no entry in a language is a 404", async ({ request }) => {
  const it = await (await request.get("/it/blog/hello")).text();
  expect(it).toContain("<h1>Ciao dal blog</h1>");
  expect(it).toContain('<a href="/en/blog/hello">in inglese</a>');
  expect(it).toContain('<html lang="it">');
  expect((await request.get("/it/blog/second")).status()).toBe(404);
  expect((await request.get("/en/blog/nope")).status()).toBe(404);
  // the head of a post names the languages it is written in: an alternate
  // for a translation that does not exist sends a crawler to a 404
  expect(it).toContain('<link rel="alternate" hreflang="en" href="https://example.com/en/blog/hello"');
  const second = await (await request.get("/en/blog/second")).text();
  expect(second).toContain('hreflang="en" href="https://example.com/en/blog/second"');
  expect(second).not.toContain("/it/blog/second");
});

test("the sitemap lists the posts in their languages, and the feed carries them", async ({ request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).toContain("<loc>https://example.com/en/blog/hello</loc>");
  expect(sitemap).toContain('<xhtml:link rel="alternate" hreflang="it" href="https://example.com/it/blog/hello"/>');
  expect(sitemap).toContain("<loc>https://example.com/en/blog/second</loc>");
  expect(sitemap).not.toContain("https://example.com/it/blog/second");
  const feed = await request.get("/en/blog/feed.xml");
  expect(feed.headers()["content-type"]).toBe("application/atom+xml; charset=utf-8");
  const xml = await feed.text();
  expect([...xml.matchAll(/<entry><title>([^<]+)<\/title>/g)].map((m) => m[1])).toEqual(["A second post", "Hello from the blog"]);
});

test("the post's page carries no script of the content: what the build wrote stays on the server", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (req) => {
    if (req.resourceType() === "script") scripts.push(req.url());
  });
  await page.goto("/en/blog/hello");
  await expect(page.locator("h1")).toHaveText("Hello from the blog");
  for (const url of scripts) {
    const body = await (await page.request.get(url)).text();
    expect(body, url).not.toContain("$borgoDate");
    expect(body, url).not.toContain("Hello from the blog");
  }
});
