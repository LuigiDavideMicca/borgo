// content.ts at the app root: folders of Markdown, each a collection. The
// build reads every file once, checks its frontmatter against the schema the
// app chose, renders it to HTML, checks its links and writes the result into
// .borgo/content.json; loaders read it through `content`, which never touches
// a Markdown file at request time. This module is browser-safe on purpose:
// pages import "borgo-framework" into the client bundle, and `content` is
// reached only from loaders, which the client bundle drops.
import type { FeedItem } from "./feeds";
import type { LlmsLink } from "./llms";
// declared in index.ts, where an app's declaration merging reaches it
import type { ContentCollections } from "./index";
import type { SitemapEntry } from "./sitemap";
import { trimTrailingSlashes } from "./router";

// The Standard Schema interface (https://standardschema.dev), as its authors
// ask a consumer to carry it: copied, not depended on. zod, valibot and
// arktype implement it, and any of them validates a collection's frontmatter.
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}
export declare namespace StandardSchemaV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>;
    readonly types?: Types<Input, Output> | undefined;
  }
  export type Result<Output> = SuccessResult<Output> | FailureResult;
  export interface SuccessResult<Output> {
    readonly value: Output;
    readonly issues?: undefined;
  }
  export interface FailureResult {
    readonly issues: ReadonlyArray<Issue>;
  }
  export interface Issue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
  }
  export interface PathSegment {
    readonly key: PropertyKey;
  }
  export interface Types<Input = unknown, Output = Input> {
    readonly input: Input;
    readonly output: Output;
  }
  export type InferInput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["input"];
  export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["output"];
}

// what an entry is told of itself when its address is computed
export type ContentUrlContext = { slug: string; lang?: string; data: Record<string, unknown> };

// A fenced block of code, as the `code` of a collection is handed it
export type ContentFence = {
  // the first word of the info string, in lower case: "tsx"; "" for none
  lang: string;
  // title=, file= or filename= of the info string
  title?: string;
  // every key=value of the info string: ```tsx fw=react title="App.tsx" is { fw: "react", title: "App.tsx" }
  meta: Readonly<Record<string, string>>;
  // the info string as written, after the fence
  info: string;
  // the code as written, without its last line break
  code: string;
  // the html borgo writes for the block, escaped and coloured: return it wrapped, or something else
  html: string;
  // the fences that follow one another with nothing between them, this one
  // among them, in order - a set of tabs is one such run - and where this one is
  group: ReadonlyArray<{ lang: string; title?: string; meta: Readonly<Record<string, string>>; info: string }>;
  index: number;
  // the file, from the app root, and the line the fence opens at
  file: string;
  line: number;
};

// A heading a file is split at, as the `entry` of `split` is handed it
export type ContentSplitHeading = {
  // the heading as a reader sees it: "1.4.0 (2026-12-09)"
  text: string;
  // and as it is written: "[1.4.0](https://example.com/compare/v1.3.0...v1.4.0) (2026-12-09)"
  raw: string;
  // the id the heading would have had, unique in the file
  id: string;
  // its place among the headings the file is split at, from 0
  index: number;
  // the file's own slug, and its frontmatter as written
  slug: string;
  data: Record<string, unknown>;
};

export type ContentSplit = {
  // the level of the headings an entry starts at: 2 for ##
  level: 1 | 2 | 3 | 4 | 5 | 6;
  // what the entry under a heading is: its slug, its title and data added to
  // the file's frontmatter before the schema reads it. null or undefined
  // leaves the section out. Absent, the slug is the heading's id and the title its text
  entry?: (heading: ContentSplitHeading) => { slug?: string; title?: string; data?: Record<string, unknown> } | null | undefined;
};

export type ContentExternalLinks = {
  // the rel of a link to another site: "noopener noreferrer", "nofollow"
  rel?: string;
  // "_blank" opens it in a new tab; rel then says noopener whether it was written or not
  target?: "_blank";
};

