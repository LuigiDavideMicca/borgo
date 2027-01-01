import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardPagePath, cardPath, cardPatterns, checkCard, defineCard, withCardMetas, type Card } from "../src/card";
import { CARD_LIMITS, CARD_QUEUE, CardBusy, CardRefused, drawCard, imageDimensions, plainCard, publicPathRefusal, rendererPaths, setCardLoadDelay, setCardTimeout } from "../src/card-render";
import { answerCard, cardRoutes, type CardWiring } from "../src/card-routes";
import { defineFont } from "../src/fonts";
import { defineI18n } from "../src/i18n";
import { compareRoutes, filePathToPattern, LAYOUT_DATA, type Route } from "../src/router";
import { createTranslator } from "../src/messages";

const ch = (code: number) => String.fromCharCode(code);
const BACKSLASH = ch(92);
// satori and resvg are the example app's: a card draws with what the app installed
const APP = join(import.meta.dir, "../../../examples/tasks");

const tmp = mkdtempSync(join(tmpdir(), "borgo-card-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const publicDir = join(tmp, "public");
mkdirSync(join(publicDir, "img"), { recursive: true });
mkdirSync(join(publicDir, ".private"), { recursive: true });
const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
writeFileSync(join(publicDir, "img/dot.png"), PNG_1x1);
writeFileSync(join(publicDir, ".private/dot.png"), PNG_1x1);
writeFileSync(join(publicDir, "logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`);
writeFileSync(join(tmp, "secret.png"), PNG_1x1);

// a png that says it is huge: its header alone, which is all the check reads
const bomb = (width: number, height: number) => {
  const b = Buffer.from(PNG_1x1);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
};

const el = (type: unknown, props: Record<string, unknown> = {}, ...children: unknown[]): never =>
  ({ type, props: children.length ? { ...props, children: children.length === 1 ? children[0] : children } : props }) as never;
const plain = (node: unknown) => plainCard(node, { publicDir });
const refused = (node: unknown, message: RegExp) => expect(() => plain(node)).toThrow(message);
const dataPng = `data:image/png;base64,${PNG_1x1.toString("base64")}`;

describe("addresses", () => {
  test("a card lives under /og at its page's path, and back", () => {
    for (const page of ["/", "/about", "/blog/hello", "/en/guide/a/b", "/blog/citt%C3%A0", "/files/a.png"]) {
      expect(cardPagePath(cardPath(page))).toBe(page);
    }
    expect(cardPath("/")).toBe("/og.png");
    expect(cardPath("/blog/hello")).toBe("/og/blog/hello.png");
  });

  test("an address that names no page is not a card's", () => {
    for (const path of ["/og", "/og/", "/og/.png", "/og//x.png", "/og/blog/.png", "/og/x.jpg", "/ogx.png", "/og.png/x", "/other/x.png"]) {
      expect(cardPagePath(path), path).toBeNull();
    }
  });

  test("the front's policy patterns cover every card of a page and nothing of another", () => {
    expect(cardPatterns("/")).toEqual(["/og.png"]);
    expect(cardPatterns("/about")).toEqual(["/og/about.png"]);
    expect(cardPatterns("/blog/:slug")).toEqual(["/og/blog/:slug"]);
    expect(cardPatterns("/docs/:rest+")).toEqual(["/og/docs/:rest+"]);
    expect(cardPatterns("/docs/:rest*")).toEqual(["/og/docs/:rest+", "/og/docs.png"]);
    expect(cardPatterns("/:rest*")).toEqual(["/og/:rest+", "/og.png"]);
  });
});

describe("defineCard", () => {
  const render = () => el("div");
  test("the shape is checked where the card is written", () => {
    expect(() => defineCard({ render, alt: "x" })).not.toThrow();
    const bad: Array<[unknown, RegExp]> = [
      [{ alt: "x" }, /render is a function/],
      [{ render, alt: " " }, /alt says what the card shows/],
      [{ render }, /alt says what the card shows/],
      [{ render, alt: "x", size: { width: 0, height: 630 } }, /size is/],
      [{ render, alt: "x", size: { width: 4097, height: 630 } }, /size is/],
      [{ render, alt: "x", size: { width: 1200.5, height: 630 } }, /size is/],
      [{ render, alt: "x", fonts: ["Inter"] }, /fonts is a list of families of fonts.ts/],
      [{ render, alt: "x", origin: "https://example.com/blog" }, /origin .* scheme and a host only/],
      [{ render, alt: "x", origin: "example.com" }, /origin .* not a url/],
      [{ render, alt: "x", revalidate: -1 }, /revalidate must be/],
      [{ render, alt: "x", revalidate: 60, tags: [""] }, /tags must be/],
    ];
    for (const [card, message] of bad) expect(() => checkCard(card), JSON.stringify(card)).toThrow(message);
  });
});

describe("metas", () => {
  const url = "https://example.com/og/blog/hello.png";
  test("og:image and its facts, and the twitter card, under the url given", () => {
    const head = withCardMetas({ title: "Hello", meta: [{ name: "description", content: "d" }] }, url, { width: 1200, height: 630 }, "A post");
    expect(head.meta).toEqual([
      { name: "description", content: "d" },
      { property: "og:image", content: url },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "A post" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: url },
      { name: "twitter:image:alt", content: "A post" },
    ]);
  });

  test("the page's own og:image wins, whole, and its own twitter card is kept", () => {
    const own = { meta: [{ property: "OG:IMAGE", content: "https://cdn.example/x.png" }] };
    expect(withCardMetas(own, url, { width: 1, height: 1 }, "a")).toBe(own);
    const twitter = withCardMetas({ meta: [{ name: "twitter:card", content: "summary" }] }, url, { width: 1, height: 1 }, "a");
    expect(twitter.meta!.filter((m) => m.name === "twitter:card")).toEqual([{ name: "twitter:card", content: "summary" }]);
  });
});

// --- the routes -------------------------------------------------------------------

const card = (more: Partial<Card> = {}): Card => defineCard({ render: () => el("div"), alt: "a card", ...more });
const route = (file: string, module: Record<string, unknown>, extra: Partial<Route> = {}): Route =>
  ({ pattern: filePathToPattern(file), file, module: { default: () => null, ...module }, layouts: [], ...extra }) as Route;

const wiring = (routes: Route[], more: Partial<CardWiring> = {}): CardWiring & { lines: string[] } => {
  const lines: string[] = [];
  return {
    routes: routes.sort((a, b) => compareRoutes(a.pattern, b.pattern)),
    routeGuard: () => null,
    pathGuard: () => false,
    isPublicFile: () => false,
    publicDirHolds: () => false,
    warn: (line) => lines.push(line),
    lines,
    ...more,
  };
};
const ctx = { t: createTranslator("en", {}) };

describe("cardRoutes", () => {
  test("the origin is the card's, then i18n.ts's, then sitemap.ts's, and there must be one", () => {
    const i18n = defineI18n({ languages: ["en"], defaultLanguage: "en", origin: "https://i18n.example" });
    const page = route("blog/[slug].tsx", { card: card() });
    const at = (w: CardWiring) => cardRoutes(w).head(w.routes[0]!, "/blog/x", {}, {}, ctx, { slug: "x" }).meta![0]!.content;
    expect(at(wiring([route("blog/[slug].tsx", { card: card({ origin: "https://own.example" }) })], { i18n }))).toBe("https://own.example/og/blog/x.png");
    expect(at(wiring([page], { i18n, sitemap: { origin: "https://sitemap.example" } }))).toBe("https://i18n.example/og/blog/x.png");
    expect(at(wiring([page], { sitemap: { origin: "https://sitemap.example" } }))).toBe("https://sitemap.example/og/blog/x.png");
    expect(() => cardRoutes(wiring([page]))).toThrow(/pages\/blog\/\[slug\]\.tsx: card: a card is named by an absolute address/);
    expect(() => cardRoutes(wiring([page]))).toThrow(/or BORGO_ORIGIN where the app runs/);
  });

  test("BORGO_ORIGIN is the origin of last resort: after the card's, i18n.ts's and sitemap.ts's", () => {
    const i18n = defineI18n({ languages: ["en"], defaultLanguage: "en", origin: "https://i18n.example" });
    const page = route("blog/[slug].tsx", { card: card() });
    const at = (w: CardWiring) => cardRoutes(w).head(w.routes[0]!, "/blog/x", {}, {}, ctx, { slug: "x" }).meta![0]!.content;
    const origin = "https://piazza.example";
    expect(at(wiring([page], { origin }))).toBe("https://piazza.example/og/blog/x.png");
    expect(at(wiring([page], { origin, sitemap: { origin: "https://sitemap.example" } }))).toBe("https://sitemap.example/og/blog/x.png");
    expect(at(wiring([page], { origin, i18n }))).toBe("https://i18n.example/og/blog/x.png");
    // and the card is drawn for that origin, whatever Host the request named
    const found = cardRoutes(wiring([page], { origin })).resolve("/og/blog/x.png", "");
    expect(found && "origin" in found ? found.origin : null).toBe("https://piazza.example");
  });

  test("a card that is not defineCard's refuses the boot, naming the page", () => {
    expect(() => cardRoutes(wiring([route("a.tsx", { card: { render: () => null, alt: "x" } })]))).toThrow(/pages\/a\.tsx: card is made with defineCard/);
  });

  const origin = "https://example.com";
  test("a guarded page has no card: no meta, no answer, and one line at boot", () => {
    const account = route("account.tsx", { card: card({ origin }) });
    const w = wiring([account], { routeGuard: (p) => (p === "/account" ? "middleware.ts guards it" : null) });
    const cards = cardRoutes(w);
    expect(cards.any).toBe(false);
    expect(cards.head(account, "/account", {}, {}, ctx, {})).toEqual({});
    expect(cards.resolve("/og/account.png", "")).toBeNull();
    expect(w.lines).toEqual([expect.stringContaining("pages/account.tsx has a card and middleware.ts guards it")]);
  });

  // (2.0) a guard is a guard: the card is drawn from an anonymous run and kept
  // for everybody, so a page behind `export const guard` has none either
  test("a page behind a guard export - its own, or a layout's - has no card", () => {
    const guard = () => new Response(null, { status: 303, headers: { Location: "/login" } });
    const own = route("account.tsx", { card: card({ origin }), guard });
    const under = route("team/index.tsx", { card: card({ origin }) }, { layouts: [{ default: () => null, guard }] as never });
    const open = route("about.tsx", { card: card({ origin }) });
    const w = wiring([own, under, open]);
    const cards = cardRoutes(w);
    for (const [one, path] of [[own, "/account"], [under, "/team"]] as const) {
      expect(cards.head(one, path, {}, {}, ctx, {})).toEqual({});
      expect(cards.resolve(`/og${path}.png`, "")).toEqual({ missing: "the page here has no card" });
    }
    expect(cards.head(open, "/about", {}, {}, ctx, {}).meta).toHaveLength(8);
    expect(w.lines).toEqual([
      expect.stringContaining("pages/account.tsx has a card and a guard export covers it"),
      expect.stringContaining("pages/team/index.tsx has a card and a guard export covers it"),
    ]);
    // a layout's card is a default: the guarded pages under it have none, and nothing is said
    const quiet = wiring([route("in/index.tsx", {}, { layouts: [{ default: () => null, guard, card: card({ origin }) }] as never })]);
    expect(cardRoutes(quiet).any).toBe(false);
    expect(quiet.lines).toEqual([]);
  });

  test("a page path api/middleware.go covers has no card, while its siblings do", () => {
    const post = route("blog/[slug].tsx", { card: card({ origin }) });
    const cards = cardRoutes(wiring([post], { pathGuard: (p) => p === "/blog/private" }));
    expect(cards.head(post, "/blog/private", {}, {}, ctx, { slug: "private" })).toEqual({});
    expect(cards.resolve("/og/blog/private.png", "")).toEqual({ missing: expect.stringContaining("api/middleware.go") });
    expect(cards.head(post, "/blog/open", {}, {}, ctx, { slug: "open" }).meta).toHaveLength(8);
    expect(cards.resolve("/og/blog/open.png", "")).toMatchObject({ path: "/blog/open", params: { slug: "open" } });
  });

  test("the meta names the address the document was asked at, under the origin, never the request's host", () => {
    const post = route("blog/[slug].tsx", { card: card({ origin }) });
    const cards = cardRoutes(wiring([post]));
    expect(cards.head(post, "/blog/città/", {}, {}, ctx, { slug: "città" }).meta![0]!.content).toBe("https://example.com/og/blog/citt%C3%A0.png");
  });

  test("a document rendered at another page's address names no card: middleware.ts rewrote it there", () => {
    const steps = route("steps.tsx", { card: card({ origin }) });
    const walk = route("walk.tsx", {});
    const cards = cardRoutes(wiring([steps, walk]));
    expect(cards.head(steps, "/walk", {}, {}, ctx, {})).toEqual({});
    expect(cards.head(steps, "/steps", {}, {}, ctx, {}).meta).toHaveLength(8);
  });

  test("an alt that throws or says nothing leaves the document without a card, said once", () => {
    const page = route("a.tsx", { card: card({ origin, alt: (p: { title?: string }) => p.title ?? "" }) });
    const w = wiring([page]);
    const cards = cardRoutes(w);
    expect(cards.head(page, "/a", { title: "t" }, {}, ctx, {})).toEqual({ title: "t" });
    cards.head(page, "/a", {}, {}, ctx, {});
    expect(w.lines).toEqual([expect.stringContaining("pages/a.tsx: its card is named by no document - alt returned no text")]);
    expect(cards.head(page, "/a", {}, { title: "Hi" }, ctx, {}).meta!.find((m) => m.property === "og:image:alt")!.content).toBe("Hi");
  });

  test("an address under /og that names no card, or carries a query, is a 404 of the cards", () => {
    const post = route("blog/[slug].tsx", { card: card({ origin }) });
    const plainPage = route("about.tsx", {});
    const cards = cardRoutes(wiring([post, plainPage]));
    expect(cards.resolve("/og/about.png", "")).toEqual({ missing: "the page here has no card" });
    expect(cards.resolve("/og/blog/x.png", "?v=2")).toEqual({ missing: "a card's address has no query" });
    expect(cards.resolve("/og/blog/x.jpg", "")).toEqual({ missing: "no card is named here" });
    expect(cards.resolve("/about", "")).toBeNull();
    expect(cardRoutes(wiring([plainPage])).resolve("/og/about.png", "")).toBeNull();
  });

  test("an address of /og a page, a file or a redirect also answers refuses the boot", () => {
    const post = route("blog/[slug].tsx", { card: card({ origin }) });
    expect(() => cardRoutes(wiring([post, route("og/[x].tsx", {})]))).toThrow(/pages\/og\/\[x\]\.tsx answers under \/og/);
    expect(() => cardRoutes(wiring([post, route("og.png.tsx", {})]))).toThrow(/answers under \/og/);
    expect(() => cardRoutes(wiring([post, route("og.tsx", {})]))).not.toThrow();
    expect(() => cardRoutes(wiring([post], { isPublicFile: (p) => p === "/og.png" }))).toThrow(/public\/og.png or public\/og\//);
    expect(() => cardRoutes(wiring([post], { publicDirHolds: (d) => d === "/og" }))).toThrow(/public\/og.png or public\/og\//);
    expect(() => cardRoutes(wiring([post], { redirects: [{ from: "/og/:rest+", to: "/", status: 308 }] }))).toThrow(/redirects.ts sends \/og/);
    expect(() => cardRoutes(wiring([post], { redirects: [{ from: "/og/:rest+", to: "/", status: 308, override: true }] }))).not.toThrow();
    // none of it without a card
    expect(() => cardRoutes(wiring([route("og/[x].tsx", {})], { isPublicFile: () => true }))).not.toThrow();
  });

  test("a card is cached under its own policy, else its page's, else an hour", () => {
    const policies = (module: Record<string, unknown>) => cardRoutes(wiring([route("blog/[slug].tsx", module)])).policies;
    expect(policies({ card: card({ origin, revalidate: 60, tags: ["posts"] }), revalidate: "manual", tags: ["x"] })).toEqual([
      { pattern: "/og/blog/:slug", module: { revalidate: 60, tags: ["posts"] }, anyHost: true },
    ]);
    expect(policies({ card: card({ origin }), revalidate: "manual", tags: ["x"] })).toEqual([{ pattern: "/og/blog/:slug", module: { revalidate: "manual", tags: ["x"] }, anyHost: true }]);
    expect(policies({ card: card({ origin }) })).toEqual([{ pattern: "/og/blog/:slug", module: { revalidate: 3600, tags: undefined }, anyHost: true }]);
  });
});

describe("a layout's card", () => {
  const origin = "https://example.com";
  const layout = (module: Record<string, unknown>) => ({ default: () => null, ...module }) as never;
  const alt = (p: Record<string, unknown>) => String(p.name ?? p.title ?? "");
  const props = { title: "Post", [LAYOUT_DATA]: [{ name: "Outer" }, { name: "Inner" }, null] };
  const altOf = (cards: ReturnType<typeof cardRoutes>, r: Route, path: string) =>
    cards.head(r, path, {}, props, ctx, {}).meta?.find((m) => m.property === "og:image:alt")?.content;

  test("a page without a card of its own has the innermost layout's, drawn with that layout's props", () => {
    const outer = layout({ card: card({ origin, alt }) });
    const inner = layout({ card: card({ origin, alt }) });
    const bare = layout({});
    const post = route("blog/post.tsx", {}, { layouts: [outer, inner, bare] });
    const cards = cardRoutes(wiring([post]));
    expect(cards.any).toBe(true);
    expect(altOf(cards, post, "/blog/post")).toBe("Inner");
    expect(cards.resolve("/og/blog/post.png", "")).toMatchObject({ path: "/blog/post" });
    expect(cards.policies).toEqual([{ pattern: "/og/blog/post.png", module: { revalidate: 3600, tags: undefined }, anyHost: true }]);
    const outerOnly = route("about.tsx", {}, { layouts: [outer, bare] });
    expect(altOf(cardRoutes(wiring([outerOnly])), outerOnly, "/about")).toBe("Outer");
  });

  test("a page's own card wins over its layouts'", () => {
    const post = route("blog/post.tsx", { card: card({ origin, alt }) }, { layouts: [layout({ card: card({ origin, alt }) })] });
    expect(altOf(cardRoutes(wiring([post])), post, "/blog/post")).toBe("Post");
  });

  test("no layout with a card, no card", () => {
    const post = route("blog/post.tsx", {}, { layouts: [layout({}), layout({ loader: async () => ({}) })] });
    const cards = cardRoutes(wiring([post]));
    expect(cards.any).toBe(false);
    expect(cards.head(post, "/blog/post", {}, props, ctx, {})).toEqual({});
  });

  test("a layout's card that is not defineCard's refuses the boot, naming the page under it", () => {
    const post = route("blog/post.tsx", {}, { layouts: [layout({ card: { render: () => null, alt: "x" } })] });
    expect(() => cardRoutes(wiring([post]))).toThrow(/the _layout\.tsx above pages\/blog\/post\.tsx: card is made with defineCard/);
  });

  test("a guarded page under a layout's card has none, and the boot says nothing of it", () => {
    const frame = layout({ card: card({ origin, alt }) });
    const account = route("account.tsx", {}, { layouts: [frame] });
    const about = route("about.tsx", {}, { layouts: [frame] });
    const w = wiring([account, about], { routeGuard: (p) => (p === "/account" ? "middleware.ts guards it" : null) });
    const cards = cardRoutes(w);
    expect(cards.resolve("/og/account.png", "")).toEqual({ missing: "the page here has no card" });
    expect(cards.resolve("/og/about.png", "")).toMatchObject({ path: "/about" });
    expect(w.lines).toEqual([]);
  });

  test("answerCard draws it with the layout's props", async () => {
    const seen: unknown[] = [];
    const frame = layout({ card: card({ origin, alt, render: (p) => (seen.push(p), el("div", { style: { width: 10, height: 10 } })) }) });
    const post = route("blog/post.tsx", {}, { layouts: [frame] });
    const cards = cardRoutes(wiring([post]));
    const res = await answerCard(new Request("http://x/og/blog/post.png"), new URL("http://x/og/blog/post.png"), cards, {
      runLoader: async () => ({ title: "Post", [LAYOUT_DATA]: [{ name: "Frame" }] }),
      contextFor: () => ctx,
      root: APP,
      publicDir,
      warn: () => {},
    });
    expect(res!.status).toBe(200);
    expect(seen).toEqual([{ name: "Frame" }]);
  });
});

describe("answerCard", () => {
  const origin = "https://example.com";
  test("drawn as nobody: the loader's request carries nothing of who asked", async () => {
    const post = route("blog/[slug].tsx", { card: card({ origin, render: (p: { title: string }) => el("div", {}, p.title) as never }) });
    const cards = cardRoutes(wiring([post]));
    const seen: Request[] = [];
    const res = await answerCard(
      new Request("http://evil.example/og/blog/x.png", { headers: { cookie: "borgo_session=abc", "x-borgo-session": '{"id":1}', authorization: "Bearer t" } }),
      new URL("http://evil.example/og/blog/x.png"),
      cards,
      {
        runLoader: async (req) => {
          seen.push(req);
          return Response.redirect("http://evil.example/login", 302);
        },
        contextFor: () => ctx,
        root: APP,
        publicDir,
        warn: () => {},
      },
    );
    expect(res!.status).toBe(404);
    expect(seen).toHaveLength(1);
    expect([...seen[0]!.headers.keys()]).toEqual([]);
    expect(seen[0]!.url).toBe("https://example.com/blog/x");
  });

  test("a card that failed is not drawn again at once: its loader is not run for a minute", async () => {
    const broken = route("broken.tsx", { card: card({ origin, render: () => { throw new Error("boom"); } }) });
    const cards = cardRoutes(wiring([broken]));
    let runs = 0;
    const lines: string[] = [];
    const wire = { runLoader: async () => (runs++, {}), contextFor: () => ctx, root: APP, publicDir, warn: (l: string) => lines.push(l) };
    const ask = () => answerCard(new Request("http://x/og/broken.png"), new URL("http://x/og/broken.png"), cards, wire);
    expect((await ask())!.status).toBe(500);
    expect((await ask())!.status).toBe(500);
    expect(runs).toBe(1);
    expect(lines).toEqual([expect.stringContaining("pages/broken.tsx: the card of /broken was not drawn - it threw: boom")]);
  });

  test("a card that failed for one tenant is drawn for another", async () => {
    let broken = true;
    const page = route("tenant.tsx", { card: card({ origin }) });
    const cards = cardRoutes(wiring([page]));
    let runs = 0;
    const ask = (said: string, minted = "4f2a") =>
      answerCard(new Request("http://x/og/tenant.png"), new URL("http://x/og/tenant.png"), cards, {
        runLoader: async () => {
          runs++;
          if (broken) throw new Error("boom");
          return Response.redirect("http://x/login", 302);
        },
        contextFor: () => ctx, root: APP, publicDir, warn: () => {}, headers: { "X-Borgo-Tenant": `${minted}.${said}` },
      });
    expect((await ask("YQ"))!.status).toBe(500);
    broken = false;
    expect((await ask("Yg"))!.status).toBe(404);
    // the first is remembered, whatever name its next page was minted
    expect((await ask("YQ", "77aa"))!.status).toBe(500);
    expect(runs).toBe(2);
  });

  test("a card answers GET and HEAD only", async () => {
    const cards = cardRoutes(wiring([route("a.tsx", { card: card({ origin }) })]));
    const res = await answerCard(new Request("http://x/og/a.png", { method: "POST" }), new URL("http://x/og/a.png"), cards, {} as never);
    expect(res!.status).toBe(405);
    expect(res!.headers.get("allow")).toBe("GET, HEAD");
  });
});

// --- the tree ----------------------------------------------------------------------

describe("plainCard", () => {
  test("components are called, fragments flattened, and the result is plain", () => {
    const Title = ({ text }: { text: string }) => el("span", { style: { fontSize: 20 } }, text);
    const tree = plain(el("div", { onClick: () => {}, key: "k" }, el(Symbol.for("react.fragment"), {}, el(Title, { text: "hi" }), 3, null, false)));
    expect(tree).toEqual([{ type: "div", props: { children: [{ type: "span", props: { style: { fontSize: 20 }, children: "hi" } }, "3"] } }]);
  });

  test("a card fetches nothing: every address that is not data: or a file of public/ is refused", () => {
    for (const src of ["https://example.com/x.png", "http://169.254.169.254/latest", "//evil.example/x.png", "file:///etc/passwd", "javascript:alert(1)", "x.png", " https://e.x/x.png"]) {
      refused(el("img", { src, width: 1, height: 1 }), /is not an image a card draws/);
    }
    refused(el("image", { href: "https://e.x/a.png" }), /is not an image a card draws/);
    refused(el("image", { xlinkHref: "https://e.x/a.png" }), /is not an image a card draws/);
    refused(el("img", { srcSet: "a.png 1x" }), /one image, src/);
    expect(plain(el("use", { href: "#a" }))[0]).toEqual({ type: "use", props: { href: "#a" } });
  });

  test("a data: png or jpeg is drawn when its bytes are what it says, anything else is not", () => {
    expect((plain(el("img", { src: dataPng }))[0] as unknown as { props: { src: string } }).props.src).toBe(dataPng);
    refused(el("img", { src: `data:image/jpeg;base64,${PNG_1x1.toString("base64")}` }), /says image\/jpeg and its bytes are not/);
    refused(el("img", { src: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}` }), /is not an image a card draws/);
    refused(el("img", { src: "data:image/png;base64,AAAA" }), /is not a png or a jpeg/);
    refused(el("img", { src: new Uint8Array([1, 2, 3]) }), /is not a png or a jpeg/);
  });

  test("a file of public/ is read, and nothing outside it", () => {
    expect((plain(el("img", { src: "/img/dot.png" }))[0] as unknown as { props: { src: string } }).props.src).toBe(dataPng);
    expect((plain(el("img", { src: "/logo.svg" }))[0] as unknown as { props: { src: string } }).props.src).toStartWith("data:image/svg+xml;base64,");
    for (const src of ["/../secret.png", "/img/../../secret.png", "/%2e%2e/secret.png", "/img/%2E%2E/%2E%2E/secret.png", `/img${BACKSLASH}..${BACKSLASH}..${BACKSLASH}secret.png`, "/.private/dot.png", "/img//dot.png", "/missing.png", "/con.png", "/img/DOT~1.PNG", "/img/dot.png.", "/c:/secret.png", "/img/dot.gif", "/%ZZ.png"]) {
      expect(() => plain(el("img", { src })), src).toThrow(CardRefused);
    }
    expect(publicPathRefusal("/img/dot.png")).toBeNull();
    // a dot segment is refused even where it would land inside public/
    expect(() => plain(el("img", { src: "/img/../img/dot.png" }))).toThrow(/dot segment/);
  });

  test("a link inside public/ to a directory outside it is not followed", () => {
    const outside = join(tmp, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "leak.png"), PNG_1x1);
    // a junction on windows needs no privilege; elsewhere it is a symlink
    symlinkSync(outside, join(publicDir, "out"), "junction");
    expect(() => plain(el("img", { src: "/out/leak.png" }))).toThrow(/is not a file of public\//);
  });

  test("url( in a style or any other string is held to the same rule, url(#id) aside", () => {
    expect(plain(el("div", { style: { backgroundImage: "url('/img/dot.png')" } }))[0]).toEqual({
      type: "div",
      props: { style: { backgroundImage: `url(${JSON.stringify(dataPng)})` } },
    });
    expect(plain(el("rect", { fill: "url(#g)" }))[0]).toEqual({ type: "rect", props: { fill: "url(#g)" } });
    refused(el("div", { style: { backgroundImage: "url(https://e.x/a.png)" } }), /is not an image a card draws/);
    refused(el("div", { style: { maskImage: "linear-gradient(red, blue), URL( 'http://e.x/a.png' )" } }), /is not an image a card draws/);
    refused(el("div", { tw: "bg-[url(https://e.x/a.png)]" }), /is not an image a card draws/);
    // quotes the pattern cannot pair are not passed on as they are: satori would fetch them
    refused(el("div", { style: { backgroundImage: `url("https://e.x/a'b.png")` } }), /not one address/);
    refused(el("div", { style: { backgroundImage: "url(a)b)" } }), /CardRefused|not an image|not one address/);
  });

  test("elements that run, load or style the whole tree are refused", () => {
    for (const tag of ["style", "script", "link", "iframe", "foreignObject", "object"]) refused(el(tag), new RegExp(`<${tag}> is not drawn`));
    refused(el("div", { dangerouslySetInnerHTML: { __html: "<b>x</b>" } }), /dangerouslySetInnerHTML/);
    function Old() {}
    Old.prototype.isReactComponent = {};
    refused(el(Old), /is a class/);
    refused(el({ $$typeof: Symbol.for("react.context") }), /kind it cannot draw/);
  });

  test("past the limits a card is refused, never drawn slowly", () => {
    refused(el("div", {}, "x".repeat(CARD_LIMITS.text + 1)), new RegExp(`over ${CARD_LIMITS.text} characters`));
    expect(() => plain(el("div", {}, "x".repeat(CARD_LIMITS.text)))).not.toThrow();
    refused(el("div", {}, Array.from({ length: CARD_LIMITS.elements }, () => el("span"))), /over 2000 elements/);
    let deep: unknown = "x";
    for (let i = 0; i < CARD_LIMITS.depth + 2; i++) deep = el("div", {}, deep);
    refused(deep, /nested deeper/);
    const big = `data:image/png;base64,${bomb(100_000, 100_000).toString("base64")}`;
    refused(el("img", { src: big }), /decodes to 10000000000 pixels/);
    const four = `data:image/png;base64,${bomb(4096, 4096).toString("base64")}`;
    refused(el("div", {}, el("img", { src: four }), el("img", { src: four }), el("img", { src: four })), /over 33554432 pixels together/);
    const fat = `data:image/png;base64,${Buffer.concat([PNG_1x1, Buffer.alloc(CARD_LIMITS.imageBytes)]).toString("base64")}`;
    refused(el("img", { src: fat }), /bytes, over/);
  });

  test("a jpeg's size is read from its frame header", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x00, 0x03, 0x00, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(imageDimensions(jpeg)).toEqual({ type: "image/jpeg", width: 768, height: 512 });
  });
});

// --- drawing -------------------------------------------------------------------------

const pngSize = (png: Uint8Array) => {
  const d = imageDimensions(png);
  expect(d?.type).toBe("image/png");
  return [d!.width, d!.height];
};

describe("drawCard", () => {
  if (!rendererPaths(APP)) throw new Error("examples/tasks has no satori or @resvg/resvg-wasm - run bun install");
  // the example's own copy of the font, read from the app root as a card reads it
  const inter = defineFont({ family: "Inter", src: [{ path: "fonts/inter-latin-400-normal.woff2", weight: 400 }] });
  const where = { root: APP, publicDir };
  const ctx2 = { ...ctx, layouts: [], params: {} };
  const frame = (text: string) => el("div", { style: { display: "flex", width: "100%", height: "100%", fontFamily: "Inter", backgroundColor: "#fff" } }, text);

  test("a png of the card's size, in a woff2 of fonts.ts", async () => {
    const card = defineCard({ render: (p: { t: string }) => frame(p.t) as never, alt: "x", fonts: [inter] });
    const png = await drawCard(card, { t: "Hello" }, ctx2, where);
    expect(pngSize(png)).toEqual([1200, 630]);
    const small = await drawCard(defineCard({ ...card, size: { width: 600, height: 315 } }), { t: "Hello" }, ctx2, where);
    expect(pngSize(small)).toEqual([600, 315]);
  });

  test("text with no font is a refusal that names the cure", async () => {
    const card = defineCard({ render: () => frame("Hello") as never, alt: "x" });
    await expect(drawCard(card, {}, ctx2, where)).rejects.toThrow(/names no font - fonts: \[sans\]/);
  });

  test("a card is drawn off this thread: a timer set meanwhile fires before the card is done", async () => {
    // a script the font does not cover is the slow case: ~0.3 s for the most text a card may hold
    const slow = String.fromCharCode(0x915, 0x94d).repeat(CARD_LIMITS.text / 2);
    const card = defineCard({ render: () => frame(slow) as never, alt: "x", fonts: [inter] });
    await drawCard(card, {}, ctx2, where);
    const order: string[] = [];
    const drawing = drawCard(card, {}, ctx2, where).then(() => order.push("card"));
    await new Promise((r) => setTimeout(r, 1)).then(() => order.push("timer"));
    await drawing;
    expect(order).toEqual(["timer", "card"]);
  });

  test("a card that will not finish is stopped, and the next one is drawn", async () => {
    const card = defineCard({ render: () => frame("Hello") as never, alt: "x", fonts: [inter] });
    // (one that takes three hundred milliseconds, so that a worker that is warm is not done within the one)
    const slow = defineCard({ render: () => frame(String.fromCharCode(0x915, 0x94d).repeat(CARD_LIMITS.text / 2)) as never, alt: "x", fonts: [inter] });
    setCardTimeout(1);
    try {
      await expect(drawCard(slow, {}, ctx2, where)).rejects.toThrow(/took over 0.001s to draw and was stopped/);
      await Bun.sleep(50);
    } finally {
      setCardTimeout(8_000);
    }
    expect(pngSize(await drawCard(card, {}, ctx2, where))).toEqual([1200, 630]);
  });

  test("the stop is timed from the draw, not from the load of a worker started afresh", async () => {
    const card = defineCard({ render: () => frame("Hello") as never, alt: "x", fonts: [inter] });
    // a draw this short stops the warm worker; the next one starts cold, its load made slower than the draw is allowed
    setCardTimeout(1);
    try {
      await expect(drawCard(card, {}, ctx2, where)).rejects.toThrow(/was stopped/);
      await Bun.sleep(50);
      // the load longer than the draw is allowed, and the draw given room for a
      // cold worker's first card on a slow machine: 200 ms stopped it in a
      // container, where the first draw alone took longer
      setCardLoadDelay(5_500);
      setCardTimeout(5_000);
      expect(pngSize(await drawCard(card, {}, ctx2, where))).toEqual([1200, 630]);
    } finally {
      setCardTimeout(8_000);
      setCardLoadDelay(0);
    }
  }, 20_000);

  test(`past ${CARD_QUEUE} waiting, a card is told to come back rather than queued`, async () => {
    const card = defineCard({ render: () => frame("Hello") as never, alt: "x", fonts: [inter] });
    const results = await Promise.allSettled(Array.from({ length: CARD_QUEUE + 4 }, () => drawCard(card, {}, ctx2, where)));
    const busy = results.filter((r) => r.status === "rejected" && r.reason instanceof CardBusy);
    expect(busy.length).toBe(4);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(CARD_QUEUE);
  });
});
