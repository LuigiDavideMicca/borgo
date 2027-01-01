// A page's own additions to the content security policy: what a page that
// embeds a booking widget, a map or a video needs, and no other page of the
// site gets. Browser-safe: a page imports defineCsp into its module, and the
// build drops the export from the client bundle.

// the directives a page may add sources to. The others are the site's:
// default-src, base-uri, object-src and frame-ancestors say what no page
// should loosen alone, and a directive that is not a list of sources
// (sandbox, upgrade-insecure-requests) has nothing to add to
export const CSP_DIRECTIVES = [
  "connect-src",
  "font-src",
  "form-action",
  "frame-src",
  "img-src",
  "manifest-src",
  "media-src",
  "script-src",
  "style-src",
  "worker-src",
] as const;

export type CspDirective = (typeof CSP_DIRECTIVES)[number];

// directive -> the sources the page adds to it
export type Csp = Partial<Record<CspDirective, readonly string[]>>;

// where a directive the policy does not name takes its sources from, in the
// order a browser looks (csp level 3, §6.8.3): the new directive starts from
// them, or it would narrow what the policy allowed
const FALLBACK: Record<CspDirective, readonly string[]> = {
  "connect-src": ["default-src"],
  "font-src": ["default-src"],
  // no fallback: a policy without form-action allows every target
  "form-action": [],
  "frame-src": ["child-src", "default-src"],
  "img-src": ["default-src"],
  "manifest-src": ["default-src"],
  "media-src": ["default-src"],
  "script-src": ["default-src"],
  "style-src": ["default-src"],
  "worker-src": ["child-src", "script-src", "default-src"],
};

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
// a dns name of letters, digits and hyphens, at least two labels: an idn is
// written in its xn-- form, which is what the browser compares
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const HASH = /^'sha(256|384|512)-[A-Za-z0-9+/]+={0,2}'$/;

