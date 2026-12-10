import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkContentShape, content, defineContent, type CollectionsOf, type ContentConfig, type ContentDataEntry, type ContentDataOf, type ContentEntry, type StandardSchemaV1 } from "../src/content";
import { ContentRefused, MAX_DATA_DEPTH, compileContent, contentImagePaths, dataRefusal, serializeContent, type CompileOptions } from "../src/content-build";
import { installContent } from "../src/content-runtime";
import { watchedSide } from "../src/dev";

// A site's benchmark runs are JSON, its people a YAML list: content.ts read
// Markdown alone, and each such site kept a script that turned the files into
// a generated module. A data collection is those files as entries - their
// data, checked by the schema, and nothing a page of prose has.

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "borgo-content-data-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const compile = (root: string, config: ContentConfig, options: Partial<CompileOptions> = {}) => compileContent(config, { root, ...options });

async function problemsOf(run: Promise<unknown>): Promise<string[]> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ContentRefused) return error.problems;
    throw error;
  }
  return [];
}

function install(root: string, built: Awaited<ReturnType<typeof compile>>) {
  mkdirSync(join(root, ".borgo"), { recursive: true });
  writeFileSync(join(root, ".borgo", "content.json"), serializeContent(built.content));
  installContent(root);
}

// a schema that reduces what it reads, as a benchmark run is cut down to the figures a page draws
type Run = { captured: Date; best: number; apps: string[] };
const runSchema: StandardSchemaV1<unknown, Run> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate(value) {
      const v = value as { capturedAt?: unknown; results?: Array<{ app: string; rps: number }> };
      if (typeof v.capturedAt !== "string") return { issues: [{ message: "Expected a time", path: ["capturedAt"] }] };
      if (!Array.isArray(v.results)) return { issues: [{ message: "Expected a list", path: ["results"] }] };
      return { value: { captured: new Date(v.capturedAt), best: Math.max(...v.results.map((r) => r.rps)), apps: v.results.map((r) => r.app) } };
    },
  },
};