export type CollectionConfig<S extends StandardSchemaV1 = StandardSchemaV1> = {
  // what the files are: "markdown" when absent, prose rendered to html; or
  // "data" - .json, .jsonc, .yaml, .yml and .toml files, each an entry that is
  // its data and nothing else: no html, no title, no address
  kind?: "markdown" | "data";
  // in a data collection: each file is a list, and every element of it an
  // entry, named by its id (or slug) field, or by its place in the list
  items?: boolean;
  // fields of an entry's data that name entries of another collection by
  // their slug - { author: "people" } - one or a list of them: a name the
  // other collection does not have fails the build at the file
  references?: Readonly<Record<string, string>>;
  // the folder of Markdown files, from the app root: "content/blog", or "../docs".
  // Either this or file
  dir?: string;
  // one Markdown file, from the app root, as a collection of its own:
  // "../CHANGELOG.md". Its slug is its name, and with split it is many entries
  file?: string;
  // in an app with sites.ts: the site, or the sites, the collection is on.
  // Two collections on different sites may hold the same addresses - a
  // /docs/getting-started each - and a link is checked against the entries
  // of its own site. Absent, the collection is on every site
  site?: string | readonly string[];
  // one file, several entries: a new entry at every heading of this level - 2
  // for ## - or { level, entry } to name each one. A CHANGELOG.md, a release an entry
  split?: 1 | 2 | 3 | 4 | 5 | 6 | ContentSplit;
  // what a link to another site carries: its rel, and a target. Absent, such
  // a link is written as any other is
  externalLinks?: ContentExternalLinks;
  // the html of a fenced block of code, or undefined for borgo's own. What it
  // returns is written as it is: escape what it takes from the code
  code?: (fence: ContentFence) => string | undefined;
  // checks and types the frontmatter; without one, data is the frontmatter as written
  schema?: S;
  // the entry's address: a page's pattern with [slug] or [...slug] - "/blog/[slug]" -
  // or a function of the entry. In a collection with languages the pattern is
  // written without the language, as i18n.href names a page of pages/[lang]/
  url?: string | ((entry: ContentUrlContext) => string);
  // the languages of i18n.ts: an entry's language is its first folder,
  // content/blog/it/ciao.md, or the lang field of its frontmatter
  languages?: boolean;
  // files left out, as globs from dir: "README.md", "drafts/**". A file or
  // folder whose name starts with _ or . is always left out
  exclude?: readonly string[];
  // raw HTML in the Markdown: false shows it as text. true keeps the tags of a
  // short list - details, kbd, sub, sup and the like - with their safe
  // attributes; a list of tag names keeps those instead. Scripts, styles,
  // event handlers and javascript: addresses are never kept
  html?: boolean | readonly string[];
  // a search index of the collection, one per language, served from /assets
  search?: boolean;
  // the <img sizes> of an image of the collection: how wide the prose shows it
  imageSizes?: string;
  // an image of another site, ![](https://...): "allow" it, "warn" at build, or
  // "refuse" it - a page that loads one tells that site who reads it. "warn" when absent
  remoteImages?: "allow" | "warn" | "refuse";
  // the ids of the headings: "github", the ids GitHub gives them (accents
  // kept, a second one -1); "ascii", accents stripped and every other run of
  // characters a -, a second one -2 - the ids of a hand-written slugify a site
  // may already be linked by. "github" when absent
  headingIds?: "github" | "ascii";
  // the order getCollection returns; by file path when absent
  sort?: (a: ContentEntry<S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Record<string, unknown>>, b: ContentEntry<S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Record<string, unknown>>) => number;
  // the address of a relative link to a file that is no entry - an example
  // folder, a file of the repository - or undefined to refuse it
  link?: (link: { href: string; path: string; file: string }) => string | undefined;
};

export type ContentConfig = {
  collections: Record<string, CollectionConfig<any>>;
};

export type Content<C extends ContentConfig = ContentConfig> = C;

export type TocEntry = { id: string; text: string; depth: 2 | 3 };

export type ContentEntry<D = Record<string, unknown>> = {
  collection: string;
  // the file's path from the collection's folder, without its language folder and extension: "hello", "guide/start"
  slug: string;
  // its language, in a collection with languages
  lang?: string;
  // the file, from the app root
  file: string;
  // its address, when the collection has a url
  url?: string;
  // the frontmatter, as the schema returned it
  data: D;
  // the title of the frontmatter, or the first # heading of the Markdown, which is then left out of html
  title: string;
  // the description of the frontmatter, or the first paragraph as plain text, cut at 160 characters
  excerpt: string;
  html: string;
  // the ## and ### headings, with their ids
  toc: TocEntry[];
  words: number;
  // minutes of reading, at 220 words a minute; at least 1
  minutes: number;
  // the Markdown without its frontmatter, as written
  markdown: string;
  // language -> address of the same entry in every language it exists in, this one included
  alternates: Record<string, string>;
};