// why a source is refused for a directive, or null when it is one a page may add
// loopback: under borgo dev, where a widget on another local port is how an
// embed is tried; never in a build, where it names the visitor's own machine
export function cspSourceRefusal(directive: CspDirective, source: string, loopbackAllowed = true): string | null {
  // a header carries visible ascii and spaces between sources, nothing else:
  // anything past that makes Headers.set throw, and every render of the page
  // a 500
  if (/[^\x21-\x7e]/.test(source)) return "a source is visible ascii alone - no space, no control character, an idn in its xn-- form";
  if (source === "'self'") return null;
  if (source === "'none'") return "'none' is written alone, as the whole list: it says the page allows nothing there";
  if (HASH.test(source)) {
    return directive === "script-src" || directive === "style-src" ? null : `a hash names an inline script or style, so it belongs in script-src or style-src`;
  }
  const lower = source.toLowerCase();
  if (/^'unsafe-|^'strict-dynamic'$|^'wasm-unsafe-eval'$|^'report-sample'$|^'inline-speculation-rules'$/.test(lower)) {
    return `${source} loosens the policy for every script or style of the document, which a page does not decide alone - set BORGO_CSP for the site if it must`;
  }
  if (lower.startsWith("'nonce-")) return "the nonce is borgo's, minted per response: a fixed one allows whatever can read it off the page";
  if (source.includes("*")) return "a wildcard allows hosts nobody named - write each origin out";
  if (/^[a-z][a-z0-9+.-]*:$/.test(lower)) return `${source} allows every address of that scheme${lower === "data:" || lower === "blob:" ? ", which for a script is a way to run any text as code" : ""} - write the origins out`;
  if (/[\s;,'"\\]/.test(source)) return "a source is one origin, with no space, quote, comma or semicolon";
  const m = /^([a-z]+):\/\/([^/?#]+)(\/[^?#]*)?$/.exec(lower);
  if (!m) return "a source is 'self', a hash, or an origin such as https://app.cal.com";
  const [, scheme, authority, path = ""] = m;
  if (authority!.includes("@")) return "an origin has no user or password";
  const port = /:(\d{1,5})$/.exec(authority!);
  const host = port ? authority!.slice(0, -port[0].length) : authority!;
  if (port && Number(port[1]) > 65535) return `${port[1]} is not a port`;
  if (path.includes("..") || /%2e|%2f/i.test(path)) return "the path of an origin has no dot segment or encoded slash";
  const loopback = LOOPBACK.test(host);
  if (loopback && !loopbackAllowed) return `${host} is the visitor's own machine: a source of borgo dev, refused in a build`;
  if (!loopback && !HOSTNAME.test(host)) return `${host} is not a host name a browser compares - write an idn in its xn-- form, and an ip address only for loopback`;
  switch (scheme) {
    case "https":
      return null;
    case "wss":
      return directive === "connect-src" ? null : "a wss:// origin is a socket, which connect-src covers";
    case "http":
    case "ws":
      if (!loopback) return `${scheme}:// travels in clear text, and anyone between the visitor and ${host} can change what it serves - use ${scheme}s://`;
      return scheme === "ws" && directive !== "connect-src" ? "a ws:// origin is a socket, which connect-src covers" : null;
    default:
      return `${scheme}: is not a scheme a page adds - https:// origins, wss:// in connect-src`;
  }
}

// A declaration read once, as data: each directive and each source taken
// from its own property descriptor into a frozen copy. A csp was once read
// three times - held to a package's record, checked, merged into the header -
// and a getter that counted its readers answered 'none' twice and a wildcard
// the third time. So a directive or a source that is computed when read is
// refused, and whatever else answers by turns (a proxy) is asked once: every
// check and every use after this is of the copy. A value that is no object
// of directives is handed back as it is, for the caller to refuse by name
export function cspCopy(value: unknown, at: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const computed = (what: string) => new Error(`${at}: ${what} is computed when it is read (a getter) - a csp is written as plain data, so that what is checked is what is served`);
  const out: Record<string, unknown> = {};
  for (const [directive, d] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!d.enumerable) continue;
    if (!("value" in d)) throw computed(directive);
    let sources: unknown = d.value;
    if (Array.isArray(sources)) {
      const list: unknown[] = [];
      const length = sources.length;
      for (let i = 0; i < length; i++) {
        const one = Object.getOwnPropertyDescriptor(sources, i);
        if (one && !("value" in one)) throw computed(`a source of ${directive}`);
        list.push(one?.value);
      }
      sources = Object.freeze(list);
    }
    Object.defineProperty(out, directive, { value: sources, enumerable: true });
  }
  return Object.freeze(out);
}

// the csp a module exports - a page's, a layout's - read once for everyone
// who asks: the copy a package's record is held to is the copy that is
// checked, merged and served
const exported = new WeakMap<object, { value: unknown }>();
export function cspOf(carrier: unknown, at: string): unknown {
  if (!carrier || (typeof carrier !== "object" && typeof carrier !== "function")) return undefined;
  const held = exported.get(carrier);
  if (held) return held.value;
  const value = cspCopy((carrier as { csp?: unknown }).csp, at);
  exported.set(carrier, { value });
  return value;
}

// one declaration, on its own: what defineCsp and the boot both ask. What it
// returns is the frozen copy it checked, not the object it was handed
export function checkCsp(given: unknown, at = "defineCsp", { dev = true }: { dev?: boolean } = {}): Csp {
  if (!given || typeof given !== "object" || Array.isArray(given)) {
    throw new Error(`${at}: pass an object of directives, { "frame-src": ["https://app.cal.com"] }`);
  }
  const value = cspCopy(given, at) as Record<string, unknown>;
  for (const [directive, sources] of Object.entries(value)) {
    if (!(CSP_DIRECTIVES as readonly string[]).includes(directive)) {
      const lower = directive.toLowerCase();
      throw new Error(
        (CSP_DIRECTIVES as readonly string[]).includes(lower)
          ? `${at}: ${JSON.stringify(directive)} is written ${lower}`
          : ["default-src", "base-uri", "object-src", "frame-ancestors", "child-src", "sandbox", "report-uri", "report-to", "upgrade-insecure-requests"].includes(lower)
            ? `${at}: ${directive} is the site's, not a page's - set it in BORGO_CSP`
            : `${at}: ${JSON.stringify(directive)} is not a directive a page adds to - ${CSP_DIRECTIVES.join(", ")}`,
      );
    }
    const d = directive as CspDirective;
    if (!Array.isArray(sources) || sources.length === 0 || !sources.every((s) => typeof s === "string")) {
      throw new Error(`${at}: ${d} is a list of sources, ["https://example.com"]`);
    }
    if (sources.length > 1 && sources.includes("'none'")) throw new Error(`${at}: ${d}: 'none' is written alone, as the whole list`);
    if (sources.length === 1 && sources[0] === "'none'") continue;
    for (const source of sources as string[]) {
      const why = cspSourceRefusal(d, source, dev);
      if (why) throw new Error(`${at}: ${d}: ${JSON.stringify(source)} - ${why}`);
    }
  }
  return value as Csp;
}

// What a page or a layout adds to the content security policy of its
// documents, checked where it is written:
//
//   export const csp = defineCsp({ "frame-src": ["https://app.cal.com"] });
export function defineCsp(additions: Csp): Csp {
  return checkCsp(additions);
}

// the additions of a page and the layouts above it, outermost first: each
// directive gets every source any of them names, once, in the order named;
// a 'none' anywhere wins its directive
export function mergeCsp(list: readonly (Csp | undefined)[]): Csp {
  const out: Partial<Record<CspDirective, string[]>> = {};
  for (const csp of list) {
    if (!csp) continue;
    for (const [d, sources] of Object.entries(csp) as [CspDirective, readonly string[]][]) {
      const held = out[d] ?? [];
      if (held[0] === "'none'") continue;
      if (sources[0] === "'none'") {
        out[d] = ["'none'"];
        continue;
      }
      out[d] = [...held, ...sources.filter((s, i) => !held.includes(s) && sources.indexOf(s) === i)];
    }
  }
  return out;
}

// the additions as one line, the same for every page that adds the same:
// what a document and the props of a client navigation are compared by
export function cspKey(csp: Csp): string {
  return (Object.keys(csp) as CspDirective[])
    .sort()
    .map((d) => `${d} ${csp[d]!.join(" ")}`)
    .join("; ");
}

// The policy with the additions in. A directive the policy names gets the
// sources after its own - a 'none' of its own is dropped, since 'none' with
// another source is ignored by browsers and a warning in the console - and
// one it does not name starts from the directive it fell back to, so the
// page loses nothing it had. A directive with nothing to fall back to is
// unrestricted already, and is left so. A page's 'none' replaces the list.
export function withCsp(policy: string, csp: Csp): string {
  const entries = (Object.entries(csp) as [CspDirective, readonly string[]][]).filter(([, s]) => s.length);
  if (!entries.length || policy === "") return policy;
  const parts = policy
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [name = "", ...sources] = p.split(/\s+/);
      return { name: name.toLowerCase(), sources };
    });
  const find = (name: string) => parts.find((p) => p.name === name);
  for (const [d, sources] of entries) {
    const own = find(d);
    if (sources[0] === "'none'") {
      if (own) own.sources = ["'none'"];
      else parts.push({ name: d, sources: ["'none'"] });
      continue;
    }
    const merge = (base: string[]) => {
      const kept = base.filter((s) => s.toLowerCase() !== "'none'");
      // a hash beside 'unsafe-inline' switches it off in the browser: the
      // default style-src allows every inline style, and a page adding one
      // hash there lost every style="" of the document - theme.ts's
      // color-scheme on <html> first - to allow what was allowed. Where a
      // nonce or a hash has switched it off already, the hash is needed
      const inlineOpen =
        kept.some((s) => s.toLowerCase() === "'unsafe-inline'") &&
        !kept.some((s) => /^'(nonce-|sha(256|384|512)-)/i.test(s));
      return [...kept, ...sources.filter((s) => !kept.includes(s) && !(inlineOpen && HASH.test(s)))];
    };
    if (own) {
      own.sources = merge(own.sources);
      continue;
    }
    // a nonce is the document's word for its scripts, not a source a frame
    // or a worker is allowed by: left where it is, so the one swap that
    // trades it for hashes (a page a cdn keeps) has one place to make
    const from = FALLBACK[d].map(find).find(Boolean);
    if (from) parts.push({ name: d, sources: merge(from.sources.filter((src) => !src.toLowerCase().startsWith("'nonce-"))) });
  }
  return parts.map((p) => [p.name, ...p.sources].join(" ")).join("; ");
}


// A route's additions, checked: its layouts' and its own, merged. Asked once
// per route at boot, so a mistake refuses the boot naming the file, and kept
const routeCspMemo = new WeakMap<object, { csp: Csp; key: string }>();

export function routeCsp(
  route: { file: string; module: unknown; layouts: readonly unknown[] },
  { dev = false, policy }: { dev?: boolean; policy?: string } = {},
): { csp: Csp; key: string } {
  const held = routeCspMemo.get(route);
  if (held) return held;
  const list = route.layouts.map((layout) => {
    const value = cspOf(layout, `the _layout.tsx above pages/${route.file}: csp`);
    return value === undefined ? undefined : checkCsp(value, `the _layout.tsx above pages/${route.file}: csp`, { dev });
  });
  const own = cspOf(route.module, `pages/${route.file}: csp`);
  list.push(own === undefined ? undefined : checkCsp(own, `pages/${route.file}: csp`, { dev }));
  const csp = mergeCsp(list);
  const found = { csp, key: cspKey(csp) };
  // the policy as a response will carry it, asked of Headers itself: one it
  // refuses would answer every render of the page with a 500
  if (policy !== undefined && found.key) {
    try {
      new Headers().set("Content-Security-Policy", withCsp(policy, csp));
    } catch {
      throw new Error(`pages/${route.file}: csp makes a policy no response can carry`);
    }
  }
  routeCspMemo.set(route, found);
  return found;
}
