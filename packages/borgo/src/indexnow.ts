// `borgo indexnow`: the addresses of the deployed sitemap handed to IndexNow,
// which passes them on to the search engines that take part in it. Run by
// hand, after a deploy: nothing in a build, a server or an export calls it,
// and it reaches no host but the site's own origin and the endpoint.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { banner, c, g } from "./colors";
import { indexNowKeyPath, indexNowKeyRefusal, originRefusal } from "./sitemap";

export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
// what one request may carry, by the protocol
export const INDEXNOW_BATCH = 10_000;
// what borgo reads of one sitemap file: the protocol's own limit, and one byte
const SITEMAP_BYTES = 50 * 1024 * 1024;
// the parts of an index borgo follows: more is not a sitemap borgo wrote
const MAX_PARTS = 1_000;
export const STATE_FILE = ".borgo/indexnow.json";

export type IndexNowArgv =
  | { ok: true; all: boolean; dryRun: boolean; endpoint: string; help: boolean }
  | { ok: false; reason: string };

export const INDEXNOW_USAGE = "borgo indexnow [--all] [--dry-run] [--endpoint https://www.bing.com/indexnow]";

export function parseIndexNowArgv(argv: readonly string[]): IndexNowArgv {
  let all = false;
  let dryRun = false;
  let endpoint = INDEXNOW_ENDPOINT;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--tailwind" || arg === "--debug") continue;
    if (arg === "--all") all = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--endpoint" || arg.startsWith("--endpoint=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!value) return { ok: false, reason: "--endpoint needs an address" };
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return { ok: false, reason: `--endpoint ${JSON.stringify(value)} is not an address` };
      }
      // the key travels in the body: never in clear text
      if (url.protocol !== "https:" || url.username || url.password) return { ok: false, reason: "--endpoint is an https address, such as https://www.bing.com/indexnow" };
      endpoint = url.href;
    } else return { ok: false, reason: arg.startsWith("-") ? `unknown option "${arg}"` : `unexpected argument "${arg}"` };
  }
  return { ok: true, all, dryRun, endpoint, help };
}

export type Listed = { loc: string; lastmod?: string };

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

// how long one request may take, the sitemap's, the key's or a batch's: a
// host that stops answering stops the command, it does not hold it forever
export const INDEXNOW_TIMEOUT_MS = 30_000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
// a character reference past unicode, or a surrogate, is no character: U+FFFD,
// as an XML reader would refuse it and fromCodePoint would throw
const codePoint = (n: number) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "�");
export const unescapeXml = (s: string) =>
  s.trim().replace(/&(amp|lt|gt|quot|apos|#\d{1,8}|#x[0-9a-fA-F]{1,8});/g, (_, e: string) =>
    e[0] === "#" ? codePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e]!,
  );

// the text inside every <tag>...</tag>, found with indexOf: linear however
// many openers the file holds without a closer. An opener is <tag> or <tag
// followed by a space and attributes; <tagname> of another tag is not one
export function blocks(xml: string, tag: string): string[] {
  const out: string[] = [];
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    if (start < 0) return out;
    const after = xml[start + open.length];
    if (after !== ">" && after !== " " && after !== "\t" && after !== "\n" && after !== "\r") {
      at = start + open.length;
      continue;
    }
    const bodyAt = xml.indexOf(">", start + open.length);
    if (bodyAt < 0) return out;
    const end = xml.indexOf(close, bodyAt + 1);
    // no closer after this opener: none after any later one either
    if (end < 0) return out;
    out.push(xml.slice(bodyAt + 1, end));
    at = end + close.length;
  }
}

const field = (block: string, tag: string) => {
  const found = blocks(block, tag)[0];
  return found === undefined ? undefined : unescapeXml(found);
};

// a body read up to the limit and no further: a declared length over it is
// refused before a byte is read, and a stream that runs past it is cut
export async function readLimited(res: Response, limit: number, what: string): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${what} is over ${limit} bytes`);
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new Error(`${what} is over ${limit} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