type DataOf<C> = C extends { schema: infer S extends StandardSchemaV1 } ? StandardSchemaV1.InferOutput<S> : Record<string, unknown>;

// An entry of a data collection: a file of JSON, YAML or TOML - or one
// element of a file that is a list - as the schema returned it. None of what
// a Markdown entry has beside its data: no html, no title, no address
export type ContentDataEntry<D = Record<string, unknown>> = {
  collection: string;
  // the file's path from the collection's folder without its extension, "people/ada"; of an element of a list, its id after it
  slug: string;
  // the last part of the slug: the file's name, or the element's id
  id: string;
  // the file, from the app root
  file: string;
  data: D;
};

// how CollectionsOf says a collection is data, for what `content` returns of it: a type alone
export type ContentDataOf<D> = { readonly "~borgo.data": D };

// the entries' data, collection by collection, of a defineContent result
export type CollectionsOf<C extends ContentConfig> = {
  [K in keyof C["collections"]]: C["collections"][K] extends { kind: "data" } ? ContentDataOf<DataOf<C["collections"][K]>> : DataOf<C["collections"][K]>;
};

type Known = keyof ContentCollections extends never ? string : Extract<keyof ContentCollections, string>;
type EntryOf<N> = N extends keyof ContentCollections
  ? ContentCollections[N] extends ContentDataOf<infer D>
    ? ContentDataEntry<D>
    : ContentEntry<ContentCollections[N]>
  : ContentEntry<Record<string, unknown>>;

// lang: the entries of one language. site: asked for a site of sites.ts - a
// collection that is on other sites answers with none of its entries
export type ContentQuery = { lang?: string; site?: string };

// what the build wrote, as the render service reads it
export type BuiltContent = {
  collections: Record<
    string,
    {
      entries: ContentEntry[];
      // language ("" for none) -> /assets/search-....json
      search: Record<string, string>;
      url: boolean;
      // the url's pattern, when it is one: under i18n, the language-free path the sitemap names
      pattern?: string;
      languages: boolean;
      // "data" for a data collection, whose entries are ContentDataEntry; absent for Markdown
      kind?: "data";
      // the sites of sites.ts the collection is on; absent, every one
      sites?: string[];
    }
  >;
};

const READER = Symbol.for("borgo.content");

// a Date of an entry's data, as .borgo/content.json carries it
export const CONTENT_DATE_KEY = "$borgoDate";

type Reader = () => BuiltContent;

function built(): BuiltContent {
  const read = (globalThis as { [READER]?: Reader })[READER];
  if (!read) {
    throw new Error(
      typeof window !== "undefined"
        ? "content is read on the server: call it in a loader, and hand the page what it needs"
        : "content is read by the render service, which loads what borgo build wrote - run borgo build, or call it from a loader",
    );
  }
  return read();
}

function collection(name: string): BuiltContent["collections"][string] {
  const all = built().collections;
  const found = Object.hasOwn(all, name) ? all[name] : undefined;
  if (!found) {
    const names = Object.keys(all);
    throw new Error(`content: no collection ${JSON.stringify(name)} in content.ts${names.length ? ` - it has ${names.map((n) => JSON.stringify(n)).join(", ")}` : ""}`);
  }
  return found;
}

// whether a collection is on the site a query asks for; every collection is, asked for none
const onSite = (c: BuiltContent["collections"][string], query?: { site?: string }) =>
  query?.site === undefined || !c.sites || c.sites.includes(query.site);

const NONE: ContentEntry[] = [];

const inLanguage = (entries: ContentEntry[], query?: ContentQuery) =>
  query?.lang === undefined ? entries : entries.filter((e) => e.lang === query.lang);

// a collection of pages: what a sitemap, a feed, llms.txt and a search index are made of
function prose(name: string, what: string): BuiltContent["collections"][string] {
  const c = collection(name);
  if (c.kind === "data") throw new Error(`content: ${JSON.stringify(name)} is a data collection, and has no ${what} - read it with getCollection and getEntry`);
  return c;
}

// the entries a query reads: of its site, then of its language
const read = (c: BuiltContent["collections"][string], query?: ContentQuery) => (onSite(c, query) ? inLanguage(c.entries, query) : NONE);