describe("a data collection", () => {
  test("each file is an entry: its data as the schema returned it, and no html, title or address", async () => {
    const root = app({
      "bench/run-2026-12-05.json": JSON.stringify({ capturedAt: "2026-12-05T19:23:16Z", results: [{ app: "borgo", rps: 41000 }, { app: "next", rps: 9000 }], raw: "x".repeat(2000) }),
      "bench/run-2026-09-10.json": JSON.stringify({ capturedAt: "2026-09-10T17:12:42Z", results: [{ app: "borgo", rps: 38000 }] }),
      // not data: a report beside the run, a picture, a draft
      "bench/run-2026-12-05.md": "# Report\n",
      "bench/chart.png": "png",
      "bench/_draft.json": "{}",
      "bench/spikes/run-x.json": JSON.stringify({ capturedAt: "2026-09-11T00:00:00Z", results: [] }),
    });
    const config = { collections: { runs: { dir: "bench", kind: "data" as const, schema: runSchema, exclude: ["*/**"], sort: (a: { slug: string }, b: { slug: string }) => (a.slug < b.slug ? 1 : -1) } } };
    const built = await compile(root, config);
    const runs = built.content.collections.runs!;
    expect(runs.kind).toBe("data");
    // newest first by the collection's sort; the keys of an entry are these five
    expect(runs.entries as unknown[]).toEqual([
      { collection: "runs", slug: "run-2026-12-05", id: "run-2026-12-05", file: "bench/run-2026-12-05.json", data: { captured: new Date("2026-12-05T19:23:16Z"), best: 41000, apps: ["borgo", "next"] } },
      { collection: "runs", slug: "run-2026-09-10", id: "run-2026-09-10", file: "bench/run-2026-09-10.json", data: { captured: new Date("2026-09-10T17:12:42Z"), best: 38000, apps: ["borgo"] } },
    ]);
    // what the schema left out is not kept: the build's file holds the figures, not the run
    expect(serializeContent(built.content)).not.toContain("xxxx");
    expect(built.search).toEqual([]);
    // no image of its folder is the collection's to publish
    expect(contentImagePaths(root, config)).toEqual([]);

    install(root, built);
    const read = content.getCollection("runs") as unknown as ContentDataEntry<Run>[];
    expect(read.map((r) => r.id)).toEqual(["run-2026-12-05", "run-2026-09-10"]);
    // a Date comes back a Date, as a Markdown entry's does
    expect(read[0]!.data.captured).toBeInstanceOf(Date);
    expect((content.getEntry("runs", "run-2026-09-10") as unknown as ContentDataEntry<Run>).data.best).toBe(38000);
    expect(content.getEntry("runs", "nope")).toBeUndefined();
    // it has no pages: a sitemap, a feed, llms.txt and a search index are asked of prose
    for (const call of [() => content.sitemap("runs"), () => content.feed("runs"), () => content.llms("runs"), () => content.searchIndex("runs")]) {
      expect(call).toThrow('"runs" is a data collection');
    }
  });

  test("JSON, JSONC, YAML and TOML are read alike, and a Windows checkout's line endings change nothing", async () => {
    const root = app({
      "data/a.json": '{ "name": "A", "n": 1 }',
      "data/b.jsonc": '{\n  // a comment\n  "name": "B",\n  "n": 2,\n}\n',
      "data/c.yaml": "name: C\r\nn: 3\r\nnote: |\r\n  two\r\n  lines\r\n",
      "data/d.yml": "name: D\nn: 4\n",
      "data/e.toml": 'name = "E"\nn = 5\n',
      "data/deep/f.json": '﻿{ "name": "F", "n": 6 }',
    });
    const built = await compile(root, { collections: { things: { dir: "data", kind: "data" } } });
    const entries = built.content.collections.things!.entries as unknown as ContentDataEntry<{ name: string; n: number; note?: string }>[];
    expect(entries.map((e) => `${e.slug} ${e.id} ${e.data.name}${e.data.n}`)).toEqual(["a a A1", "b b B2", "c c C3", "d d D4", "deep/f f F6", "e e E5"]);
    expect(entries[2]!.data.note).toBe("two\nlines\n");
    expect(JSON.stringify(built.content)).not.toContain("\\r");
  });

  test("items: a file that is a list is an entry per element, named by its id, its slug or its place", async () => {
    const root = app({
      "people.yaml": "- id: ada\n  name: Ada\n- slug: grace\n  name: Grace\n- name: Nobody\n- id: 7\n  name: Seven\n",
      "teams/core.json": JSON.stringify([{ id: "lead", who: "ada" }, { who: "grace" }]),
    });
    const built = await compile(root, {
      collections: {
        people: { file: "people.yaml", kind: "data", items: true },
        teams: { dir: "teams", kind: "data", items: true, references: { who: "people" } },
      },
    });
    const people = built.content.collections.people!.entries as unknown as ContentDataEntry<{ name: string }>[];
    // a file that is the whole collection gives its entries their own names
    expect(people.map((p) => `${p.slug}=${p.data.name}`)).toEqual(["ada=Ada", "grace=Grace", "3=Nobody", "7=Seven"]);
    expect(people[0]!.file).toBe("people.yaml");
    // one of a folder, names under its own
    expect((built.content.collections.teams!.entries as unknown as ContentDataEntry[]).map((t) => `${t.slug} ${t.id}`)).toEqual(["core/lead lead", "core/2 2"]);
  });

  test("references are checked at build, from data and from Markdown, one name or a list", async () => {
    const files = {
      "people.json": JSON.stringify([{ id: "ada" }, { id: "grace" }]),
      "blog/hello.md": "---\ntitle: Hello\nauthor: ada\nreviewers: [grace, ada]\n---\n\nHi.\n",
    };
    const config = (extra: Record<string, string> = {}) => ({
      collections: {
        people: { file: "people.json", kind: "data" as const, items: true },
        blog: { dir: "blog", url: "/blog/[slug]", references: { author: "people", reviewers: "people" } },
        ...Object.fromEntries(Object.keys(extra).map((k) => [k, { dir: k, kind: "data" as const, references: { owner: "people", post: "blog" } }])),
      },
    });
    expect((await compile(app(files), config())).content.collections.blog!.entries).toHaveLength(1);
    // a post that names nobody, and a data file that names a post and a person that are not there
    const broken = app({
      ...files,
      "blog/second.md": "---\ntitle: Second\nauthor: linus\nreviewers: [grace, 7]\n---\n\nHi.\n",
      "projects/site.yaml": "owner: nobody\npost: hello\n",
      "projects/app.yaml": "owner: ada\npost: gone\n",
      "projects/free.yaml": "name: no references at all\n",
    });
    expect(await problemsOf(compile(broken, config({ projects: "" })))).toEqual([
      'blog/second.md: author names "linus", and the collection people has no entry with that slug',
      "blog/second.md: reviewers is a reference to the collection people: the slug of an entry, or a list of slugs, and it holds a number",
      // a collection's fields in the order content.ts names them: every owner, then every post
      'projects/site.yaml: owner names "nobody", and the collection people has no entry with that slug',
      'projects/app.yaml: post names "gone", and the collection blog has no entry with that slug',
    ]);
    expect(() => checkContentShape({ collections: { blog: { dir: "blog", references: { author: "people" } } } })).toThrow('references.author names "people", which is no collection of content.ts');
    expect(() => checkContentShape({ collections: { blog: { dir: "blog", references: ["people"] } } })).toThrow('references is { field: "collection" }');
  });

  test("a collection of one site answers that site, and two sites may each have an entry of one name", async () => {
    const root = app({ "react/pricing.json": '{ "price": 1 }', "vue/pricing.json": '{ "price": 2 }' });
    const config = { collections: { "facts-react": { dir: "react", kind: "data" as const, site: "react" }, "facts-vue": { dir: "vue", kind: "data" as const, site: "vue" } } };
    const built = await compile(root, config, { sites: ["react", "vue"] });
    expect(built.content.collections["facts-vue"]!.sites).toEqual(["vue"]);
    install(root, built);
    expect(content.getCollection("facts-vue", { site: "vue" })).toHaveLength(1);
    expect(content.getCollection("facts-vue", { site: "react" })).toEqual([]);
    expect(content.getEntry("facts-react", "pricing", { site: "vue" })).toBeUndefined();
    expect(await problemsOf(compile(root, config, { sites: ["react"] }))).toEqual(['content.ts: collections.facts-vue.site names "vue", and sites.ts has react']);
  });

  test("what is not data is said by its file: bad syntax, a list without items, a schema's refusal, two of one slug", async () => {
    const root = app({
      "data/bad.json": '{ "a": ',
      "data/bad.yaml": "a: [1, 2\nb: }\n",
      "data/bad.toml": "a = = 1\n",
      "data/list.json": "[1, 2]",
      "data/word.json": '"just a string"',
      "data/same.json": "{}",
      "data/same.yaml": "{}\n",
      "data/has space.json": "{}",
    });
    const problems = await problemsOf(compile(root, { collections: { things: { dir: "data", kind: "data" } } }));
    expect(problems.filter((p) => p.startsWith("data/bad.json")).join()).toMatch(/^data\/bad\.json(:\d+)?: is not JSON: /);
    expect(problems.some((p) => /^data\/bad\.yaml(:\d+)?: is not YAML: /.test(p))).toBe(true);
    expect(problems.some((p) => /^data\/bad\.toml(:\d+)?: is not TOML: /.test(p))).toBe(true);
    expect(problems).toContain("data/list.json: is a list, and an entry's data is an object - give the collection items: true to make an entry of each element, or a schema that returns one");
    expect(problems).toContain("data/word.json: is a string, and an entry's data is an object - a schema that returns one");
    expect(problems).toContain('data/has space.json: the name "has space" names an entry - use letters, digits, - _ . and ~, no spaces');
    expect(problems).toContain('data/same.yaml: has the slug "same", as data/same.json does - a slug names one entry');

    const runs = app({ "bench/a.json": '{ "capturedAt": 7, "results": [] }', "bench/b.json": '{ "capturedAt": "2026-01-01", "results": "none" }' });
    expect(await problemsOf(compile(runs, { collections: { runs: { dir: "bench", kind: "data", schema: runSchema } } }))).toEqual(["bench/a.json: capturedAt: Expected a time", "bench/b.json: results: Expected a list"]);
    const items = app({ "people.json": '{ "ada": {} }', "tags.json": '[{ "id": "a b" }, "x", { "id": "ok" }, { "id": "ok" }]' });
    expect(await problemsOf(compile(items, { collections: { people: { file: "people.json", kind: "data", items: true } } }))).toEqual(["people.json: the collection has items: true, and the file holds a object, not a list"]);
    expect(await problemsOf(compile(items, { collections: { tags: { file: "tags.json", kind: "data", items: true } } }))).toEqual([
      'tags.json[0]: its id "a b" names an entry - use letters, digits, - _ . and ~, no spaces or /',
      "tags.json[1]: is a string, and an entry's data is an object - a schema that returns one",
      'tags.json: has the slug "ok", as tags.json does - a slug names one entry',
    ]);
  });

  test("the hardening of a frontmatter holds for a file of data, at a file's size", async () => {
    const deep = (n: number) => "[".repeat(n) + "]".repeat(n);
    const root = app({
      "data/proto.json": '{ "a": { "__proto__": { "polluted": true } } }',
      "data/date.json": '{ "$borgoDate": "2026-01-01" }',
      "data/alias.yaml": "base: &b { a: 1 }\nagain: *b\n",
      "data/bomb.yaml": "a: &a [x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: [*b, *b, *b, *b, *b, *b, *b, *b, *b]\n",
      "data/deep.json": `{ "v": ${deep(MAX_DATA_DEPTH + 4)} }`,
      // a frontmatter may have ten thousand values; a run of a benchmark has many more
      "data/large.json": JSON.stringify({ rows: Array.from({ length: 30_000 }, (_, i) => ({ i, v: [i, i] })) }),
    });
    const problems = await problemsOf(compile(root, { collections: { things: { dir: "data", kind: "data" } } }));
    expect(problems).toEqual([
      "data/alias.yaml: repeats a value at again through an alias (*name) - write each value where it is used",
      expect.stringMatching(/^data\/bomb\.yaml: repeats a value at b\[0\] through an alias/),
      'data/date.json: has the key "$borgoDate" at the top, which the build does not take',
      expect.stringMatching(/^data\/deep\.json: is nested more than 64 deep at v/),
      'data/proto.json: has the key "__proto__" at a, which the build does not take',
    ]);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(dataRefusal({ a: [1, { b: null }] })).toBeNull();
    // a file larger than a collection's file may be is refused unread
    const big = app({ "data/big.json": `{ "s": "${"x".repeat(4 * 1024 * 1024)}" }` });
    expect((await problemsOf(compile(big, { collections: { things: { dir: "data", kind: "data" } } })))[0]).toMatch(/^data\/big\.json: is \d+ bytes - a file of a collection is at most 4 MiB$/);
  });

  test("the settings of prose are refused on data, and items on prose, where content.ts is written", () => {
    const shape = (col: Record<string, unknown>) => () => defineContent({ collections: { things: { dir: "data", kind: "data", ...col } as never } });
    for (const key of ["url", "languages", "split", "html", "externalLinks", "search", "imageSizes", "remoteImages", "headingIds", "link", "code"]) {
      expect(shape({ [key]: key === "url" ? "/x/[slug]" : true })).toThrow(`collections.things.${key} is a setting of a Markdown collection, and things is data`);
    }
    expect(shape({ items: "yes" })).toThrow("items is true or false");
    expect(shape({ kind: "csv" })).toThrow('kind is "markdown" or "data"');
    expect(() => checkContentShape({ collections: { blog: { dir: "blog", items: true } } })).toThrow('items is a setting of a data collection: give it kind: "data"');
    expect(() => checkContentShape({ collections: { people: { file: "people.md", kind: "data" } } })).toThrow("file is one .json, .jsonc, .yaml, .yml or .toml file");
    expect(() => checkContentShape({ collections: { blog: { file: "people.json" } } })).toThrow("file is one Markdown file");
    expect(() => checkContentShape({ collections: { blog: { dir: "blog", kind: "markdown" }, people: { file: "data/people.json", kind: "data", items: true, site: "react" } } })).not.toThrow();
  });

  test("borgo dev rebuilds on a file of data in a collection's folder, and on no other", () => {
    for (const file of ["bench/run.json", "bench/run.jsonc", "bench/people.yaml", "bench/people.yml", "bench/site.toml"]) expect(watchedSide(file, ["bench"])).toBe("app");
    expect(watchedSide("data/people.json", ["data/people.json"])).toBe("app");
    expect(watchedSide("data/other.json", ["data/people.json"])).not.toBe("app");
    expect(watchedSide("elsewhere/run.yaml", ["bench"])).not.toBe("app");
  });
});

