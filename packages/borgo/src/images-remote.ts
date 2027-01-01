// A picture of another site, for /_image: the address it is named by, read in
// the one spelling the go front takes (images_remote.go, rule for rule - the
// two are held to the same list of addresses, testdata/image-remote-src.json),
// and the list of images.ts it is matched against.

// one line of runtime.remote, as images.ts writes it
export type RemoteImagePattern = {
  // "https" when left out; "http" only when written
  protocol?: "https" | "http";
  // a name, an address, or "*.example.com" for every name under one
  hostname: string;
  // the protocol's own when left out
  port?: number;
  // the start of the path a picture may have: "/" when left out
  pathname?: string;
  // whether an address may carry a query; false when left out
  query?: boolean;
};

export type RemoteImages = {
  // where pictures may be fetched from: "https://media.example.com/uploads/", or a pattern
  patterns: readonly (string | RemoteImagePattern)[];
  // the most bytes a picture of another site may be
  maxBytes?: number;
  // seconds one fetch may take, redirects included
  timeout?: number;
  // seconds a fetched picture is taken as current before the site is asked again
  revalidate?: number;
};

export type ResolvedRemotePattern = { protocol: "https" | "http"; hostname: string; port: number; pathname: string; query: boolean };
export type ResolvedRemoteImages = { patterns: ResolvedRemotePattern[]; maxBytes: number; timeout: number; revalidate: number };

export const REMOTE_IMAGE_DEFAULTS = { maxBytes: 10 * 1024 * 1024, timeout: 10, revalidate: 3600 };
export const MAX_REMOTE_PATTERNS = 64;
const REMOTE_NUMBERS: Record<string, readonly [number, number]> = {
  maxBytes: [1024, 50 * 1024 * 1024],
  timeout: [1, 60],
  revalidate: [0, 31_536_000],
};

export type RemoteUrl = { protocol: "https" | "http"; hostname: string; port: number; pathname: string; query: string | null };

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

// an ipv6 address as it is written in one way: what the URL parser writes of it back
function canonicalIPv6(host: string): boolean {
  if (!/^[0-9a-f:]+$/.test(host) || !host.includes(":")) return false;
  try {
    const back = new URL(`http://[${host}]/`).hostname;
    // an ipv4 address inside an ipv6 one has two spellings
    return back === `[${host}]` && !host.startsWith("::ffff:");
  } catch {
    return false;
  }
}

export function isIPLiteral(host: string): boolean {
  return IPV4.test(host) || canonicalIPv6(host);
}

// a host in its one spelling: an address, or a lower-case name whose last
// label is not a number - "127.1" and "0x7f.0.0.1" are no names
export function validRemoteHost(host: string): boolean {
  if (host === "" || host.length > 253) return false;
  if (isIPLiteral(host)) return true;
  if (host.includes(":")) return false;
  if (host === "localhost") return true;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((l) => /^[a-z0-9-]{1,63}$/.test(l) && !l.startsWith("-") && !l.endsWith("-"))) return false;
  return /[a-z]/.test(labels[labels.length - 1]!);
}