// a date of the frontmatter, for a feed or the sitemap: a Date, or a string as YAML wrote it
const dateOf = (value: unknown): Date | string | undefined =>
  value instanceof Date || (typeof value === "string" && value !== "") ? value : undefined;

// the html of an entry with every path of the site written under the origin:
// what a feed reader, with no page to resolve a path against, can follow
export function absolute(html: string, origin: string): string {
  return html
    .replace(/(\s(?:href|src)=")\/(?!\/)/g, `$1${origin}/`)
    .replace(/(\ssrcset=")([^"]*)"/g, (_, attr: string, list: string) => `${attr}${list.replace(/(^|,\s*)\/(?!\/)/g, `$1${origin}/`)}"`);
}

// a url pattern with the entry's slug in it: /blog/[slug] -> /blog/hello
export function fillPattern(pattern: string, slug: string): string {
  return pattern.replace(/\[(?:\.\.\.)?slug\]/, () => slug);
}

// the language-free path of an entry under i18n: what the sitemap names, and lists once per language
function sitemapPath(name: string, c: BuiltContent["collections"][string], entry: ContentEntry): { path: string; languages?: string[] } {
  if (!entry.lang) return { path: entry.url! };
  if (!c.pattern) throw new Error(`content: ${JSON.stringify(name)} computes its url with a function, and the sitemap of a collection with languages needs a pattern, "/blog/[slug]"`);
  const languages = c.entries.filter((e) => e.slug === entry.slug && e.lang).map((e) => e.lang!);
  return { path: fillPattern(c.pattern, entry.slug), languages };
}

export const content = {
  // the entries of a collection, in its order; of one language when lang is given
  // with site, in an app with sites.ts: none of them when the collection is another site's
  getCollection<N extends Known>(name: N, query?: ContentQuery): EntryOf<N>[] {
    return read(collection(name), query) as EntryOf<N>[];
  },
  // one entry by its slug, and its language in a collection with languages; undefined when there is none
  getEntry<N extends Known>(name: N, slug: string, query?: ContentQuery): EntryOf<N> | undefined {
    return read(collection(name), query).find((e) => e.slug === slug) as EntryOf<N> | undefined;
  },
  // the address of the collection's search index in a language: a file of /assets, for the browser to fetch
  searchIndex(name: Known, query?: ContentQuery): string {
    const c = prose(name, "search index");
    if (!onSite(c, query)) throw new Error(`content: ${JSON.stringify(name)} is on ${c.sites!.map((s) => JSON.stringify(s)).join(", ")}, and has no search index for the site ${JSON.stringify(query!.site)}`);
    const key = query?.lang ?? "";
    const url = c.search[key];
    if (!url) {
      if (Object.keys(c.search).length === 0) throw new Error(`content: ${JSON.stringify(name)} has no search index - give it search: true in content.ts`);
      throw new Error(`content: ${JSON.stringify(name)} has no search index${key ? ` in ${JSON.stringify(key)}` : ""} - it has ${Object.keys(c.search).map((k) => JSON.stringify(k || "(no language)")).join(", ")}`);
    }
    return url;
  },
  // sitemap.ts: entries: () => content.sitemap("blog"). One address per
  // entry, once per translation under i18n, its lastModified the updated or
  // date of the frontmatter
  sitemap(name: Known, query?: { site?: string }): SitemapEntry[] {
    const c = prose(name, "addresses to list");
    if (!c.url) throw new Error(`content: ${JSON.stringify(name)} has no url in content.ts, so its entries have no address to list`);
    const seen = new Set<string>();
    const out: SitemapEntry[] = [];
    for (const entry of onSite(c, query) ? c.entries : NONE) {
      const { path, languages } = sitemapPath(name, c, entry);
      if (seen.has(path)) continue;
      seen.add(path);
      const data = entry.data as Record<string, unknown>;
      const lastModified = dateOf(data.updated) ?? dateOf(data.date);
      out.push({ path, ...(languages ? { languages } : {}), ...(lastModified ? { lastModified } : {}) });
    }
    return out;
  },
  // llms.ts: sections: [{ title: "Docs", links: content.llms("docs") }]. A
  // link per entry, in the collection's order: its title, its address, its
  // excerpt, and its Markdown for /llms-full.txt, HTML comments taken out
  llms(name: Known, query?: ContentQuery): LlmsLink[] {
    const c = prose(name, "pages for llms.txt");
    if (!c.url) throw new Error(`content: ${JSON.stringify(name)} has no url in content.ts, so its entries have no address for llms.txt`);
    const line = (text: string) => text.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim();
    return read(c, query).map((entry) => {
      const description = line(entry.excerpt);
      return {
        title: line(entry.title),
        url: entry.url!,
        ...(description ? { description } : {}),
        content: entry.markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, "").trim(),
      };
    });
  },
  // feeds.ts: items: ({ lang }) => content.feed("blog", { lang }). Newest
  // first, from the date of the frontmatter, which every entry needs
  feed(name: Known, query?: ContentQuery & { limit?: number; origin?: string }): FeedItem[] {
    const c = prose(name, "items for a feed");
    const origin = query?.origin && trimTrailingSlashes(query.origin);
    if (origin !== undefined && !/^https?:\/\/[^/\s"'<>]+$/.test(origin)) throw new Error(`content.feed: origin ${JSON.stringify(query!.origin)} is a scheme and a host, https://example.com`);
    if (!c.url) throw new Error(`content: ${JSON.stringify(name)} has no url in content.ts, so its entries have no address for a feed`);
    const items = read(c, query).map((entry) => {
      const data = entry.data as Record<string, unknown>;
      const date = dateOf(data.date);
      if (!date) throw new Error(`content: ${entry.file} has no date in its frontmatter, and a feed item needs one`);
      const updated = dateOf(data.updated);
      return { title: entry.title, url: entry.url!, date, ...(updated ? { updated } : {}), summary: entry.excerpt, content: origin ? absolute(entry.html, origin) : entry.html };
    });
    const time = (d: Date | string) => (d instanceof Date ? d.getTime() : Date.parse(d));
    items.sort((a, b) => time(b.date) - time(a.date));
    return query?.limit === undefined ? items : items.slice(0, query.limit);
  },
};

// the shape, where content.ts is written. The files are read by the build
export function defineContent<const C extends ContentConfig>(config: C): Content<C> {
  checkContentShape(config, true);
  return config;
}

export const COLLECTION_NAME = /^[a-z][a-z0-9-]*$/;
// the files of a data collection
export const DATA_FILE = /\.(json|jsonc|ya?ml|toml)$/i;
// a site id, as sites.ts takes one
const SITE_ID = /^[a-z][a-z0-9-]{0,31}$/;

// also what the build asks of the module's data, its functions dropped
export function checkContentShape(config: unknown, withFunctions = false): void {
  const c = config as ContentConfig | null;
  if (!c || typeof c !== "object" || !c.collections || typeof c.collections !== "object" || Array.isArray(c.collections)) {
    throw new Error("content.ts: pass { collections: { blog: { dir: \"content/blog\" } } }");
  }
  const names = Object.keys(c.collections);
  if (names.length === 0) throw new Error("content.ts: collections is empty - name at least one");
  // every dir and file named so far: [path, collection, whether it is a file]
  const dirs: Array<[string, string, boolean]> = [];
  for (const name of names) {
    const at = `content.ts: collections.${name}`;
    if (!COLLECTION_NAME.test(name)) throw new Error(`content.ts: collection ${JSON.stringify(name)} is named in lower case letters, digits and -, starting with a letter`);
    const col = c.collections[name] as Record<string, unknown> | null;
    if (!col || typeof col !== "object") throw new Error(`${at} is { dir, schema?, url? }`);
    const known = ["kind", "items", "references", "dir", "file", "schema", "url", "languages", "site", "exclude", "split", "html", "externalLinks", "search", "imageSizes", "remoteImages", "headingIds", "sort", "link", "code"];
    const unknown = Object.keys(col).find((k) => !known.includes(k));
    if (unknown) throw new Error(`${at}.${unknown} is not a setting - the settings are ${known.join(", ")}`);
    const path = (value: unknown): value is string =>
      typeof value === "string" && value.trim() !== "" && !/[\\\0]/.test(value) && !value.startsWith("/") && !/^[a-z]:/i.test(value);
    if (col.kind !== undefined && col.kind !== "markdown" && col.kind !== "data") throw new Error(`${at}.kind is "markdown" or "data"`);
    const data = col.kind === "data";
    if (data) {
      // what renders, addresses and searches prose has nothing to say of a file of data
      const prose = ["url", "languages", "split", "html", "externalLinks", "search", "imageSizes", "remoteImages", "headingIds", "link", "code"].find((k) => col[k] !== undefined);
      if (prose) throw new Error(`${at}.${prose} is a setting of a Markdown collection, and ${name} is data - its entries are their data alone`);
      if (col.items !== undefined && typeof col.items !== "boolean") throw new Error(`${at}.items is true or false`);
    } else if (col.items !== undefined) throw new Error(`${at}.items is a setting of a data collection: give it kind: "data"`);
    if (col.references !== undefined) {
      const refs = col.references as Record<string, unknown> | null;
      if (!refs || typeof refs !== "object" || Array.isArray(refs)) throw new Error(`${at}.references is { field: "collection" }: { author: "people" }`);
      for (const [field, target] of Object.entries(refs)) {
        if (field === "" || field === "__proto__") throw new Error(`${at}.references names a field that is none`);
        if (typeof target !== "string" || !Object.hasOwn(c.collections, target)) {
          throw new Error(`${at}.references.${field} names ${JSON.stringify(target)}, which is no collection of content.ts - it has ${names.map((n) => JSON.stringify(n)).join(", ")}`);
        }
      }
    }
    if (col.file !== undefined) {
      if (col.dir !== undefined) throw new Error(`${at} has a dir and a file - a collection is a folder or one file`);
      if (data ? !path(col.file) || !DATA_FILE.test(col.file) : !path(col.file) || !/\.md$/i.test(col.file)) {
        throw new Error(data ? `${at}.file is one .json, .jsonc, .yaml, .yml or .toml file from the app root, written with /: "data/people.json"` : `${at}.file is one Markdown file from the app root, written with /: "../CHANGELOG.md"`);
      }
      if (col.exclude !== undefined) throw new Error(`${at}.exclude leaves files of a dir out, and this collection is one file`);
      const within = [...dirs].find(([d, , isFile]) => (isFile ? d === col.file : (col.file as string).startsWith(d + "/")));
      if (within) throw new Error(`${at}.file ${JSON.stringify(col.file)} is ${within[2] ? "the file" : "inside the dir"} of ${within[1]} - a file belongs to one collection`);
      dirs.push([col.file as string, name, true]);
    } else {
      if (!path(col.dir)) throw new Error(`${at}.dir is a folder from the app root, written with /: "content/blog" - or give it file, one Markdown file`);
      const dir = trimTrailingSlashes(col.dir);
      const other = dirs.find(([d, , isFile]) => (isFile ? d.startsWith(dir + "/") : d === dir || d.startsWith(dir + "/") || dir.startsWith(d + "/")));
      if (other) throw new Error(`${at}.dir ${JSON.stringify(col.dir)} overlaps the ${other[2] ? "file" : "dir"} of ${other[1]} - a file belongs to one collection`);
      dirs.push([dir, name, false]);
    }
    if (col.site !== undefined) {
      const list = typeof col.site === "string" ? [col.site] : col.site;
      if (!Array.isArray(list) || list.length === 0 || list.some((s) => typeof s !== "string" || !SITE_ID.test(s)) || new Set(list).size !== list.length) {
        throw new Error(`${at}.site is the id of a site of sites.ts, or a list of them: "react", ["react", "vue"]`);
      }
    }
    if (col.split !== undefined) {
      const split = col.split as number | { level?: unknown; entry?: unknown } | null;
      const level = typeof split === "number" ? split : split && typeof split === "object" ? split.level : undefined;
      if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6) throw new Error(`${at}.split is the level of the headings an entry starts at, 2 for ##, or { level, entry }`);
      if (split && typeof split === "object") {
        const extra = Object.keys(split).find((k) => k !== "level" && k !== "entry");
        if (extra) throw new Error(`${at}.split.${extra} is not a setting - level and entry are`);
        if (split.entry !== undefined && typeof split.entry !== "function") throw new Error(`${at}.split.entry is a function of the heading`);
      }
    }
    if (col.externalLinks !== undefined) {
      const ext = col.externalLinks as { rel?: unknown; target?: unknown } | null;
      if (!ext || typeof ext !== "object" || Array.isArray(ext)) throw new Error(`${at}.externalLinks is { rel?, target? }`);
      const extra = Object.keys(ext).find((k) => k !== "rel" && k !== "target");
      if (extra) throw new Error(`${at}.externalLinks.${extra} is not a setting - rel and target are`);
      if (ext.rel !== undefined && (typeof ext.rel !== "string" || !/^[a-z]+(-[a-z]+)*( [a-z]+(-[a-z]+)*)*$/.test(ext.rel))) {
        throw new Error(`${at}.externalLinks.rel is link types in lower case, separated by one space: "noopener noreferrer"`);
      }
      if (ext.target !== undefined && ext.target !== "_blank") throw new Error(`${at}.externalLinks.target is "_blank", or left out`);
    }
    if (col.url !== undefined) {
      if (typeof col.url === "string") {
        const why = urlPatternRefusal(col.url);
        if (why) throw new Error(`${at}.url ${JSON.stringify(col.url)} ${why}`);
      } else if (typeof col.url !== "function") throw new Error(`${at}.url is a pattern, "/blog/[slug]", or a function of the entry`);
    }
    if (col.languages !== undefined && typeof col.languages !== "boolean") throw new Error(`${at}.languages is true or false`);
    if (col.exclude !== undefined && (!Array.isArray(col.exclude) || col.exclude.some((g) => typeof g !== "string" || g === ""))) {
      throw new Error(`${at}.exclude is a list of globs from dir: ["README.md", "drafts/**"]`);
    }
    if (col.html !== undefined && typeof col.html !== "boolean") {
      if (!Array.isArray(col.html) || col.html.some((t) => typeof t !== "string" || !/^[a-z][a-z0-9]*$/.test(t))) {
        throw new Error(`${at}.html is true, false or a list of tag names in lower case: ["details", "summary"]`);
      }
      const refused = col.html.find((t: string) => NEVER_KEPT.has(t));
      if (refused) throw new Error(`${at}.html names <${refused}>, which is never kept: it runs code, loads a page or takes over the document`);
    }
    if (col.remoteImages !== undefined && !["allow", "warn", "refuse"].includes(col.remoteImages as string)) throw new Error(`${at}.remoteImages is "allow", "warn" or "refuse"`);
    if (col.headingIds !== undefined && col.headingIds !== "github" && col.headingIds !== "ascii") throw new Error(`${at}.headingIds is "github" or "ascii"`);
    if (col.search !== undefined && typeof col.search !== "boolean") throw new Error(`${at}.search is true or false`);
    if (col.imageSizes !== undefined && (typeof col.imageSizes !== "string" || col.imageSizes.trim() === "" || /[<>"]/.test(col.imageSizes))) {
      throw new Error(`${at}.imageSizes is an <img sizes> value: "(min-width: 48rem) 48rem, 100vw"`);
    }
    // functions are dropped when the build reads the module's data: absent there is not a mistake
    for (const fn of ["sort", "link", "code"] as const) {
      if (col[fn] !== undefined && typeof col[fn] !== "function") throw new Error(`${at}.${fn} is a function`);
    }
    if (withFunctions && col.schema !== undefined) {
      const s = col.schema as { "~standard"?: { version?: unknown; validate?: unknown } } | null;
      if (!s || typeof s !== "object" && typeof s !== "function" || !s["~standard"] || s["~standard"].version !== 1 || typeof s["~standard"].validate !== "function") {
        throw new Error(`${at}.schema is a Standard Schema - a schema of zod, valibot or arktype`);
      }
    }
  }
}

// tags that run code, load another document, or change how the rest of the page is read
export const NEVER_KEPT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "link", "meta",
  "form", "input", "button", "textarea", "select", "option", "svg", "math", "template", "noscript",
  "title", "head", "body", "html", "xmp", "plaintext", "noembed", "noframes", "portal", "dialog",
]);

export function urlPatternRefusal(pattern: string): string | null {
  if (!pattern.startsWith("/") || pattern.startsWith("//")) return "must be a path starting with /";
  if (/[?#\\\s]/.test(pattern)) return "is a path only - no query, fragment, backslash or space";
  if (pattern.startsWith("/[lang]")) return "is written without the language: a collection with languages takes its addresses from i18n.ts";
  const params = pattern.match(/\[[^\]]*\]+/g) ?? [];
  const slug = params.filter((p) => p === "[slug]" || p === "[...slug]");
  if (slug.length !== 1 || params.length !== 1) return "names the entry with one [slug] or [...slug], and no other param";
  if (pattern.includes("[...slug]") && !pattern.endsWith("[...slug]")) return "has [...slug] in the middle - it is the last segment";
  return null;
}
