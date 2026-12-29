// head.jsonLd: structured data written as <script type="application/ld+json">,
// one per object, by the server and by the runtime after a client navigation,
// with text that cannot end the element it is written into.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonLdTexts, type Head, type JsonLd } from "../src/router";
import { headHtml } from "../src/util";

const article: JsonLd = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: "Hello",
  author: { "@type": "Person", name: "Ada" },
};

const blocks = (html: string) =>
  [...html.matchAll(/<script type="application\/ld\+json" data-borgo-head>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);

describe("jsonLdTexts", () => {
  test("one object is one block, and reads back as the object", () => {
    const texts = jsonLdTexts({ jsonLd: article });
    expect(texts).toHaveLength(1);
    expect(JSON.parse(texts[0]!)).toEqual(article);
  });

  test("a list is one block per object, in order", () => {
    const crumbs = { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [] };
    const texts = jsonLdTexts({ jsonLd: [article, crumbs] });
    expect(texts.map((t) => JSON.parse(t))).toEqual([article, crumbs]);
  });

  test("no jsonLd, or an empty list, writes nothing", () => {
    expect(jsonLdTexts({})).toEqual([]);
    expect(jsonLdTexts({ jsonLd: [] })).toEqual([]);
    expect(jsonLdTexts({ jsonLd: null as unknown as JsonLd })).toEqual([]);
  });

  test("text from data cannot close the script or open a comment", () => {
    const hostile = { "@type": "Article", headline: "</script><script>alert(1)</script><!-- &amp; \u2028\u2029" };
    const [text] = jsonLdTexts({ jsonLd: hostile });
    expect(text).not.toMatch(new RegExp("[<>&\\u2028\\u2029]"));
    // the escapes are JSON's own: a reader gets the headline back exactly
    expect(JSON.parse(text!)).toEqual(hostile);
  });

  test("what JSON cannot write, and what is not an object, is dropped and the rest kept", () => {
    const cycle: Record<string, unknown> = { "@type": "Thing" };
    cycle.self = cycle;
    const given = [cycle, { n: 1n }, "a string", 5, ["nested"], null, article] as unknown as JsonLd[];
    expect(jsonLdTexts({ jsonLd: given }).map((t) => JSON.parse(t))).toEqual([article]);
  });

  test("a value JSON leaves out stays left out, as JSON.stringify leaves it", () => {
    const [text] = jsonLdTexts({ jsonLd: { "@type": "Thing", gone: undefined, fn: () => 1 } as JsonLd });
    expect(JSON.parse(text!)).toEqual({ "@type": "Thing" });
  });
});

describe("headHtml writes the blocks after the metas and links", () => {
  test("a data block with no nonce, marked as the runtime's", () => {
    const head: Head = { title: "T", meta: [{ name: "d", content: "x" }], jsonLd: article };
    const html = headHtml(head);
    expect(html).toBe(
      `<title>T</title><meta name="d" content="x" data-borgo-head><script type="application/ld+json" data-borgo-head>${JSON.stringify(article)}</script>`,
    );
    // a data block is no script the policy governs: a nonce here would be a
    // nonce in a copy a CDN keeps and in what borgo export writes
    expect(html).not.toContain("nonce");
  });

  test("a hostile headline is one element, closed where borgo closed it", () => {
    const html = headHtml({ jsonLd: { headline: "</script><img src=x onerror=alert(1)>" } });
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toContain("<img");
    expect(JSON.parse(blocks(html)[0]!)).toEqual({ headline: "</script><img src=x onerror=alert(1)>" });
  });

  test("two objects, two blocks", () => {
    expect(blocks(headHtml({ jsonLd: [article, { "@type": "WebSite" }] }))).toHaveLength(2);
  });
});

// the runtime writes the same text after a client navigation, and removes the
// blocks of the page it leaves with the rest of the head it wrote
test("the runtime applies jsonLd with the same function, under the head's own marker", () => {
  const runtime = readFileSync(join(import.meta.dir, "../src/mount.ts"), "utf8");
  const apply = runtime.slice(runtime.indexOf("function applyHead"), runtime.indexOf("// props prefetched on hover"));
  expect(apply).toContain("jsonLdTexts(head)");
  // (what it writes them with is tab.ts, one for both kinds of page)
  const tab = readFileSync(join(import.meta.dir, "../src/tab.ts"), "utf8");
  const writes = tab.slice(tab.indexOf("export function writeHead"), tab.indexOf("export const langOf"));
  expect(apply).toContain("writeHead(");
  expect(writes).toContain('el.type = "application/ld+json"');
  expect(writes).toContain("el.textContent = text");
  expect(writes).toContain('querySelectorAll("[data-borgo-head]")');
});
