import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSiteFiles } from "../src/export";
import { changedUrls, indexNow, parseIndexNowArgv, readLiveSitemap, STATE_FILE, submit } from "../src/indexnow";
import { refuseSiteFileConflicts, siteFileRoutes, siteFilePaths } from "../src/metadata-routes";
import { defineFeeds } from "../src/feeds";
import { defineSitemap } from "../src/sitemap";
import { timedCall } from "./patience";

const KEY = "0123456789abcdef0123456789abcdef";
const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };
const routes = [{ pattern: "/" }, { pattern: "/blog/:slug" }];
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "borgo-indexnow-"));
  dirs.push(d);
  return d;
};

describe("the key", () => {
  test.each([
    [{ key: "short" }, "is 8 to 128 letters, digits and dashes"],
    [{ key: "../../etc/passwd" }, "is 8 to 128 letters, digits and dashes"],
    [{ key: `${KEY}.txt` }, "is 8 to 128 letters, digits and dashes"],
    [{ key: KEY, location: "/x" }, "indexNow is { key }"],
    ["key", "indexNow is { key }"],
  ])("%o is refused where sitemap.ts is written", (indexNow, message) => {
    expect(() => defineSitemap({ origin: "https://example.com", indexNow: indexNow as never })).toThrow(message);
  });

  test("served at /<key>.txt as the key itself, cached until the next build, only when it is declared", async () => {
    const sitemap = defineSitemap({ origin: "https://example.com", indexNow: { key: KEY } });
    const files = { routes, sitemap };
    expect(siteFilePaths(files)).toContain(`/${KEY}.txt`);
    expect(siteFileRoutes(files).policies).toContainEqual({ pattern: `/${KEY}.txt`, module: { revalidate: "manual" } });
    const res = await siteFileRoutes(files).match(`/${KEY}.txt`)!(context);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe(KEY);
    expect(siteFileRoutes({ routes, sitemap: defineSitemap({ origin: "https://example.com" }) }).match(`/${KEY}.txt`)).toBeNull();
  });

  test("a file of public/, a page or a feed at its address fails the build", () => {
    const sitemap = defineSitemap({ origin: "https://example.com", indexNow: { key: KEY } });
    expect(() => refuseSiteFileConflicts({ routes, sitemap }, (p) => p === `/${KEY}.txt`, () => false)).toThrow(/sitemap.ts: public\/.* is a file too/);
    expect(() => refuseSiteFileConflicts({ routes: [...routes, { pattern: `/${KEY}.txt` }], sitemap }, () => false, () => false)).toThrow(/also the address of a page/);
    const feeds = defineFeeds({ origin: "https://example.com", feeds: [{ path: `/${KEY}.txt`, title: "x", items: () => [] }] });
    expect(() => refuseSiteFileConflicts({ routes, sitemap, feeds }, () => false, () => false)).toThrow(/is the address of a feed and of sitemap.ts/);
  });

  test("borgo export writes the key file", async () => {
    const dir = scratch();
    const { written } = await writeSiteFiles(dir, { routes, sitemap: defineSitemap({ origin: "https://example.com", indexNow: { key: KEY } }) }, context, new Set(["/"]), () => null);
    expect(written.map((w) => w.note)).toContain("the IndexNow key of sitemap.ts");
    expect(readFileSync(join(dir, `${KEY}.txt`), "utf8")).toBe(KEY);
  });
});