// a file of the origin, read whole up to the limit; a redirect is refused,
// since it could lead anywhere
async function readText(url: string, fetcher: Fetcher, limit: number, timeout: number): Promise<string> {
  const res = await fetcher(url, { redirect: "manual", headers: { Accept: "application/xml, text/plain;q=0.9" }, signal: AbortSignal.timeout(timeout) });
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${url} answered ${res.status}${res.status >= 300 && res.status < 400 ? " (a redirect: name the address it leads to as the origin)" : ""}`);
  }
  return new TextDecoder().decode(await readLimited(res, limit, url));
}

const sameOrigin = (url: string, origin: string) => {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
};

// the addresses of the sitemap the site serves now, its parts followed when
// it is an index. Only addresses of the origin: a sitemap is about its own site
export async function readLiveSitemap(origin: string, fetcher: Fetcher = fetch, timeout = INDEXNOW_TIMEOUT_MS): Promise<Listed[]> {
  const root = `${origin}/sitemap.xml`;
  const first = await readText(root, fetcher, SITEMAP_BYTES, timeout);
  const parts = blocks(first, "sitemap").map((b) => field(b, "loc")).filter((loc): loc is string => !!loc);
  const files = parts.length ? parts : null;
  if (files && files.length > MAX_PARTS) throw new Error(`${root} is an index of ${files.length} files, over the ${MAX_PARTS} borgo follows`);
  const texts = files ? [] : [first];
  for (const part of files ?? []) {
    if (!sameOrigin(part, origin)) throw new Error(`${root} names ${part}, which is not of ${origin}`);
    texts.push(await readText(part, fetcher, SITEMAP_BYTES, timeout));
  }
  const out: Listed[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const block of blocks(text, "url")) {
      const loc = field(block, "loc");
      if (!loc || !sameOrigin(loc, origin) || seen.has(loc)) continue;
      seen.add(loc);
      const lastmod = field(block, "lastmod");
      out.push(lastmod ? { loc, lastmod } : { loc });
    }
  }
  return out;
}

export type State = { origin: string; submitted: Record<string, string> };

export function readState(root: string, origin: string): State {
  const file = join(root, STATE_FILE);
  if (!existsSync(file)) return { origin, submitted: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as State;
    if (parsed && parsed.origin === origin && parsed.submitted && typeof parsed.submitted === "object") return parsed;
  } catch {
    // a file nobody can read is a file that says nothing was sent
  }
  return { origin, submitted: {} };
}

function writeState(root: string, state: State) {
  const file = join(root, STATE_FILE);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, file);
}

// what has not been sent as it is now: an address never sent, or one whose
// lastmod moved since. Everything with all
export function changedUrls(listed: readonly Listed[], state: State, all: boolean): Listed[] {
  return all ? [...listed] : listed.filter((u) => state.submitted[u.loc] !== (u.lastmod ?? ""));
}

export type Submission = { batches: number; sent: number; statuses: number[] };

// the addresses in batches of the protocol's size, one POST each. A batch the
// endpoint refuses stops the rest: the next run sends them, and that one again
export async function submit(
  { endpoint, origin, key, urls, batch = INDEXNOW_BATCH, timeout = INDEXNOW_TIMEOUT_MS }: { endpoint: string; origin: string; key: string; urls: readonly string[]; batch?: number; timeout?: number },
  fetcher: Fetcher = fetch,
  sent: (urls: readonly string[]) => void = () => {},
): Promise<Submission> {
  const out: Submission = { batches: 0, sent: 0, statuses: [] };
  for (let at = 0; at < urls.length; at += batch) {
    const urlList = urls.slice(at, at + batch);
    const res = await fetcher(endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host: new URL(origin).host, key, keyLocation: `${origin}${indexNowKeyPath(key)}`, urlList }),
    });
    out.statuses.push(res.status);
    if (res.status !== 200 && res.status !== 202) {
      const why = new TextDecoder().decode(await readLimited(res, 4096, endpoint).catch(() => new Uint8Array())).slice(0, 200).trim();
      throw new Error(`${endpoint} answered ${res.status} to a batch of ${urlList.length}${why ? `: ${why}` : ""} - ${STATUS_WORDS[res.status] ?? "nothing more was sent"}`);
    }
    out.batches++;
    out.sent += urlList.length;
    sent(urlList);
  }
  return out;
}

const STATUS_WORDS: Record<number, string> = {
  400: "the request was malformed",
  403: "the key is not valid: the key file at the origin does not hold it",
  422: "an address is not of the origin, or the key does not match it",
  429: "too many requests: try again later",
};

export type IndexNowRun = {
  root?: string;
  fetcher?: Fetcher;
  log?: (line: string) => void;
  // for tests: the configuration, as the build would read it from sitemap.ts and i18n.ts
  read?: () => Promise<{ origin: string | null; key: string | null }>;
  batch?: number;
  // for tests: how long one request may take
  timeout?: number;
};

async function readConfig(root: string): Promise<{ origin: string | null; key: string | null }> {
  const { readSiteFiles, readI18n } = await import("./build");
  const { sitemap } = await readSiteFiles(root);
  if (!sitemap) return { origin: null, key: null };
  const i18n = await readI18n(root);
  // the sitemap's own chain: sitemap.ts, then i18n.ts, then BORGO_ORIGIN of
  // this shell - the origin the deployed sitemap was written under
  const { runtimeOrigin, siteOrigin } = await import("./metadata-routes");
  const origin = siteOrigin(sitemap.origin, i18n, runtimeOrigin());
  return { origin, key: sitemap.indexNow?.key ?? null };
}

// the command: read the configuration, the live sitemap and what was sent
// before; check the key file is served; send what changed, or say what
// would be sent
export async function indexNow(argv: readonly string[], run: IndexNowRun = {}): Promise<number> {
  const log = run.log ?? ((line: string) => console.log(line));
  const root = run.root ?? process.cwd();
  const fetcher = run.fetcher ?? fetch;
  log(`\n  ${banner("indexnow")}\n`);
  const parsed = parseIndexNowArgv(argv);
  if (!parsed.ok || parsed.help) {
    if (!parsed.ok) log(`  ${c.red(g.err)} ${parsed.reason}`);
    log(`  usage: ${INDEXNOW_USAGE}\n`);
    return parsed.ok ? 0 : 1;
  }
  const fail = (line: string) => (log(`  ${c.red(g.err)} ${line}\n`), 1);
  let config: { origin: string | null; key: string | null };
  try {
    config = await (run.read ?? (() => readConfig(root)))();
  } catch (error) {
    return fail((error as Error).message);
  }
  if (!config.key) return fail("sitemap.ts names no IndexNow key - add indexNow: { key } to defineSitemap, deploy, then run this");
  const keyWhy = indexNowKeyRefusal(config.key);
  if (keyWhy) return fail(`sitemap.ts: indexNow.key ${keyWhy}`);
  if (!config.origin) return fail("no origin - set origin in sitemap.ts or in i18n.ts, or BORGO_ORIGIN in this shell as where the app runs");
  const originWhy = originRefusal(config.origin);
  if (originWhy) return fail(`origin ${originWhy}`);
  const { origin, key } = config as { origin: string; key: string };

  // IndexNow checks the key at the origin: a key the site does not serve yet
  // is refused there for every address sent with it
  const keyUrl = `${origin}${indexNowKeyPath(key)}`;
  let served = "";
  try {
    served = (await readText(keyUrl, fetcher, 1024, run.timeout ?? INDEXNOW_TIMEOUT_MS)).trim();
  } catch (error) {
    served = `(${(error as Error).message})`;
  }
  if (served !== key) {
    const line = `${keyUrl} does not answer the key ${served.startsWith("(") ? served : "- it answers something else"}: deploy the build with indexNow in sitemap.ts first`;
    if (!parsed.dryRun) return fail(line);
    log(`  ${c.yellow("!")} ${line}`);
  }

  let listed: Listed[];
  try {
    listed = await readLiveSitemap(origin, fetcher, run.timeout ?? INDEXNOW_TIMEOUT_MS);
  } catch (error) {
    return fail(`the sitemap could not be read: ${(error as Error).message}`);
  }
  const state = readState(root, origin);
  const changed = changedUrls(listed, state, parsed.all);
  log(`  ${c.sage(g.ok)} ${listed.length} address${listed.length === 1 ? "" : "es"} in ${origin}/sitemap.xml, ${changed.length} ${parsed.all ? "to send (--all)" : "new or changed since the last run"}`);
  if (!changed.length) {
    log("");
    return 0;
  }
  const urls = changed.map((u) => u.loc);
  const batch = run.batch ?? INDEXNOW_BATCH;
  if (parsed.dryRun) {
    for (const url of urls.slice(0, 10)) log(`    ${c.dim(url)}`);
    if (urls.length > 10) log(`    ${c.dim(`and ${urls.length - 10} more`)}`);
    log(`  ${c.dim(g.dot)} --dry-run: nothing sent to ${parsed.endpoint}, ${Math.ceil(urls.length / batch)} request${urls.length > batch ? "s" : ""} it would have been\n`);
    return 0;
  }
  const lastmod = new Map(changed.map((u) => [u.loc, u.lastmod ?? ""]));
  try {
    const result = await submit({ endpoint: parsed.endpoint, origin, key, urls, batch, timeout: run.timeout ?? INDEXNOW_TIMEOUT_MS }, fetcher, (done) => {
      for (const url of done) state.submitted[url] = lastmod.get(url) ?? "";
      writeState(root, state);
    });
    log(`  ${c.sage(g.ok)} sent ${result.sent} to ${parsed.endpoint} in ${result.batches} request${result.batches === 1 ? "" : "s"} (${result.statuses.join(", ")})\n`);
    return 0;
  } catch (error) {
    return fail((error as Error).message);
  }
}