// the types: a data collection's entries are ContentDataEntry of its schema's
// output, a Markdown collection's are ContentEntry as before. Held by tsc
describe("CollectionsOf", () => {
  test("says which collections are data, and what each one's data is", () => {
    const declared = defineContent({
      collections: {
        blog: { dir: "blog", schema: runSchema },
        runs: { dir: "bench", kind: "data", schema: runSchema },
        loose: { dir: "loose", kind: "data" },
      },
    });
    type Declared = CollectionsOf<typeof declared>;
    const blog: Declared["blog"] = { captured: new Date(0), best: 1, apps: [] };
    const runs: Declared["runs"] = null as unknown as ContentDataOf<Run>;
    const loose: Declared["loose"] = null as unknown as ContentDataOf<Record<string, unknown>>;
    // @ts-expect-error a Markdown collection's data is not marked as data
    const wrong: Declared["blog"] = null as unknown as ContentDataOf<Run>;
    const entry: ContentDataEntry<Run> = { collection: "runs", slug: "a", id: "a", file: "bench/a.json", data: blog };
    // @ts-expect-error an entry of data has no html
    entry.html;
    const prose = {} as ContentEntry<Run>;
    expect([runs, loose, wrong] as unknown[]).toEqual([null, null, null]);
    expect(typeof prose.html).toBe("undefined");
    expect(entry.data.best).toBe(1);
  });
});