describe("borgo indexnow", () => {
  test.each([
    [[], { all: false, dryRun: false, endpoint: "https://api.indexnow.org/indexnow" }],
    [["--all", "--dry-run"], { all: true, dryRun: true }],
    [["--endpoint", "https://www.bing.com/indexnow"], { endpoint: "https://www.bing.com/indexnow" }],
  ])("%o is read", (argv, wanted) => {
    expect(parseIndexNowArgv(argv)).toMatchObject({ ok: true, ...wanted });
  });

  test.each([
    [["--endpoint", "http://api.indexnow.org/indexnow"], "is an https address"],
    [["--endpoint"], "needs an address"],
    [["--since", "2026"], "unknown option"],
    [["now"], "unexpected argument"],
  ])("%o is refused", (argv, message) => {
    const parsed = parseIndexNowArgv(argv);
    expect(parsed.ok).toBe(false);
    expect((parsed as { reason: string }).reason).toContain(message);
  });

  test("what changed: never sent, or a lastmod that moved; everything with --all", () => {
    const listed = [{ loc: "https://example.com/" }, { loc: "https://example.com/a", lastmod: "2026-12-08" }, { loc: "https://example.com/b", lastmod: "2026-12-01" }];
    const state = { origin: "https://example.com", submitted: { "https://example.com/": "", "https://example.com/a": "2026-12-01", "https://example.com/b": "2026-12-01" } };
    expect(changedUrls(listed, state, false).map((u) => u.loc)).toEqual(["https://example.com/a"]);
    expect(changedUrls(listed, state, true)).toHaveLength(3);
  });

  test("batched at the size given, each POST in IndexNow's shape", async () => {
    const bodies: unknown[] = [];
    const fake = async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.indexnow.org/indexnow");
      bodies.push(JSON.parse(String(init!.body)));
      return new Response(null, { status: 202 });
    };
    const urls = Array.from({ length: 5 }, (_, i) => `https://example.com/p${i}`);
    const result = await submit({ endpoint: "https://api.indexnow.org/indexnow", origin: "https://example.com", key: KEY, urls, batch: 2 }, fake);
    expect(result).toEqual({ batches: 3, sent: 5, statuses: [202, 202, 202] });
    expect(bodies[0]).toEqual({ host: "example.com", key: KEY, keyLocation: `https://example.com/${KEY}.txt`, urlList: urls.slice(0, 2) });
    expect((bodies[2] as { urlList: string[] }).urlList).toEqual(urls.slice(4));
  });

  test("a refused batch stops the rest and says why", async () => {
    let calls = 0;
    const fake = async () => (++calls === 2 ? new Response("bad", { status: 422 }) : new Response(null, { status: 200 }));
    const urls = Array.from({ length: 5 }, (_, i) => `https://example.com/p${i}`);
    await expect(submit({ endpoint: "https://e.example/indexnow", origin: "https://example.com", key: KEY, urls, batch: 2 }, fake)).rejects.toThrow(/answered 422 to a batch of 2: bad - an address is not of the origin/);
    expect(calls).toBe(2);
  });

  describe("against a site", () => {
    // the site, on loopback: its sitemap an index of two parts, and its key
    const hits: string[] = [];
    let served = KEY;
    const server: ReturnType<typeof Bun.serve> = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req): Response {
        const { pathname } = new URL(req.url);
        hits.push(pathname);
        const origin: string = `http://127.0.0.1:${server.port}`;
        if (pathname === `/${KEY}.txt`) return new Response(served);
        if (pathname === "/sitemap.xml") {
          return new Response(
            `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${origin}/sitemaps/1.xml</loc></sitemap><sitemap><loc>${origin}/sitemaps/2.xml</loc></sitemap></sitemapindex>`,
          );
        }
        if (pathname === "/sitemaps/1.xml") {
          return new Response(`<urlset><url><loc>${origin}/</loc></url><url><loc>${origin}/blog/a?x=1&amp;y=2</loc><lastmod>2026-12-08</lastmod></url><url><loc>https://elsewhere.example/</loc></url></urlset>`);
        }
        if (pathname === "/sitemaps/2.xml") return new Response(`<urlset><url><loc>${origin}/blog/b</loc></url></urlset>`);
        return new Response("no", { status: 404 });
      },
    });
    afterAll(() => server.stop(true));
    const origin = () => `http://127.0.0.1:${server.port}`;

    test("the live sitemap is read, its parts followed, only addresses of the origin kept and unescaped", async () => {
      const listed = await readLiveSitemap(origin());
      expect(listed).toEqual([{ loc: `${origin()}/` }, { loc: `${origin()}/blog/a?x=1&y=2`, lastmod: "2026-12-08" }, { loc: `${origin()}/blog/b` }]);
    });

    test("a part of another origin is refused, and a redirect is not followed", async () => {
      const elsewhere = async (url: string) =>
        url.endsWith("/sitemap.xml")
          ? new Response(`<sitemapindex><sitemap><loc>https://evil.example/s.xml</loc></sitemap></sitemapindex>`)
          : new Response("", { status: 404 });
      await expect(readLiveSitemap("https://example.com", elsewhere)).rejects.toThrow(/names https:\/\/evil.example\/s.xml, which is not of https:\/\/example.com/);
      const moved = async () => new Response(null, { status: 301, headers: { Location: "https://evil.example/" } });
      await expect(readLiveSitemap("https://example.com", moved)).rejects.toThrow(/answered 301 \(a redirect/);
    });

    const run = async (argv: string[], root: string) => {
      const lines: string[] = [];
      const posts: Array<{ urlList: string[] }> = [];
      const fetcher = async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          return new Response(null, { status: 200 });
        }
        return fetch(url, init);
      };
      const code = await indexNow(argv, { root, fetcher, log: (l) => lines.push(l), read: async () => ({ origin: origin(), key: KEY }), batch: 2 });
      return { code, lines: lines.join("\n"), posts };
    };

    test("--dry-run sends nothing and remembers nothing", async () => {
      const root = scratch();
      const { code, lines, posts } = await run(["--dry-run"], root);
      expect(code).toBe(0);
      expect(posts).toEqual([]);
      expect(lines).toContain("3 addresses in");
      expect(lines).toContain("--dry-run: nothing sent");
      expect(existsSync(join(root, STATE_FILE))).toBe(false);
    });

    test("sends what changed, in batches, remembers it, and sends nothing the second time but with --all", async () => {
      const root = scratch();
      const first = await run([], root);
      expect(first.code).toBe(0);
      expect(first.posts.map((p) => p.urlList.length)).toEqual([2, 1]);
      expect(JSON.parse(readFileSync(join(root, STATE_FILE), "utf8")).submitted[`${origin()}/blog/a?x=1&y=2`]).toBe("2026-12-08");
      const second = await run([], root);
      expect(second.posts).toEqual([]);
      expect(second.lines).toContain("0 new or changed");
      const all = await run(["--all"], root);
      expect(all.posts.flatMap((p) => p.urlList)).toHaveLength(3);
    });

    test("a key the site does not serve is refused before anything is sent", async () => {
      served = "another-key-entirely";
      try {
        const { code, lines, posts } = await run([], scratch());
        expect(code).toBe(1);
        expect(posts).toEqual([]);
        expect(lines).toContain("does not answer the key");
      } finally {
        served = KEY;
      }
    });

    test("no key in sitemap.ts is a refusal that says where it goes", async () => {
      const lines: string[] = [];
      const code = await indexNow([], { root: scratch(), log: (l) => lines.push(l), read: async () => ({ origin: origin(), key: null }), fetcher: async () => new Response("") });
      expect(code).toBe(1);
      expect(lines.join("\n")).toContain("add indexNow: { key } to defineSitemap");
    });
  });
});