// a path or a query in its one spelling: a percent sign only before two
// upper-case hex digits, and behind one never a character written as itself,
// a slash, a backslash, a percent sign or a control character - nothing a
// server that decodes once more than this one would read as another path
export function validRemotePath(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (/[A-Za-z0-9\-._~!$&'()*+,;=:@/?]/.test(c)) continue;
    if (c !== "%") return false;
    const hex = s.slice(i + 1, i + 3);
    if (!/^[0-9A-F]{2}$/.test(hex)) return false;
    const b = parseInt(hex, 16);
    if (b < 0x20 || b === 0x7f || /[A-Za-z0-9\-._~/\\%]/.test(String.fromCharCode(b))) return false;
    i += 2;
  }
  return true;
}

// whether a path has a segment some server reads as "." or "..": the two
// themselves, and the two with a parameter behind a semicolon, which a
// servlet container takes off before it walks the path
export function dotSegment(pathname: string): boolean {
  return pathname
    .replace(/^\//, "")
    .split("/")
    .some((segment) => {
      const name = segment.split(";")[0];
      return name === "." || name === "..";
    });
}

// the address of a picture of another site, or null when it is not written
// the one way it is taken
export function parseRemoteSrc(src: string): RemoteUrl | null {
  const protocol = src.startsWith("https://") ? "https" : src.startsWith("http://") ? "http" : null;
  if (!protocol) return null;
  const rest = src.slice(protocol.length + 3);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const authority = rest.slice(0, slash);
  const tail = rest.slice(slash);
  if (/[@?#\\ ]/.test(authority)) return null;
  let hostname = authority;
  let port = "";
  let hasPort = false;
  if (authority.startsWith("[")) {
    const end = authority.indexOf("]");
    if (end < 0) return null;
    hostname = authority.slice(1, end);
    if (!hostname.includes(":")) return null;
    const after = authority.slice(end + 1);
    if (after !== "") {
      if (!after.startsWith(":")) return null;
      port = after.slice(1);
      hasPort = true;
    }
  } else if (authority.includes(":")) {
    const at = authority.indexOf(":");
    hostname = authority.slice(0, at);
    port = authority.slice(at + 1);
    hasPort = true;
    if (port.includes(":")) return null;
  }
  if (!validRemoteHost(hostname)) return null;
  let portNumber = 0;
  if (hasPort) {
    if (!/^[1-9]\d{0,4}$/.test(port)) return null;
    portNumber = Number(port);
    if (portNumber > 65535 || (protocol === "https" && portNumber === 443) || (protocol === "http" && portNumber === 80)) return null;
  }
  if (tail.includes("#")) return null;
  const q = tail.indexOf("?");
  const pathname = q < 0 ? tail : tail.slice(0, q);
  const query = q < 0 ? null : tail.slice(q + 1);
  if (!validRemotePath(pathname) || !validRemotePath(query ?? "")) return null;
  if (dotSegment(pathname)) return null;
  return { protocol, hostname, port: portNumber, pathname, query };
}

export function remotePatternMatches(p: ResolvedRemotePattern, u: RemoteUrl): boolean {
  if (p.protocol !== u.protocol || p.port !== u.port) return false;
  if (p.hostname.startsWith("*.")) {
    // every name under it, and never the name itself
    const suffix = p.hostname.slice(1);
    if (isIPLiteral(u.hostname) || !u.hostname.endsWith(suffix) || u.hostname.length === suffix.length) return false;
  } else if (p.hostname !== u.hostname) {
    return false;
  }
  if (u.query !== null && !p.query) return false;
  if (p.pathname.endsWith("/")) return u.pathname.startsWith(p.pathname);
  // "/media" is "/media" and what lies under it, not "/media-private"
  return u.pathname === p.pathname || u.pathname.startsWith(`${p.pathname}/`);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

const PATTERN_KEYS = ["protocol", "hostname", "port", "pathname", "query"];

// one line of the list, checked and with every value filled; throws naming what is wrong
export function resolveRemotePattern(value: unknown, at: string): ResolvedRemotePattern {
  let pattern: Record<string, unknown>;
  if (typeof value === "string") {
    // "https://media.example.com/uploads/": the wildcard is read as a label, then put back
    const wild = /^(https?:\/\/)\*\./.exec(value);
    const named = wild ? `${wild[1]}wildcard.${value.slice(wild[0].length)}` : value;
    const parsed = parseRemoteSrc(named.includes("/", named.indexOf("://") + 3) ? named : `${named}/`);
    if (!parsed || parsed.query !== null) {
      throw new Error(
        `${at} is ${JSON.stringify(value)} - an address is written "https://media.example.com" or "https://media.example.com/uploads/": ` +
          "lower-case scheme and host, no user, no query, no fragment, the port only when it is not the scheme's own",
      );
    }
    pattern = { ...parsed, hostname: wild ? `*.${parsed.hostname.slice("wildcard.".length)}` : parsed.hostname, query: false };
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (!PATTERN_KEYS.includes(key)) throw new Error(`${at} has "${key}", which is none of ${PATTERN_KEYS.map((k) => `"${k}"`).join(", ")}`);
    }
    pattern = value;
  } else {
    throw new Error(`${at} is an address ("https://media.example.com") or a pattern: { hostname, protocol, port, pathname, query }`);
  }
  const protocol = pattern.protocol ?? "https";
  if (protocol !== "https" && protocol !== "http") throw new Error(`${at}.protocol is "https", or "http" for a site that has no other`);
  const hostname = pattern.hostname;
  if (typeof hostname !== "string") throw new Error(`${at}.hostname is required: the name pictures are fetched from, as "media.example.com" or "*.example.com"`);
  const wild = hostname.startsWith("*.");
  const name = wild ? hostname.slice(2) : hostname;
  if (!validRemoteHost(name)) {
    throw new Error(`${at}.hostname is ${JSON.stringify(hostname)} - a name in lower case ("media.example.com"), every name under one ("*.example.com"), or an address`);
  }
  // "*.com" would be every site there is: this is a list, not a proxy
  if (wild && (!name.includes(".") || isIPLiteral(name))) {
    throw new Error(`${at}.hostname is ${JSON.stringify(hostname)}, which is wider than one site's names - name the site: "*.example.com"`);
  }
  const port = pattern.port ?? 0;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`${at}.port is a port, 1 to 65535, or left out for the protocol's own`);
  const own = protocol === "https" ? 443 : 80;
  const pathname = pattern.pathname ?? "/";
  if (typeof pathname !== "string" || !pathname.startsWith("/") || pathname.includes("?") || !validRemotePath(pathname) || dotSegment(pathname)) {
    throw new Error(`${at}.pathname is ${JSON.stringify(pathname)} - the start of the path a picture may have, as "/uploads/", percent-encoded as a URL is`);
  }
  const query = pattern.query ?? false;
  if (typeof query !== "boolean") throw new Error(`${at}.query is true where an address may carry a query, and false or left out where it may not`);
  return { protocol, hostname, port: port === own ? 0 : port, pathname, query };
}

// runtime.remote of images.ts with every value filled, or null when it lists nothing
export function resolveRemoteImages(value: unknown, at: string): ResolvedRemoteImages | null {
  if (value === undefined) return null;
  const settings: Record<string, unknown> = Array.isArray(value) ? { patterns: value } : isPlainObject(value) ? value : {};
  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw new Error(`${at} is a list of the addresses pictures may be fetched from, or an object: { patterns, maxBytes, timeout, revalidate }`);
  }
  for (const key of Object.keys(settings)) {
    if (key !== "patterns" && !(key in REMOTE_NUMBERS)) throw new Error(`${at} has "${key}", which is none of "patterns", "maxBytes", "timeout", "revalidate"`);
  }
  const patterns = settings.patterns;
  if (!Array.isArray(patterns) || patterns.length === 0 || patterns.length > MAX_REMOTE_PATTERNS) {
    throw new Error(`${at}${Array.isArray(value) ? "" : ".patterns"} is a list of 1 to ${MAX_REMOTE_PATTERNS} addresses - leave remote out to fetch from nowhere, which is the default`);
  }
  const here = Array.isArray(value) ? at : `${at}.patterns`;
  const resolved = patterns.map((p, i) => resolveRemotePattern(p, `${here}[${i}]`));
  const out: ResolvedRemoteImages = { patterns: resolved, ...REMOTE_IMAGE_DEFAULTS };
  for (const [name, [low, high]] of Object.entries(REMOTE_NUMBERS)) {
    const n = settings[name];
    if (n === undefined) continue;
    if (typeof n !== "number" || !Number.isInteger(n) || n < low || n > high) {
      throw new Error(`${at}.${name} is ${JSON.stringify(n) ?? String(n)} - a whole number from ${low} to ${high}`);
    }
    (out as Record<string, unknown>)[name] = n;
  }
  return out;
}

export const NO_REMOTE_SITE =
  globalThis.__BORGO_BROWSER__ === true
    ? "is not listed in images.ts [BORGO_E4101]"
    : "is an address of another site, and images.ts lists none: add it to runtime.remote of defineImages - /_image fetches only from the addresses listed there [BORGO_E4101]";

// why src is not the address of a picture runtime.remote lists, or null when it is
export function remoteSourceRefusal(src: string, patterns: readonly ResolvedRemotePattern[] | undefined): string | null {
  if (!patterns || patterns.length === 0) {
    return NO_REMOTE_SITE;
  }
  const url = parseRemoteSrc(src);
  if (!url) {
    return (
      "is not an address as /_image takes one: lower-case scheme and host, no user, no fragment, the port only when it is not the scheme's own, " +
      "the path percent-encoded with upper-case hex, without . or .. segments (nor ..;) and without an encoded slash, dot or percent sign [BORGO_E4101]"
    );
  }
  if (!patterns.some((p) => remotePatternMatches(p, url))) {
    return `is an address runtime.remote of images.ts does not list: add "${url.protocol}://${url.hostname}${url.port ? `:${url.port}` : ""}" there, or the pattern that covers it [BORGO_E4101]`;
  }
  return null;
}
