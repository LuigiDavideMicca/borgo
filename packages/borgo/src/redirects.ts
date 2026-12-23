// The redirect table: redirects.ts at the app root exports one, the build
// checks it against the pages and hands it to the go front, which answers it
// after the files of public/ and before any cached copy or render.
import { bracketsToParams, catchAll, compareRoutes, matchRoute } from "./router";

export type RedirectStatus = 301 | 302 | 307 | 308;

export type Redirect = {
  // an address as pages are named: /old, /blog/[slug], /docs/[...path]
  from: string;
  // where it goes, reusing the params of from; a path, or http(s)://host/...
  to: string;
  status: RedirectStatus;
  // from is also the address of a page, and the redirect wins on purpose
  override?: boolean;
  // false: the request's query is not carried to to - an old address whose
  // query a new one has no use for, such as an image's cache-busting hash
  keepQuery?: boolean;
};

// what the build hands the front: from as a route pattern, in the order a
// request tries them
export type CompiledRedirect = { from: string; to: string; status: RedirectStatus; override?: true; keepQuery?: false };

const STATUSES: readonly number[] = [301, 302, 307, 308];
export const RESERVED_PATHS = ["/api", "/__borgo", "/assets", "/healthz", "/readyz", "/metrics", "/ws", "/_theme"];
const TO_PARAM = /\[\[\.\.\.(\w+)\]\]|\[\.\.\.(\w+)\]|\[(\w+)\]/g;

const where = (i: number, r: { from?: unknown }) =>
  `redirects[${i}]${typeof r?.from === "string" ? ` (${JSON.stringify(r.from)})` : ""}`;