describe("reading what the network sends", () => {
  test("many openers without a closer are read in linear time", async () => {
    const { blocks } = await import("../src/indexnow");
    const hostile = "<url>".repeat(200_000);
    const { said, took } = await timedCall(500, "../src/indexnow", "blocks", hostile, "url");
    expect(said).toEqual([]);
    expect(took).toBeLessThan(500);
    expect(blocks("<url><loc>a</loc></url><urlset><url x='1'><loc>b</loc></url>", "url")).toEqual(["<loc>a</loc>", "<loc>b</loc>"]);
    expect(blocks("<urls>x</urls>", "url")).toEqual([]);
  });

  test("a character reference past unicode is U+FFFD, not a RangeError", async () => {
    const { unescapeXml } = await import("../src/indexnow");
    const bad = String.fromCharCode(0xfffd);
    expect(unescapeXml("a&#x110000;b")).toBe(`a${bad}b`);
    expect(unescapeXml("&#99999999;")).toBe(bad);
    expect(unescapeXml("&#xD800;")).toBe(bad);
    expect(unescapeXml("&#x41;&amp;&#66;")).toBe("A&B");
  });

  test("a body over the limit is refused by its declared length, or as it streams past", async () => {
    const { readLimited } = await import("../src/indexnow");
    await expect(readLimited(new Response("x".repeat(10), { headers: { "Content-Length": "10" } }), 5, "it")).rejects.toThrow("it is over 5 bytes");
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(1024));
      },
    });
    await expect(readLimited(new Response(endless), 4096, "stream")).rejects.toThrow("stream is over 4096 bytes");
    expect(pulled).toBeLessThan(10);
    expect(new TextDecoder().decode(await readLimited(new Response("small"), 5, "ok"))).toBe("small");
  });

  test("every request carries a deadline: a host that never answers stops the command", async () => {
    const hung = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const started = performance.now();
      await expect(readLiveSitemap(`http://127.0.0.1:${hung.port}`, fetch, 200)).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      hung.stop(true);
    }
    const signals: Array<AbortSignal | null | undefined> = [];
    await submit({ endpoint: "https://e.example/indexnow", origin: "https://example.com", key: KEY, urls: ["https://example.com/"], timeout: 50 }, async (_url, init) => {
      signals.push(init?.signal);
      return new Response(null, { status: 200 });
    });
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });
});

describe("the origin borgo indexnow sends under", () => {
  test("the sitemap's chain: sitemap.ts, then i18n.ts, then BORGO_ORIGIN of the shell", async () => {
    const { indexNow } = await import("../src/indexnow");
    const dir = scratch();
    await Bun.write(join(dir, "sitemap.ts"), `export const sitemap = { indexNow: { key: "${KEY}" } };`);
    const saved = process.env.BORGO_ORIGIN;
    const seen: string[] = [];
    const fetcher = async (url: string) => {
      seen.push(url);
      return new Response("not found", { status: 404 });
    };
    try {
      process.env.BORGO_ORIGIN = "https://hosted.example";
      const lines: string[] = [];
      expect(await indexNow(["--dry-run"], { root: dir, fetcher, log: (l) => lines.push(l) })).toBe(1);
      expect(seen[0]).toBe(`https://hosted.example/${KEY}.txt`);
      delete process.env.BORGO_ORIGIN;
      const none: string[] = [];
      expect(await indexNow([], { root: dir, fetcher, log: (l) => none.push(l) })).toBe(1);
      expect(none.join(" ")).toContain("or BORGO_ORIGIN in this shell");
    } finally {
      if (saved === undefined) delete process.env.BORGO_ORIGIN;
      else process.env.BORGO_ORIGIN = saved;
    }
  });
});
