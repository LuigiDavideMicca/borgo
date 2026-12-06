import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build, serialize, slugger } from "./content";

const content = build();
const bySlug = new Map(content.docs.map((doc) => [doc.slug, doc]));
const idsOf = (html: string) => [...html.matchAll(/<h[2-6] id="([^"]+)"/g)].map((m) => m[1]!);

test("every doc has a title, a description and a body", () => {
  expect(content.docs.length).toBeGreaterThan(20);
  expect(bySlug.has("README")).toBe(false);
  for (const doc of content.docs) {
    expect(doc.title).not.toBe("");
    expect(doc.description).not.toBe("");
    expect(doc.description.length).toBeLessThanOrEqual(161);
    expect(doc.html).not.toBe("");
    expect(doc.html).not.toContain("<h1");
    expect(doc.minutes).toBeGreaterThanOrEqual(1);
  }
});

test("heading ids are unique on a page, and the toc points at them", () => {
  for (const doc of content.docs) {
    const ids = idsOf(doc.html);
    expect(new Set(ids).size).toBe(ids.length);
    expect(doc.toc.length).toBeGreaterThan(0);
    for (const entry of doc.toc) {
      expect(ids).toContain(entry.id);
      expect(doc.html).toContain(`<a class="anchor" href="#${entry.id}" aria-label="Link to the section `);
    }
  }
});

test("order is a permutation, and the groups hold every page once", () => {
  expect(content.docs.map((doc) => doc.order)).toEqual(content.docs.map((_, i) => i));
  const grouped = content.docGroups.flatMap((group) => group.slugs);
  expect(grouped).toEqual(content.docs.map((doc) => doc.slug));
  expect(new Set(grouped).size).toBe(grouped.length);
  for (const group of content.docGroups) {
    for (const slug of group.slugs) expect(bySlug.get(slug)!.group).toBe(group.name);
  }
  expect(content.docs[0]!.slug).toBe("getting-started");
  expect(content.docs.at(-1)!.slug).toBe("migration-0.30");
});

test("the search index covers every page and every toc entry", () => {
  for (const doc of content.docs) {
    const entries = content.searchIndex.filter((entry) => entry.slug === doc.slug);
    expect(entries.filter((entry) => entry.id === "").length).toBe(1);
    expect(entries.filter((entry) => entry.id !== "").map((entry) => entry.id)).toEqual(doc.toc.map((t) => t.id));
    for (const entry of entries) {
      expect(entry.page).toBe(doc.title);
      expect(entry.text.length).toBeLessThanOrEqual(141);
    }
  }
});

test("links between pages are rewritten, and land on a heading that exists", () => {
  const recipes = bySlug.get("recipes")!;
  expect(recipes.html).toContain('href="/docs/pages-and-routing#the-page-head"');
  expect(idsOf(bySlug.get("pages-and-routing")!.html)).toContain("the-page-head");
  for (const doc of content.docs) {
    expect(/href="(?!https?:)[^"]*\.md[#"]/.test(doc.html)).toBe(false);
    for (const link of doc.html.matchAll(/href="\/docs\/([^"#]+)(?:#([^"]+))?"/g)) {
      const target = bySlug.get(link[1]!);
      expect(target).toBeDefined();
      if (link[2]) expect(idsOf(target!.html)).toContain(link[2]);
    }
    for (const link of doc.html.matchAll(/<a href="(https?:[^"]+)"([^>]*)>/g)) {
      expect(link[2]).toContain('rel="noopener"');
    }
  }
});

test("code is highlighted on the server, and what is not markup is escaped", () => {
  const page = bySlug.get("pages-and-routing")!.html;
  expect(page).toContain('<pre class="code" data-lang="tsx"><code>');
  expect(page).toContain("hljs-keyword");
  expect(page).toContain("<code>&lt;head&gt;</code>");
  expect(page).toContain('<div class="table-wrap"><table>');
  expect(bySlug.get("deploy")!.html).toContain('<pre class="code" data-lang="caddy"><code>');
});

test("ids follow github's slugger", () => {
  const slug = slugger();
  expect(slug("The page <head>")).toBe("the-page-head");
  expect(slug("What it is — and is not")).toBe("what-it-is--and-is-not");
  expect(slug("BORGO_HOST, and why")).toBe("borgo_host-and-why");
  expect(slug("Limits")).toBe("limits");
  expect(slug("Limits")).toBe("limits-1");
  expect(slug("Limits")).toBe("limits-2");
});

test("the version and the releases come from the package", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "packages", "borgo", "package.json"), "utf8"));
  expect(content.version).toBe(pkg.version);
  expect(content.releases[0]!.version).toBe(pkg.version);
  for (const release of content.releases) {
    expect(release.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(release.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(release.url).toStartWith("https://github.com/LuigiDavideMicca/borgo/");
    expect(release.html).not.toBe("");
    expect(release.html).not.toMatch(/<h\d id=/);
  }
  const dates = content.releases.map((release) => release.date);
  expect(dates).toEqual([...dates].sort().reverse());
});

test("the bench block is the newest campaign", () => {
  const { bench } = content;
  expect(bench.scenarios.map((s) => s.id)).toEqual(["hello-json", "api-list", "ssr-page", "static-asset", "memory-conn"]);
  expect(bench.scenarios.map((s) => s.unit)).toEqual(["req/s", "req/s", "req/s", "req/s", "KiB"]);
  for (const scenario of bench.scenarios) {
    expect(scenario.rows.length).toBeGreaterThan(0);
    for (const row of scenario.rows) {
      expect(row.label).not.toBe("");
      expect(row.sweeps.length).toBeGreaterThan(0);
      const sorted = [...row.sweeps].sort((a, b) => a - b);
      expect(row.median).toBeGreaterThanOrEqual(sorted[0]!);
      expect(row.median).toBeLessThanOrEqual(sorted.at(-1)!);
    }
  }
  if (bench.file === "run-2026-12-05T19-23-16.json") {
    expect(bench.driftCount).toBe(11);
    expect(bench.comparisons).toBe(27);
    expect(bench.worstDrift).toEqual({ app: "astro", scenario: "ssr-page", percent: 7.6 });
    const ssr = bench.scenarios.find((s) => s.id === "ssr-page")!;
    expect(ssr.rows.map((row) => row.app)).toEqual(["borgo", "astro", "nextjs"]);
    expect(ssr.rows[0]).toEqual({ app: "borgo", label: "borgo (this repo)", sweeps: [4818, 4891.3], median: 4854.65 });
  }
});

test("the same sources give the same bytes", () => {
  expect(serialize(build())).toBe(serialize(content));
});