// one entry, on its own: the checks that need no page and no other entry
function checkEntry(r: Redirect, i: number): CompiledRedirect {
  const at = where(i, r);
  if (!r || typeof r !== "object") throw new Error(`redirects[${i}] is not an object { from, to, status }`);
  const { from, to, status, override, keepQuery } = r;
  if (typeof from !== "string" || !from.startsWith("/")) throw new Error(`${at}: from must be a path starting with /`);
  if (from !== "/" && (from.endsWith("/") || from.includes("//"))) throw new Error(`${at}: from has an empty segment - write it as /a/b, with no doubled or trailing slash`);
  if (/[?#\\\s\u0000-\u001f\u007f]/.test(from)) throw new Error(`${at}: from is a path only - no query, fragment, backslash, space or control character`);
  if (from.split("/").some((s) => s === "." || s === "..")) throw new Error(`${at}: from has a dot segment`);
  if (RESERVED_PATHS.some((p) => from === p || from.startsWith(p + "/"))) {
    throw new Error(`${at}: ${from.split("/").slice(0, 2).join("/")} is borgo's own and is never redirected`);
  }
  if (from.split("/").some((s) => s.startsWith(":"))) throw new Error(`${at}: a segment starting with : - params are written [name]`);
  if (from.includes("%")) throw new Error(`${at}: from is written decoded - /café, not /caf%C3%A9 - and the front matches either spelling`);
  const pattern = bracketsToParams(from);
  const segments = pattern.split("/");
  if (segments.some((s) => s.includes("[") || s.includes("]") || s.includes("..."))) {
    throw new Error(`${at}: from has a bracket the router does not read - [name], [...name] and [[...name]] are the three forms`);
  }
  if (segments.some((s, i) => s !== from.split("/")[i] && !/^:\w+[+*]?$/.test(s))) {
    throw new Error(`${at}: from has a segment that is part text and part param - a param is a whole segment, and one written this way would redirect every address in its place`);
  }
  const restAt = segments.findIndex((s) => catchAll(s) !== null);
  if (restAt >= 0 && restAt !== segments.length - 1) throw new Error(`${at}: a [...param] or [[...param]] segment must be the last one`);
  const params = new Map<string, "one" | "rest">();
  for (const s of segments) {
    if (!s.startsWith(":")) continue;
    const name = catchAll(s)?.name ?? s.slice(1);
    if (params.has(name)) throw new Error(`${at}: from names the param "${name}" twice`);
    params.set(name, catchAll(s) ? "rest" : "one");
  }

  if (typeof to !== "string" || to === "") throw new Error(`${at}: to must be a path or an http(s) url`);
  if (/[\\\s\u0000-\u001f\u007f]/.test(to)) throw new Error(`${at}: to has a backslash, a space or a control character`);
  const absolute = /^https?:\/\//i.test(to);
  if (!absolute && (!to.startsWith("/") || to.startsWith("//"))) {
    throw new Error(`${at}: to must start with one / or be an http(s) url - ${JSON.stringify(to)} would be read as another host or a relative address`);
  }
  const host = absolute ? to.replace(/^https?:\/\//i, "").split(/[/?#]/)[0]! : "";
  if (absolute && (host === "" || /[[\]@]/.test(host))) throw new Error(`${at}: to names no host a param cannot change - write the host literally, without [ ] or @`);
  const pathPart = to.split(/[?#]/)[0]!;
  // a browser resolves them, so /a/../b is /b: a loop the chain walk would not see
  if (pathPart.replace(/^https?:\/\/[^/]*/i, "").split("/").some((s) => /^(\.|%2e){1,2}$/i.test(s))) {
    throw new Error(`${at}: to has a dot segment - write the address it resolves to`);
  }
  if (/[[\]]/.test(to.slice(pathPart.length))) throw new Error(`${at}: params go in the path of to, not in its query or fragment`);
  for (const m of pathPart.matchAll(TO_PARAM)) {
    const name = (m[1] ?? m[2] ?? m[3])!;
    const kind = params.get(name);
    if (!kind) throw new Error(`${at}: to uses [${name}], which from does not name`);
    if (kind !== (m[3] ? "one" : "rest")) {
      throw new Error(`${at}: to uses ${m[0]} but from names ${name} as ${kind === "one" ? `[${name}]` : `a catch-all`} - keep the same form`);
    }
  }
  if (/[[\]]/.test(pathPart.replace(TO_PARAM, ""))) throw new Error(`${at}: to has a bracket the router does not read`);

  if (typeof status !== "number" || !STATUSES.includes(status)) {
    throw new Error(`${at}: status must be 301, 302, 307 or 308 - 308 and 301 are permanent and browsers remember them, 307 and 302 are not`);
  }
  if (override !== undefined && typeof override !== "boolean") throw new Error(`${at}: override is true or left out`);
  if (keepQuery !== undefined && typeof keepQuery !== "boolean") throw new Error(`${at}: keepQuery is false or left out`);
  return { from: pattern, to, status, ...(override ? { override: true as const } : {}), ...(keepQuery === false ? { keepQuery: false as const } : {}) };
}

// The shape of each entry, where redirects.ts is written: a typo fails there
// instead of in a 404 later. The checks against the pages run at build.
export function defineRedirects(entries: readonly Redirect[]): Redirect[] {
  if (!Array.isArray(entries)) throw new Error("defineRedirects: pass an array of { from, to, status }");
  entries.forEach(checkEntry);
  return [...entries];
}

type Token = { kind: "static"; value: string } | { kind: "param" } | { kind: "rest"; min: 0 | 1 };

function tokens(pattern: string): Token[] {
  if (pattern === "/") return [];
  return pattern
    .slice(1)
    .split("/")
    .map((s): Token => {
      const rest = catchAll(s);
      if (rest) return { kind: "rest", min: rest.optional ? 0 : 1 };
      return s.startsWith(":") ? { kind: "param" } : { kind: "static", value: s };
    });
}

// whether one address can be both: exact, a param stands for any segment
export function patternsIntersect(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  const fixed = (t: Token[], from: number) => t.slice(from).filter((x) => x.kind !== "rest").length;
  const go = (i: number, j: number): boolean => {
    const x = ta[i];
    const y = tb[j];
    if (x?.kind === "rest") return tb[tb.length - 1]?.kind === "rest" || fixed(tb, j) >= x.min;
    if (y?.kind === "rest") return fixed(ta, i) >= y.min;
    if (!x || !y) return !x && !y;
    if (x.kind === "static" && y.kind === "static" && x.value !== y.value) return false;
    return go(i + 1, j + 1);
  };
  return go(0, 0);
}

const SAMPLE = "borgo-sample";

// an address of the pattern, each param a sample segment
function sampleOf(pattern: string): string {
  if (pattern === "/") return "/";
  return "/" + pattern.slice(1).split("/").map((s) => (s.startsWith(":") ? SAMPLE : s)).join("/");
}

// to, filled with the params of a match, as the front fills it but for the
// escaping of a few punctuation characters
export function fillTarget(to: string, params: Record<string, string | string[]>): string {
  const cut = to.search(/[?#]/);
  const head = cut < 0 ? to : to.slice(0, cut);
  const tail = cut < 0 ? "" : to.slice(cut);
  const filled = head.replace(TO_PARAM, (_, optional?: string, rest?: string, one?: string) => {
    const value = params[(optional ?? rest ?? one)!];
    const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
    return list.map((v) => encodeURIComponent(v)).join("/");
  });
  const scheme = /^https?:\/\/[^/]*/i.exec(filled)?.[0] ?? "";
  let path = filled.slice(scheme.length).replace(/\/{2,}/g, "/");
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "");
  return scheme + path + tail;
}

// The table as the front will answer it: every entry checked, the whole list
// against the pages and against itself. A from that is also a page is refused
// unless it says override, and so is a chain that comes back where it started.
export function compileRedirects(
  entries: readonly Redirect[],
  pagePatterns: readonly string[],
  isPublicFile: (path: string) => boolean = () => false,
): CompiledRedirect[] {
  if (!Array.isArray(entries)) throw new Error("redirects.ts must export const redirects = defineRedirects([...]) from \"borgo-framework\"");
  const compiled = entries.map(checkEntry);
  const seen = new Map<string, number>();
  compiled.forEach((r, i) => {
    const shape = r.from.replace(/:\w+/g, ":");
    if (seen.has(shape)) throw new Error(`${where(i, entries[i]!)}: from is the address of redirects[${seen.get(shape)}] too - one address, one redirect`);
    seen.set(shape, i);
    if (!r.from.includes(":") && isPublicFile(r.from)) {
      throw new Error(`${where(i, entries[i]!)}: public${r.from} is a file, and a file is served before the table is read - delete the file, or redirect from another address`);
    }
    if (r.override) return;
    const page = pagePatterns.find((p) => patternsIntersect(r.from, p));
    if (page) {
      throw new Error(
        `${where(i, entries[i]!)}: an address it redirects is also the page ${page} - the redirect would win, so say so with override: true, or narrow from`,
      );
    }
  });
  const ordered = compiled
    .map((r, i) => ({ r, i }))
    .sort((a, b) => compareRoutes(a.r.from, b.r.from) || a.i - b.i)
    .map(({ r }) => ({ r, pattern: r.from, to: r.to }));
  for (const start of ordered) {
    let path = sampleOf(start.pattern);
    const chain: string[] = [path];
    const used = new Set<unknown>();
    for (let hop = 0; ; hop++) {
      // never reached while the check below holds: a chain visits each entry once at most
      if (hop > ordered.length) throw new Error(`redirects: ${chain.join(" -> ")} -> ... never ends`);
      const hit = matchRoute(path, ordered);
      if (!hit) break;
      const next = fillTarget(hit.route.to, hit.params);
      if (/^https?:/i.test(next)) break;
      const nextPath = next.split(/[?#]/)[0]!;
      chain.push(nextPath);
      if (chain.indexOf(nextPath) < chain.length - 1) {
        throw new Error(`redirects: ${chain.join(" -> ")} is a loop - a browser would follow it until it gives up`);
      }
      // the same entry twice on one chain: /docs/[...p] to /docs/x/[...p] grows the address forever
      if (used.has(hit.route)) {
        throw new Error(`redirects: ${chain.join(" -> ")} -> ... never ends - ${hit.route.r.from.replace(/:(\w+)\+/, "[...$1]").replace(/:(\w+)\*/, "[[...$1]]").replace(/:(\w+)/g, "[$1]")} sends its own addresses back to itself`);
      }
      used.add(hit.route);
      path = nextPath;
    }
  }
  return ordered.map(({ r }) => r);
}

// The table in the _redirects format static hosts read (Netlify, Cloudflare
// Pages): a param as :name, a catch-all as * and :splat, and a redirect over a
// page forced with !, since those hosts serve an existing file first.
export function staticHostRedirects(table: readonly CompiledRedirect[]): string {
  const lines = table.flatMap((r) => {
    const rest = catchAll(r.from.split("/").pop());
    const from = r.from
      .split("/")
      .map((s) => (catchAll(s) ? "*" : s.startsWith(":") ? s : encodeURI(s)))
      .join("/");
    const to = r.to.replace(TO_PARAM, (...m: string[]) => (m[3] ? `:${m[3]}` : ":splat"));
    const line = (f: string, t: string) => `${f} ${encodeURI(t).replace(/%25/g, "%")} ${r.status}${r.override ? "!" : ""}`;
    // the host's * needs a segment after the slash; [[...name]] also names the prefix alone
    const bare = rest?.optional ? [line(from.slice(0, -2) || "/", fillTarget(r.to, { [rest.name]: [] }))] : [];
    return [...bare, line(from, to)];
  });
  return lines.join("\n") + "\n";
}

// --- hosts and the trailing slash ---------------------------------------------
//
// The names a site is reached at, and the one it answers under: www to the
// bare domain, an old domain to the new one. Answered by the go front before
// anything else reads the request, path and query kept. Where a request goes
// is always written here, never taken from it: the Host header only picks
// which line applies.

export type HostRedirect = {
  // a host name, lowercase or not: www.example.com, or *.example.com for
  // every name under it - never example.com itself
  from: string;
  // the origin it goes to, https://example.com, the path and query kept
  to: string;
  status: RedirectStatus;
};

export type Hosts = {
  redirects?: readonly HostRedirect[];
  // the one name the site answers under: a request for any other is sent
  // here, but for loopback, which a health check and a local run speak.
  // Without a to it is BORGO_ORIGIN, where the app runs
  canonical?: { to?: string; status: RedirectStatus };
};

// what the build hands the front
export type CompiledHosts = {
  redirects: { from: string; to: string; status: RedirectStatus }[];
  canonical?: { to?: string; status: RedirectStatus };
};

// one spelling of every page address: "never" is /about, which borgo has
// always answered, and "always" is /about/. The other spelling gets one 308
export type TrailingSlash = "never" | "always";

const HOST_LABELS = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IP_LITERAL = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/;

// the host a from names, or why it names none
function hostFromRefusal(from: unknown): string | null {
  if (typeof from !== "string" || from === "") return "from is a host name, www.example.com";
  // folded: a host is compared without case, and a trailing dot names the same one
  const host = from.toLowerCase().replace(/\.$/, "");
  if (/[/:?#@\s\\]/.test(host)) return `from is a host name alone - no scheme, port, path or user (${JSON.stringify(from)})`;
  if (IP_LITERAL.test(host) || host === "localhost" || host.endsWith(".localhost")) {
    return "from names an ip address or localhost, which a health check and a local run speak - a host name only";
  }
  const wild = host.startsWith("*.");
  const rest = wild ? host.slice(2) : host;
  if (rest.includes("*")) return "a wildcard is written *.example.com, as the first label only";
  if (wild && !rest.includes(".")) return "*. stands for the names under a domain, *.example.com - not under a top-level domain";
  if (!HOST_LABELS.test(rest)) return `${JSON.stringify(from)} is not a host name - letters, digits and hyphens, an idn in its xn-- form`;
  return null;
}

// the origin a to names, normalized, or throws
function hostTo(to: unknown, at: string): string {
  if (typeof to !== "string") throw new Error(`${at}: to is an origin, https://example.com`);
  let url: URL;
  try {
    url = new URL(to);
  } catch {
    throw new Error(`${at}: to ${JSON.stringify(to)} is not an origin, https://example.com`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${at}: to is an http(s) origin`);
  if (url.username || url.password) throw new Error(`${at}: to has no user or password`);
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash || /[?#]/.test(to)) {
    throw new Error(`${at}: to is an origin alone - the path and the query of the request are kept, so it has none of its own`);
  }
  if (!HOST_LABELS.test(url.hostname) && !IP_LITERAL.test(url.hostname)) throw new Error(`${at}: to names no host a browser goes to`);
  return url.origin;
}

const hostOf = (origin: string) => new URL(origin).hostname;

// whether a from covers a host: the name itself, or a name under *.
export function hostMatches(from: string, host: string): boolean {
  return from.startsWith("*.") ? host.endsWith(from.slice(1)) && host.length > from.length - 1 : host === from;
}

function statusOf(status: unknown, at: string): RedirectStatus {
  if (typeof status !== "number" || !STATUSES.includes(status)) {
    throw new Error(`${at}: status must be 301, 302, 307 or 308 - 308 and 301 are permanent and browsers remember them, 307 and 302 are not`);
  }
  return status as RedirectStatus;
}

// the whole of hosts, checked: every line on its own, and the lines against
// each other - a name twice, a to that another line sends on, a canonical
// that a line sends away
export function compileHosts(hosts: unknown): CompiledHosts {
  if (!hosts || typeof hosts !== "object" || Array.isArray(hosts)) {
    throw new Error("hosts: pass { redirects?: [{ from, to, status }], canonical?: { to, status } }");
  }
  const { redirects = [], canonical, ...rest } = hosts as Hosts;
  const unknown = Object.keys(rest);
  if (unknown.length) throw new Error(`hosts: ${unknown.join(", ")} is not an option - redirects and canonical are`);
  if (!Array.isArray(redirects)) throw new Error("hosts: redirects is a list of { from, to, status }");
  const out: CompiledHosts = { redirects: [] };
  redirects.forEach((r, i) => {
    const at = `hosts.redirects[${i}]${typeof r?.from === "string" ? ` (${JSON.stringify(r.from)})` : ""}`;
    if (!r || typeof r !== "object") throw new Error(`${at} is not an object { from, to, status }`);
    const why = hostFromRefusal(r.from);
    if (why) throw new Error(`${at}: ${why}`);
    const from = r.from.toLowerCase().replace(/\.$/, "");
    if (out.redirects.some((o) => o.from === from)) throw new Error(`${at}: ${from} is named twice`);
    out.redirects.push({ from, to: hostTo(r.to, at), status: statusOf(r.status, at) });
  });
  if (canonical !== undefined) {
    if (!canonical || typeof canonical !== "object") throw new Error("hosts.canonical is { to, status }");
    const status = statusOf(canonical.status, "hosts.canonical");
    out.canonical = canonical.to === undefined ? { status } : { to: hostTo(canonical.to, "hosts.canonical"), status };
  }
  const targets = [
    ...out.redirects.map((r, i) => ({ to: r.to, at: `hosts.redirects[${i}]` })),
    ...(out.canonical?.to ? [{ to: out.canonical.to, at: "hosts.canonical" }] : []),
  ];
  for (const { to, at } of targets) {
    const sent = out.redirects.find((r) => hostMatches(r.from, hostOf(to)));
    if (sent) throw new Error(`${at}: ${to} is sent on by the line for ${sent.from} - a browser would follow the two until it gives up`);
  }
  return out;
}

// hosts as redirects.ts declares it, checked where it is written
export function defineHosts(hosts: Hosts): Hosts {
  compileHosts(hosts);
  return hosts;
}

export function checkTrailingSlash(value: unknown): TrailingSlash {
  if (value !== "never" && value !== "always") {
    throw new Error(`redirects.ts: trailingSlash is "never" (/about, the default) or "always" (/about/), not ${JSON.stringify(value)}`);
  }
  return value;
}

// a page's address as the site spells it: "always" ends one in a slash. An
// address whose last segment has a dot is a file's, and keeps its spelling -
// the front reads it the same way, and never routes it to a page
export function slashed(path: string, trailingSlash: TrailingSlash | null | undefined): string {
  if (trailingSlash !== "always") return path;
  const cut = path.search(/[?#]/);
  const head = cut < 0 ? path : path.slice(0, cut);
  const tail = cut < 0 ? "" : path.slice(cut);
  const m = /^(https?:\/\/[^/]*)?(.*)$/i.exec(head)!;
  const origin = m[1] ?? "";
  const p = m[2] || "/";
  if (p.endsWith("/") || p.split("/").pop()!.includes(".")) return origin + p + tail;
  return origin + p + "/" + tail;
}
