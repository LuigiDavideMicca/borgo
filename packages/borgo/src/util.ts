import { timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { internalKeyFromEnv, linkFromEnv, type Link } from "./link";
import { connect, createServer } from "node:net";
import { makeApiClient, type ApiClient } from "./api";
import { c, g } from "./colors";
import { jarAfter } from "./cookie-jar";
import { writeGoEnv } from "./env-go";
import { PageIslands } from "./island-server";
import { documentStream, GZIP, gzipStream, pickEncoding } from "./compress";
import { routeCsp, withCsp } from "./csp";
import { CSRF_FIELD, csrfCookieValue } from "./index";
import { maskedTokenScript, unmaskCsrfToken } from "./csrf-mask";
import { HOST_PREFIX } from "./client-api";
import { CSRF_COOKIE } from "./internal";
import { ASSET_ORIGIN_META } from "./asset-origin";
import { LANGUAGE_HEADER, localizeHead, type I18nPayload } from "./i18n";
import { createTranslator, type Translate } from "./messages";
import { errorStatus, errorText, isUndecided } from "./undecided";
import { actionNameOf, reportServerError, withCsrf, withI18n, withIslandWatch, withSite, withTheme } from "./internal";
import { nobodysPermissions } from "./given-permissions";
import type { GivenPermissions } from "./permission-types";
import { PAGE_HEADER } from "./permission-scope";
import { SITE_HEADER, type Site } from "./sites";
import { placeFact } from "./tenants";
import { TENANT_HEADER, TENANT_SCRIPT_ID, tenantName } from "./tenants-server";
import type { DrawnPart, LiveAsk, LivePart, PageEnd } from "./live-server";
import { lookAttributes, themeAttributes, type Theme } from "./theme";
import { vitalsTag, type VitalsSetting } from "./vitals";
import {
  NOT_FOUND_HEADER,
  guardRoute,
  guardedOf,
  noteSlotFailure,
  type GuardData,
  jsonLdTexts,
  loadRoute,
  passLeft,
  rememberGuarded,
  routeGuards,
  resolveHead,
  safeHeadAttrs,
  safeHeadLink,
  safeLang,
  shownRels,
  withoutShellLinks,
  type ActionContext,
  type Head,
  type LoaderContext,
  type Route,
  type RouteParamValues,
  plainContext,
} from "./router";

// length compared first, then constant-time on the bytes
export const keysEqual = (given: string, expected: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

// attribute values are always double-quoted, so this is the complete set
export const escapeHtml = (s: string) =>
  // most values have none of the four: one look instead of four passes
  !/[&<>"]/.test(s) ? s : s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

// safeHeadAttrs lives in router.ts: the browser runtime applies the same head
export function headHtml(head: Head): string {
  let html = "";
  if (head.title) html += `<title>${escapeHtml(String(head.title))}</title>`;
  for (const meta of head.meta ?? []) {
    let attrs = "";
    for (const [name, value] of safeHeadAttrs(meta)) {
      attrs += ` ${name}="${escapeHtml(value)}"`;
    }
    html += `<meta${attrs} data-borgo-head>`;
  }
  for (const link of head.links ?? []) {
    const safe = safeHeadLink(link);
    if (!safe) continue;
    let attrs = "";
    for (const [name, value] of safe) attrs += ` ${name}="${escapeHtml(value)}"`;
    html += `<link${attrs} data-borgo-head>`;
  }
  // a data block, which the browser never runs and the content security
  // policy does not govern: no nonce, so a copy kept by a CDN or written by
  // borgo export carries none, and the text is escaped by jsonLdTexts
  for (const text of jsonLdTexts(head)) html += `<script type="application/ld+json" data-borgo-head>${text}</script>`;
  return html;
}

// security headers for every response borgo builds itself; the /api proxy
// passes go's headers through untouched. the csp rides on documents and on
// svg (it runs its own scripts when navigated to directly), not on assets.
// style-src keeps 'unsafe-inline': react renders style={{}} as an attribute,
// which no nonce can cover. connect-src 'self' covers same-origin ws://
// (csp level 3). dev swaps the nonce for 'unsafe-inline' because the error
// overlay and the reload client are inline scripts built outside the render.
// BORGO_SECURITY_HEADERS=0 drops all of it; BORGO_CSP=0 drops the csp alone,
// BORGO_CSP=<policy> replaces it with {nonce} substituted per request.
export const CSP_DEFAULT =
  "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; " +
  "form-action 'self'; img-src 'self' data: blob:; font-src 'self' data:; " +
  "style-src 'self' 'unsafe-inline'; connect-src 'self'; script-src 'self'";

const STATIC_SECURITY = [
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["X-Frame-Options", "DENY"],
  // security.go's, with its reason
  ["Cross-Origin-Opener-Policy", "same-origin-allow-popups"],
] as const;

export type Security = {
  needsNonce: boolean;
  cspFor: (nonce: string) => string;
  // the policy a document gets, its nonce in it when it has one; "" when
  // BORGO_CSP=0. What a page's own additions (csp.ts) are written into
  policyFor?: (nonce: string) => string;
  apply: (res: Response) => Response;
};

// shape, not a list of directive names (a list lags the spec and turns every
// new directive into a boot failure). the only ambiguous shape is one bare
// word: a mistyped switch (`yes`, `on`, `2`) and a valueless directive
// (`upgrade-insecure-requests`) look the same, so that alone is refused; a
// trailing `;` is valid csp and makes the valueless directive reachable.
// a misspelling like `default_src 'self'` rides through on purpose.
const looksLikeAPolicy = (value: string): boolean => {
  // a switch word stays a switch however punctuated: `false;` must not become
  // the policy "false;"
  const bare = value.replace(/[\s;]+/g, " ").trim();
  if (SWITCH_WORDS.includes(bare.toLowerCase())) return false;
  return value.includes(";") || value.split(/\s+/).filter(Boolean).length > 1;
};

const SWITCH_WORDS = [
  "0", "1", "t", "f", "true", "false", "yes", "no", "on", "off", "enable",
  "disable", "enabled", "disabled", "none", "null", "nil", "unset", "default",
];

// asked of Headers itself rather than a character class: the rule is bun's.
// bun's message is not propagated because it embeds the raw value, newline
// and all
const headersRefuses = (value: string): boolean => {
  try {
    new Headers().set("Content-Security-Policy", value);
    return false;
  } catch {
    return true;
  }
};

// BORGO_CSP is a switch and a value in one variable: a boolean spelling is
// the switch and never a policy (`false` must not ship
// `Content-Security-Policy: false`, which browsers discard while scanners
// count it). returns false to drop the header, null for the default, or the
// operator's policy.
export function cspSetting(value: string | undefined): string | false | null {
  const raw = envText("BORGO_CSP", value);
  if (raw === undefined) return null;
  const asSwitch = boolish(raw);
  if (asSwitch !== undefined) return asSwitch && null;
  if (!looksLikeAPolicy(raw)) {
    throw new Error(
      `borgo: BORGO_CSP: ${JSON.stringify(raw)} is a single bare word, which is the one shape a ` +
        `mistyped switch and a valueless directive share - so borgo cannot tell which you meant. ` +
        `If you wanted the header off, write "0" or "false" ("1"/"true" asks for borgo's own ` +
        `policy, unset means the same). If it was a policy, it is missing the punctuation that ` +
        `makes it one: give the directive a value (${JSON.stringify(raw + " 'none'")}) or end it ` +
        `with a semicolon (${JSON.stringify(raw + ";")}), both of which are valid csp. ` +
        `Serving it as written would put a header on every document that no browser enforces`,
    );
  }
  // both forms the policy takes at request time; a value Headers.set refuses
  // would boot a server that answers 500 to everything
  for (const form of [raw.replaceAll("{nonce}", ""), raw.replaceAll("{nonce}", " 'nonce-probe'")]) {
    if (!headersRefuses(form)) continue;
    throw new Error(
      `borgo: BORGO_CSP: ${JSON.stringify(raw)} is a value Headers.set refuses, so writing it ` +
        `onto a response throws. Accepted here it would boot a server that answers 500 to every ` +
        `request, with the csp missing and the other security headers present - refused at boot ` +
        `instead, before a port is bound`,
    );
  }
  return raw;
}

// an origin as both halves read it (originShape in cdn.go): a scheme, a host
// of ascii letters, digits, dots and dashes or a bracketed ipv6 address, a
// port, and at most a trailing slash. A grammar rather than new URL(), whose
// reading of ports, case and international names is not go's
const ORIGIN_SHAPE = /^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::([0-9]{1,5}))?\/?$/i;

// an origin in its one spelling: lowercase, no default port, no slash
export function parseOrigin(name: string, value: string): string {
  const raw = envText(name, value) ?? "";
  const m = ORIGIN_SHAPE.exec(raw);
  if (!m || m[2]!.replace(/^[.-]+|[.-]+$/g, "") === "") {
    throw new Error(
      `borgo: ${name}: ${JSON.stringify(raw)} is not an origin (want a scheme and a host, https://cdn.example.com - no path, query or credentials)`,
    );
  }
  const scheme = m[1]!.toLowerCase();
  let host = m[2]!.toLowerCase();
  if (m[3] !== undefined) {
    const n = Number(m[3]);
    if (n < 1 || n > 65535) throw new Error(`borgo: ${name}: ${JSON.stringify(raw)} has no usable port (want 1-65535)`);
    if (!((scheme === "https" && n === 443) || (scheme === "http" && n === 80))) host += `:${n}`;
  }
  return `${scheme}://${host}`;
}

// BORGO_ASSET_ORIGIN: "" unset, and in dev, where the assets keep plain names
// and are rebuilt behind the page. Read in dev all the same, so a value the
// production server would refuse is refused there first
export function assetOriginSetting(value: string | undefined, dev: boolean): string {
  if (value === undefined || value === "") return "";
  const origin = parseOrigin("BORGO_ASSET_ORIGIN", value);
  return dev ? "" : origin;
}

// the asset origin in the four directives the build's files are fetched
// under, in borgo's own policy alone (cspWithAssetOrigin in cdn.go)
export function cspWithAssetOrigin(policy: string, origin: string): string {
  if (!origin) return policy;
  const moved = new Set(["script-src", "style-src", "font-src", "img-src"]);
  return policy
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((d) => (moved.has(d.split(" ")[0]!.toLowerCase()) ? `${d} ${origin}` : d))
    .join("; ");
}

// an operator's BORGO_CSP names the asset origin where it says {asset-origin};
// with none, the placeholder goes with the space before it (fillAssetOrigin in security.go)
export function fillAssetOrigin(policy: string, origin: string): string {
  return origin ? policy.replaceAll("{asset-origin}", origin) : policy.replaceAll(" {asset-origin}", "").replaceAll("{asset-origin}", "");
}

export function createSecurity(
  dev: boolean,
  // additions: what packages.ts's packages add to the policy of every document
  env: { headers?: string; csp?: string; assetOrigin?: string; additions?: import("./csp").Csp } = {},
): Security | null {
  // fails towards on: unset and empty keep the headers, unreadable refuses
  if (envBool("BORGO_SECURITY_HEADERS", env.headers, "every header on") === false) return null;
  const csp = cspSetting(env.csp);
  const enabled = csp !== false;
  const base =
    typeof csp === "string"
      ? fillAssetOrigin(csp, env.assetOrigin ?? "")
      : cspWithAssetOrigin(CSP_DEFAULT, env.assetOrigin ?? "") + (dev ? " 'unsafe-inline'" : "{nonce}");
  const template = env.additions && enabled ? withCsp(base, env.additions) : base;
  const withoutNonce = template.replaceAll("{nonce}", "");
  return {
    needsNonce: enabled && template.includes("{nonce}"),
    cspFor: (nonce) => template.replaceAll("{nonce}", ` 'nonce-${nonce}'`),
    policyFor: (nonce) => (!enabled ? "" : nonce ? template.replaceAll("{nonce}", ` 'nonce-${nonce}'`) : withoutNonce),
    apply(res) {
      const headers = res.headers;
      for (const [name, value] of STATIC_SECURITY) {
        if (!headers.has(name)) headers.set(name, value);
      }
      if (enabled && !headers.has("Content-Security-Policy")) {
        // rfc 9110 §8.3.1: media type is case-insensitive, and an action or
        // loader guard may hand back TEXT/HTML
        const type = (headers.get("Content-Type") ?? "").toLowerCase();
        if (type.startsWith("text/html") || type.startsWith("image/svg+xml")) {
          headers.set("Content-Security-Policy", withoutNonce);
        }
      }
      return res;
    },
  };
}

// IN A PAGE THAT IS KEPT, by the front or as a file, everybody can read the word that tells the server's markers from a
// comment somebody wrote (boundaries.ts, boundaryToken). So the last thing its document does as it is parsed is to give
// every marker another word, drawn there and in no document: before a deferred script, a module or an answer the app asks
// for can put HTML in the page, and before the page's entry, which may come much later. A statement of the script that
// has the records, so it runs under whatever policy lets those in, and it sets no HTML (Trusted Types ask nothing).
// (asked of the prototypes: the document answers with a picture of that name. What waits is in the content of a
// <template>, which says itself whose it is. The word comes last: were it to throw, the page is as it was)
const NEW_WORD =
  `;((b,o)=>{const w=crypto.getRandomValues(new Uint32Array(3)).join(""),r=n=>{const t=Document.prototype.createTreeWalker.call(document,n,128);` +
  `for(let c;c=t.nextNode();){const d=c.data,e=c.nextSibling;if(d[0]==="~"&&d.endsWith(o)){c.data=d.slice(0,1-o.length)+w;` +
  `const s=e instanceof HTMLTemplateElement&&e.getAttribute("data-b")||"";if(s.startsWith(d))e.setAttribute("data-b",c.data+s.slice(d.length)),r(e.content)}}};` +
  `r(document);b[0]=w})(self.__b,"."+self.__b[0])`;

// What a server page's "use client" boundaries add to the end of its document (BORGO_ENGINE=2): their props, in
// a script written and escaped as the page's own props are (scriptJson, then the redaction of local paths), then
// the chunks the page's entry imports, then the entry. `entry` and `preload` are addresses of the build's files
export const boundaryTail = (
  // `said`: what a development server said of the page while it wrote it (nesting.ts), for the browser's half
  // to show; a production server says nothing
  // `nav`: what a tab that goes from page to page by data starts with (navScript), a statement of the same script
  // `wait`: the script of a page that waits (boundary-wait.ts). It asks for the others, which the document only names
  // `kept`: the document is for more than who asked for it (NEW_WORD)
  bound: { records: readonly unknown[]; entry: string; preload: readonly string[]; wait?: string; said?: readonly string[]; nav?: string; kept?: boolean },
  nonceAttr: string,
  redactText: (text: string) => string = (text) => text,
): string =>
  `<script${nonceAttr}>self.__b=${recordsLiteral(bound.records, redactText)}${bound.said && bound.said.length ? ";self.__bn=" + redactText(scriptJson(bound.said)) : ""}${bound.wait ? `;self.__bw=${scriptJson([bound.entry, ...bound.preload])}` : ""}${bound.nav ?? ""}${bound.kept ? NEW_WORD : ""}</script>` +
  (bound.wait ? [] : bound.preload).map((href) => `<link rel="modulepreload" href="${escapeHtml(href)}"${nonceAttr}>`).join("") +
  `<script type="module" src="${escapeHtml(bound.wait ?? bound.entry)}"${nonceAttr}></script>`;

// THE RECORDS, AS A SCRIPT HOLDS THEM. A browser does not read a script whose literal nests too deep - Chromium
// stops at 988 levels, and then no client component of the page works - and how deep the records nest is the
// page's data's to decide: client components handed one another as children are three levels each, a prop's
// value its own depth (300 components and a prop 120 deep: 1,024 levels; security review, note 51, D-2). So the
// depth of what is written is measured, and past LITERAL_DEPTH the same text is written as a string JSON.parse
// reads, which nests nothing in the script and has no such limit. Nothing is added to the entry
export const LITERAL_DEPTH = 400;
export const literalDepth = (json: string): number => {
  let depth = 0;
  let max = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    if (c === 34) {
      // (a string, whatever it holds: to its closing quote, over what a backslash escapes)
      for (i++; i < json.length; i++) {
        const s = json.charCodeAt(i);
        if (s === 92) i++;
        else if (s === 34) break;
      }
    } else if (c === 91 || c === 123) {
      if (++depth > max) max = depth;
    } else if (c === 93 || c === 125) depth--;
  }
  return max;
};
export const recordsLiteral = (records: unknown, redactText: (text: string) => string = (text) => text): string => {
  const text = redactText(scriptJson(records));
  return literalDepth(text) > LITERAL_DEPTH ? `JSON.parse(${scriptJson(text)})` : text;
};

// for an inline <script>: "<" neutralizes </script> and <!--, u+2028/u+2029
// are valid json but not js for every parser. chained replaceAll beats a
// one-pass regex callback by ~20% in jsc.
export const scriptJson = (value: unknown) =>
  JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

// What a request that was given up on fails with where the app handed its signal
// on - fetch(url, { signal: request.signal }): the reason of that very signal, for
// the request that is answered and no other. Nobody is there to be answered and
// nothing went wrong. The same error in the request of somebody who stayed, who
// waited for what another began, is an error like any other
export const isHangUp = (req: Request, error: unknown): boolean => req.signal.aborted && error !== undefined && error === req.signal.reason;

// the api client of one page request: the browser's cookies go to go, so
// handlers see the session during ssr and actions, and what go sets on the
// way back is forwarded to the browser AND carried by the next call of the
// same request - register then upload in one action is one session, not a
// signed-in call followed by an anonymous one (found by the verifier of
// phase 5)
export function requestApiClient(
  base: string,
  defaults: Record<string, string>,
  cookie: string | null,
  onSetCookie: ((cookies: string[]) => void) | undefined,
  retries: number,
  // what the api answered, before anything of it is read
  answered?: (method: string, res: Response) => void,
  watched: {
    // the page the cookies are for
    page?: URL;
    // a call is sent; what it returns is told when the call is over, answered
    // or not
    sent?: (method: string, url: URL) => (() => void) | undefined;
  } = {},
): ApiClient {
  const headers: Record<string, string> = cookie ? { ...defaults, cookie } : { ...defaults };
  const set: string[] = [];
  return makeApiClient(
    base,
    headers,
    (cookies) => {
      set.push(...cookies);
      const fresh = freshCookieHeader(cookie, set, watched.page);
      if (fresh) headers.cookie = fresh;
      else delete headers.cookie;
      onSetCookie?.(cookies);
    },
    retries,
    answered &&
      (async (url, init) => {
        const over = watched.sent?.(init.method ?? "GET", url);
        try {
          const res = await fetch(url, init);
          answered(init.method ?? "GET", res);
          return res;
        } finally {
          over?.();
        }
      }),
  );
}

// the cookie header for the next call to go after it answered with
// set-cookie: a name go set takes its new value, or goes when go expired it,
// and every other part of the browser's header passes as it was sent. Go
// judges duplicates itself - junk beside a valid session is skipped, two
// valid ones are no session - so a rebuilt jar must neither pick a winner
// nor drop a pair go would have accepted (found by the verifier of phase 5)
//
// A cookie that would not come back to this page - another path's, another
// host's - is in no call either (cookie-jar.ts).
export function freshCookieHeader(cookieHeader: string | null, setCookies: string[], page: URL = SOME_PAGE): string {
  return jarAfter(cookieHeader, setCookies, page);
}
const SOME_PAGE = new URL("https://localhost/");

// the page's address as the browser has it: behind a proxy that serves tls,
// the front says which scheme
export function pageAddress(req: Request, render: boolean): URL {
  const url = new URL(req.url);
  const scheme = render ? req.headers.get("X-Forwarded-Proto") : null;
  if (scheme === "https" || scheme === "http") url.protocol = `${scheme}:`;
  return url;
}

// presence regardless of value: a check that switches itself off on an
// unusable value is one an attacker can switch off
export function hasCookie(header: string | null, name: string): boolean {
  if (!header) return false;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === name) return true;
  }
  return false;
}

// one of borgo's two cookies, under either of its names
const hasOwnCookie = (header: string | null, name: string) => hasCookie(header, HOST_PREFIX + name) || hasCookie(header, name);

export type CsrfOptions = {
  // a tenant over https: the bare name is one another customer's page can set,
  // and is not read (hostCookiesOnly in session.go)
  hostOnly?: boolean;
  // BORGO_CSRF: on unless it says off (under borgo dev too, since 2.0);
  // serve() resolves it once
  enforced: boolean;
};

// What the browser says of who made a request: true when it says a page of
// another origin did. The same reading as foreignOrigin in csrf.go - the two
// halves give one verdict. Sec-Fetch-Site is the browser's own word and no
// page can set it; where it is not sent (plain http, an old browser) the
// Origin is compared with the host asked for. Neither: nothing is concluded.
export function foreignOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return false;
  if (site) return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  let from: URL;
  try {
    from = new URL(origin);
  } catch {
    // "null" among them
    return true;
  }
  if (!from.host) return true;
  // the same host over plain http is another origin, and only that direction
  // is concluded: see foreignOrigin in csrf.go. The front states the scheme
  // the browser used in X-Forwarded-Proto
  const secure = (req.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim().toLowerCase() === "https" || new URL(req.url).protocol === "https:";
  if (from.protocol === "http:" && secure) return true;
  const asked = (req.headers.get("host") ?? new URL(req.url).host).toLowerCase();
  const port = from.protocol === "https:" ? ":443" : from.protocol === "http:" ? ":80" : "";
  const bare = (host: string) => (port && host.endsWith(port) ? host.slice(0, -port.length) : host);
  return bare(from.host.toLowerCase()) !== bare(asked);
}

// double-submit token: a cross-site post cannot read the cookie to echo it
export async function csrfRejects(req: Request, { enforced, hostOnly }: CsrfOptions): Promise<boolean> {
  if (!enforced) return false;
  // under the token: a form another origin posted, by the browser's own
  // word, is refused whether or not this visitor was ever issued a token.
  // The cookie goes to a browser with a use for it, not to every visitor
  if (foreignOrigin(req)) return true;
  const cookies = req.headers.get("cookie");
  // armed by token presence, not by a live session (login csrf) and not by a
  // readable value (a tossed duplicate must not switch the check off).
  // cookie-less clients are unaffected
  if (!hasOwnCookie(cookies, "borgo_session") && !hasOwnCookie(cookies, CSRF_COOKIE)) return false;
  // duplicates that disagree are no token: a sibling subdomain can toss one
  const expected = hostOnly && !hasCookie(cookies, HOST_PREFIX + CSRF_COOKIE) ? "" : csrfCookieValue(cookies);
  if (!expected) return true;
  // clone() shares bun's body store (measured: two clones of 40mb cost 40mb);
  // same parser as the action, since a hand-rolled scan would disagree about
  // percent-encoding inside a security check
  let given = "";
  try {
    const form = await req.clone().formData();
    given = String(form.get(CSRF_FIELD) ?? "");
  } catch {}
  // the field a page rendered is masked (csrf-mask.ts); one written by a
  // script, or by a page rendered before masking, is the token itself
  return !given || !(keysEqual(given, expected) || keysEqual(unmaskCsrfToken(given) ?? "", expected));
}

// What borgo dev adds to "invalid csrf token" for a page's form: which branch
// of csrfRejects refused, and what to write instead. In the same order as the
// verdict, which it explains and never makes; production does not call it.
export async function csrfRefusalCause(req: Request): Promise<string> {
  if (foreignOrigin(req)) {
    const site = req.headers.get("sec-fetch-site");
    const said = site ? `Sec-Fetch-Site: ${site}` : `Origin: ${req.headers.get("origin")}`;
    return `the browser says a page of another origin posted this form (${said}), and a page's action takes no post from another origin. If it is this app behind a proxy, the proxy is changing the Host. [BORGO_E3009]`;
  }
  const cookies = req.headers.get("cookie");
  if (!csrfCookieValue(cookies)) {
    return hasOwnCookie(cookies, CSRF_COOKIE)
      ? "the request carries two borgo_csrf cookies that disagree, which reads as no token. Clear the cookies of this host: another app on the same host or on a parent domain has set one. [BORGO_E3003]"
      : "the request carries a session and no borgo_csrf cookie: the page this form was on was not rendered by this server, or its cookies were cleared since. Reload the page and post again. [BORGO_E3002]";
  }
  let given = "";
  try {
    given = String((await req.clone().formData()).get(CSRF_FIELD) ?? "");
  } catch {}
  if (!given) {
    return `the form was posted with no ${CSRF_FIELD} field: put <CsrfField /> inside the <form> (import { CsrfField } from "borgo-framework"). [BORGO_E3007]`;
  }
  return `the ${CSRF_FIELD} field does not match the borgo_csrf cookie: the page was rendered before the cookie changed (a sign-in in another tab, cleared cookies). Reload the page and post again; if the field is written by hand, render <CsrfField /> instead. [BORGO_E3008]`;
}

// every variable parsed here reads 0 as "no limit", so a fraction is refused
// rather than floored: `=0.5` must not switch a limit off. "" is unset.
export function envInt(name: string, v: string | undefined, unsetMeans: string): number | undefined {
  if (envText(name, v) === undefined) return undefined;
  // Number(" ") is 0, which would be the limit switched off
  const n = v!.trim() === "" ? Number.NaN : Number(v);
  // -0 passes `>= 0` and isInteger but reaches Bun.serve as a non-integer
  if (Number.isInteger(n) && n >= 0) return n === 0 ? 0 : n;
  const truncated = Number.isFinite(n) && n > 0 && !Number.isInteger(n);
  throw new Error(
    `borgo: ${name}: invalid value ${JSON.stringify(v)} (want a whole number, 0 or more` +
      (truncated
        ? `; rounding it down would reach ${Math.floor(n)}` +
          (Math.floor(n) === 0 ? `, which is this limit switched off - the opposite of what was asked for` : "")
        : "") +
      `; unset means ${unsetMeans})`,
  );
}

// changed files from a dev rebuild, newline-separated: a path may hold a comma
// or a space, never a newline. all of them, not one: the browser ignores an
// update naming a page other than the one on screen
export const UNKNOWN_CHANGE = "__borgo_unknown__";

export const encodeChanged = (files: readonly string[]): string => files.join("\n");

export const decodeChanged = (value: string | undefined): string[] =>
  value ? value.split("\n").filter(Boolean) : [];

// BORGO_DEV, unset = production; only dev.ts is meant to set it. value, not
// presence: `=0` must not turn dev on, and dev decides the csrf default and
// relaxes the csp
export const devMode = (env: Record<string, string | undefined>): boolean =>
  envBool("BORGO_DEV", env.BORGO_DEV, "production") ?? false;

// BORGO_RELOAD marks a restart so the banner prints its short form
export const reloadBanner = (env: Record<string, string | undefined>): boolean =>
  envBool("BORGO_RELOAD", env.BORGO_RELOAD, "the full banner") ?? false;

// what `borgo start` must have in its LAUNCH environment, defaulted only.
// both values are read before any module code can assign them: bun sizes its
// fetch pool at boot, and bun's jsx transform for a page can be pinned before
// server.ts runs a line - a mid-module NODE_ENV default left a jsxDEV-compiled
// layout meeting the production react-dom, which is a render crash
// (`dispatcher.getOwner is not a function`), so the only reliable place is
// the environment of the process itself, set by the re-exec in cli.ts
// || rather than ??, deliberately: the re-exec fires on a falsy value, so a
// defaulting that preserves the empty string (`NODE_ENV=` in a .env) would
// hand the child the same falsy value and the child would re-exec again -
// forever. the invariant the test pins: one re-exec always settles it.
// whitespace trims to the same fate as empty: `NODE_ENV=" "` is nobody's
// deliberate mode, and passed through it reached react as a non-production
// value on a production server
const settled = (v: string | undefined): string | undefined => (v?.trim() ? v.trim() : undefined);
export const startEnv = (env: Record<string, string | undefined>): Record<string, string> => ({
  BUN_CONFIG_MAX_HTTP_REQUESTS: settled(env.BUN_CONFIG_MAX_HTTP_REQUESTS) || "16384",
  NODE_ENV: settled(env.NODE_ENV) || "production",
});

export const startNeedsReexec = (env: Record<string, string | undefined>): boolean =>
  !settled(env.BUN_CONFIG_MAX_HTTP_REQUESTS) || !settled(env.NODE_ENV);

// go's strconv.ParseBool grammar, exactly: SESSION_SECURE is read by both
// halves and `true` must not give the session cookie Secure and the csrf
// cookie not
const BOOL_TRUE = ["1", "t", "T", "true", "TRUE", "True"];
const BOOL_FALSE = ["0", "f", "F", "false", "FALSE", "False"];

// the grammar as a question, for BORGO_CSP which is a switch and a value
export const boolish = (v: string): boolean | undefined =>
  BOOL_TRUE.includes(v) ? true : BOOL_FALSE.includes(v) ? false : undefined;

// a control character is refused, not trimmed, for every variable alike: a
// windows .env puts \r on every line, and Headers.set would drop a trailing
// CR in silence while storing VT, FF and BEL verbatim. "" is unset
export function envText(name: string, v: string | undefined): string | undefined {
  if (v === undefined || v === "") return undefined;
  // C0 and DEL; JSON.stringify keeps the raw CR out of the message
  const at = v.search(/[\u0000-\u001f\u007f]/);
  if (at === -1) return v;
  throw new Error(
    `borgo: ${name}: invalid value ${JSON.stringify(v)} ` +
      `(a control character at position ${at}; a trailing \\r is what a .env file ` +
      `authored on windows puts on every line - strip it rather than letting borgo guess)`,
  );
}

// ParseBool grammar, undefined when unset, refuses what it cannot read. every
// switch goes through here; util.test.ts enumerates them against one alphabet
export function envBool(name: string, v: string | undefined, unsetMeans: string): boolean | undefined {
  if (envText(name, v) === undefined) return undefined;
  const parsed = boolish(v as string);
  if (parsed !== undefined) return parsed;
  throw new Error(
    `borgo: ${name}: invalid value ${JSON.stringify(v)} ` +
      `(want "1"/"true" or "0"/"false"; unset means ${unsetMeans})`,
  );
}

// unset follows the origin, as session.go's unsetSessionSecure does: Secure
// when BORGO_ORIGIN is https, outside borgo dev (1.4.2)
export function sessionSecure(env: Record<string, string | undefined>): boolean {
  return (
    envBool("SESSION_SECURE", env.SESSION_SECURE, "secure when BORGO_ORIGIN is https, outside borgo dev") ??
    // the front answers https itself (tls.go): no plain http to send a cookie over, dev included
    (!!(env.BORGO_TLS_CERT || env.BORGO_TLS_KEY) || (boolish(env.BORGO_DEV ?? "") !== true && /^https:\/\/./i.test(env.BORGO_ORIGIN ?? "")))
  );
}

// BORGO_CSRF: unset = on. Before 2.0 unset was off under borgo dev, where a
// form without <CsrfField /> then passed, to be refused in production. dev
// is kept in the signature for the callers that pass it
export const csrfEnabled = (_dev: boolean, env: Record<string, string | undefined>): boolean =>
  envBool("BORGO_CSRF", env.BORGO_CSRF, "on") ?? true;

// BORGO_MAX_BODY (bytes), 0 = no limit; the read in server.ts argues the number
export const MAX_BODY_BYTES = 32 * 1024 * 1024;

export type Switches = {
  dev: boolean;
  security: Security | null;
  csrfEnforced: boolean;
  csrfCookieAttrs: string;
  reloading: boolean;
  maxBody: number;
  // BORGO_RENDER=1: this process is the render service behind the go front
  // (front.go): bound to loopback, answering only requests that carry the
  // key the front minted for this boot, and reaching the api on the front's
  // own loopback listener with the same key
  render: boolean;
  internalKey: string;
  renderPort: number;
  // BORGO_LINK_DIR, in a render service outside borgo dev: the sockets that stand in for the two loopback ports
  link: Link | null;
  // BORGO_ASSET_ORIGIN: where the shell and <Image> point /assets; "" for the page's own
  assetOrigin: string;
  // BORGO_VITALS: the share of page views whose browser reports web vitals,
  // or null when off (vitals.ts). Optional, so a Switches built by hand compiles
  vitals?: VitalsSetting | null;
};

// BORGO_VITALS and BORGO_VITALS_SAMPLE, refused at boot as the go front
// refuses them, the sample whether or not the vitals are on. Off under borgo
// export: a static host has nobody to post the reports to
export function vitalsSetting(env: Record<string, string | undefined>): VitalsSetting | null {
  let sample = 1;
  const given = envText("BORGO_VITALS_SAMPLE", env.BORGO_VITALS_SAMPLE);
  if (given !== undefined) {
    sample = given.trim() === "" ? Number.NaN : Number(given);
    if (!(Number.isFinite(sample) && sample > 0 && sample <= 1)) {
      throw new Error(
        `borgo: BORGO_VITALS_SAMPLE: invalid value ${JSON.stringify(given)} (want a number above 0 and at most 1, the share of page views that report: 0.1 for one in ten; unset is 1)`,
      );
    }
  }
  const on = envBool("BORGO_VITALS", env.BORGO_VITALS, "off") ?? false;
  return on && env.BORGO_STATIC !== "1" ? { sample } : null;
}

// the header both processes put the boot key in, and the one the front
// uses to hand over a session it has already verified
export const INTERNAL_KEY_HEADER = "X-Borgo-Internal";
export const SESSION_HEADER = "X-Borgo-Session";
export const LOCALS_HEADER = "X-Borgo-Locals";
// the address the go front saw the page request come from, restated on the
// api calls a loader or action makes so the api sees that client, not this
// process (front.go, peerHeader)
export const PEER_HEADER = "X-Borgo-Peer";
/** Whose request it is to the front's limits: the address it counts a client by (clientHeader, front.go). */
export const CLIENT_HEADER = "X-Borgo-Client";
/** How many requests of that client the front has in flight at most (clientShare, limits.go). */
export const CLIENT_SHARE_HEADER = "X-Borgo-Client-Share";
// the visitor's country as the go front decided it (country.go), restated on
// the api calls a loader or action makes
export const COUNTRY_HEADER = "X-Borgo-Country";

// the country a loader, an action and middleware.ts are told: believed only
// in render mode, where the front set the header after deleting any client's
// own; anything that is not two upper-case letters is no country
export function countryFrom(req: Request, render: boolean): string {
  if (!render) return "";
  const value = req.headers.get(COUNTRY_HEADER) ?? "";
  return /^[A-Z]{2}$/.test(value) ? value : "";
}

// what every call from the render service to the go api carries, whoever
// the page request came from: the boot key that opens the internal listener,
// and a refusal of any content coding. bun's fetch asks for gzip, br and zstd
// by itself, and the listener runs the routes through the same middleware as
// the public port: a loader's answer of a kilobyte or more was deflated in
// go and inflated here, on the thread that renders, to cross 127.0.0.1. The
// public port goes on negotiating with the browser as it did. A loader that
// names an Accept-Encoding of its own in opts.headers replaces this one
// and which boot is calling: the front may be serving a newer build than the
// one whose page this is, and reads the site and the language by the page's own
export function apiHopHeaders(internalKey: string, boot?: number): Record<string, string> {
  return { [INTERNAL_KEY_HEADER]: internalKey, "Accept-Encoding": "identity", ...(boot ? { [BOOT_HEADER]: String(boot) } : {}) };
}

// what a page request's api calls carry about its client: the peer the
// front saw and the forwarded chain - only in render mode, where the front
// wrote them; anywhere else they are whatever the client typed
export function forwardedClient(req: Request, render: boolean): Record<string, string> {
  if (!render) return {};
  const out: Record<string, string> = {};
  // and the id the front gave the request: a loader's api call is part of
  // the same request, and its log lines say so
  // the language the front decided too, under localePrefix "never": a handler
  // a loader calls reads its page's with borgo.Language
  // and the site of sites.ts: a handler a loader calls reads its page's with borgo.Site
  // and the trace: the front names its hop to this process as the parent,
  // so each api call is a span under the render that made it (trace.go)
  for (const name of [
    PEER_HEADER,
    COUNTRY_HEADER,
    LANGUAGE_HEADER,
    SITE_HEADER,
    // and the tenant's: a call belongs to the tenant of its page
    TENANT_HEADER,
    // and which page the call is part of: a handler that asks for a permission
    // makes the page private, and go knows whose question it is
    PAGE_HEADER,
    "X-Forwarded-For",
    "X-Forwarded-Proto",
    "X-Request-Id",
    "traceparent",
    "tracestate",
  ]) {
    const value = req.headers.get(name);
    if (value) out[name] = name === TENANT_HEADER ? tenantName(value) : value;
  }
  return out;
}

// What api/middleware.go forwarded with borgo.Forward, under the same rule as
// the session and for the same reason: believed only in render mode, where
// the go front wrote the header after deleting any client's own. Anything
// else - no front, no header, not base64url, not a json object - is nothing
// forwarded, never a partial or a forged decision.
export function localsFrom(req: Request, render: boolean): import("./router").Locals {
  if (!render) return {};
  const raw = req.headers.get(LOCALS_HEADER);
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as import("./router").Locals)
      : {};
  } catch {
    return {};
  }
}

// The session a loader or an action sees. Read ONLY in render mode: there the
// boot key was checked at the top of fetch, so the header was written by the
// go front, which deletes any client's own spelling before setting it. A
// render service started without a front - serve() called by an embedder or
// a test - receives the same header straight from whoever sent the request,
// and reading it there would be believing a session somebody typed. The
// failure direction is always "no session", never "somebody's session":
// absent, not render mode, not base64url, not a json object - all null.
export function sessionFrom(req: Request, render: boolean): import("./router").Session | null {
  const value = render ? sessionStated(req)?.value : null;
  return typeof value === "object" && !Array.isArray(value) ? (value as import("./router").Session | null) : null;
}
// the same header, whatever the app keeps in its session: for a caller the key was checked for
export function sessionStated(req: Request): { value: unknown } | null {
  const raw = req.headers.get(SESSION_HEADER);
  if (!raw) return null;
  try {
    return { value: JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) };
  } catch {
    return null;
  }
}
// the go front's page cache asks for a shared render with this header: the
// request arrives anonymised, the render mints no csrf token, and the
// response is drained here so the errored-render mark can travel as a header
export const SHARED_RENDER_HEADER = "X-Borgo-Shared";
// (2.0) a document asked for by something that keeps it and is no cache of the
// front - borgo export: rendered for the one who asks, as any document, and
// marked when a slot of it failed to load
export const STRICT_RENDER_HEADER = "X-Borgo-Strict";
// borgo-framework/keep's live(), between the front and this process. On a
// shared render: how long the frame in front of the page's bytes is. On a
// request: that it asks for the parts of a kept page. On its answer: "1", they
// follow; "no", the kept page is not this visitor's; "old", it is not this build's
export const LIVE_HEADER = "X-Borgo-Live";
// ...and which headers middleware.ts added, for the kept page to carry
export const LIVE_ADDED_HEADER = "X-Borgo-Live-Added";
// on a shared render: a component of it was not kept, so the page is not
// either, and why. And that a page with a guard has no live component at all:
// it is not kept whenever it is drawn, and need not be asked again
export const UNKEPT_HEADER = "X-Borgo-Unkept";
export const NO_LIVE_HEADER = "X-Borgo-No-Live";
// on every response in render mode: the go front reloads the page policy
// table when the stamp changes, i.e. when this process was restarted
export const BOOT_HEADER = "X-Borgo-Boot";
export const UNMEASURED_HEADER = "X-Borgo-Unmeasured";
export const ROUTES_PATH = "/__borgo/routes";
export const INTERNAL_KEY_MIN_LEN = 32;
// The render service's loopback port has no default. A fixed 3600 was where
// two borgo apps on one machine met - the redeploy deploy.md describes, two
// projects side by side - and each go front talked to the other's render
// service with the wrong boot key: every page answered 403. On Windows the
// second bind did not even fail (measured: three render services on 3600 at
// once). The process that starts both halves resolves the port once and
// hands it to each.
const listenFree = () =>
  new Promise<import("node:net").Server>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: "127.0.0.1" }, () => resolve(server));
  });

// closing one listener before asking for the next lets the os hand out the
// same port twice
export async function freePorts(count: number): Promise<number[]> {
  const servers: Array<import("node:net").Server> = [];
  for (let i = 0; i < count; i++) servers.push(await listenFree());
  const ports = servers.map((s) => (s.address() as { port: number }).port);
  await Promise.all(servers.map((s) => new Promise((done) => s.close(done))));
  return ports;
}

// a free port that is neither of the two the app is told to use: nothing
// listens on them yet, so the system may hand out either
export const freePortBeside = async (env: Record<string, string | undefined>, ports: (count: number) => Promise<number[]> = freePorts): Promise<number> =>
  (await ports(3)).find((port) => port !== Number(env.PORT) && port !== Number(env.API_PORT))!;

// whether something accepts a connection on 127.0.0.1:port. A listen of our
// own is no test: on Windows a second process binds a port another one listens
// on without an error, exclusive or not, and takes its traffic (measured)
export function portAnswers(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    const settle = (answers: boolean) => {
      socket.destroy();
      resolve(answers);
    };
    socket.setTimeout(timeoutMs, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

// BORGO_RENDER_PORT as named, or undefined when it is not. 0 is refused with
// anything past 65535: it would let the render service pick a port the front
// never learns
export function namedRenderPort(env: Record<string, string | undefined>): number | undefined {
  const port = envInt("BORGO_RENDER_PORT", env.BORGO_RENDER_PORT, "a free port picked at boot");
  if (port === undefined) return undefined;
  if (port < 1 || port > 65535) {
    throw new Error(`borgo: BORGO_RENDER_PORT: ${port} is not a port (want 1-65535; unset means a free port picked at boot)`);
  }
  return port;
}

// the port as named, or a free one. borgo dev uses this: it asks every port it
// will use whether something already answers, after its own session lock
export async function pickRenderPort(env: Record<string, string | undefined>): Promise<number> {
  return namedRenderPort(env) ?? (await freePortBeside(env));
}

// the port borgo start hands both halves: a free one, or the one named -
// refused when something already answers there, rather than taking its traffic
export async function resolveRenderPort(env: Record<string, string | undefined>): Promise<number> {
  const named = namedRenderPort(env);
  if (named === undefined) return freePortBeside(env);
  if (await portAnswers(named)) {
    throw new Error(
      `BORGO_RENDER_PORT ${named} is already answering on 127.0.0.1 - another app holds it. ` +
        `Unset BORGO_RENDER_PORT and a free port is picked, or name one nothing uses`,
    );
  }
  return named;
}

// BORGO_RENDER_PROCESSES: how many render services borgo start runs. One is
// one event loop, so one core. 64 is a typo's ceiling, not advice
export function renderProcesses(env: Record<string, string | undefined>): number {
  const n = envInt("BORGO_RENDER_PROCESSES", env.BORGO_RENDER_PROCESSES, "1") ?? 1;
  if (n < 1 || n > 64) {
    throw new Error(`borgo: BORGO_RENDER_PROCESSES: ${n} is not a number of processes (want 1-64; unset is 1)`);
  }
  return n;
}

// whether a request reaching the render service is the front's: the key is
// compared in constant time and a request without one is a stranger on the
// box, not a browser - the public port never forwards a client's own value
export function internalKeyRejects(req: Request, key: string): boolean {
  const presented = req.headers.get(INTERNAL_KEY_HEADER);
  return presented === null || !keysEqual(presented, key);
}

// every switch resolved above serve-entry's try: a refusal thrown inside
// serve() is caught and answered from the fallback server's bound port, with
// fewer security headers than a server that had accepted the value. dev is a
// parameter because `borgo start` and `borgo export` serve production
// whatever BORGO_DEV says
export function resolveSwitches(
  env: Record<string, string | undefined>,
  dev: boolean = devMode(env),
): Switches {
  const assetOrigin = assetOriginSetting(env.BORGO_ASSET_ORIGIN, dev);
  return {
    dev,
    assetOrigin,
    security: createSecurity(dev, { headers: env.BORGO_SECURITY_HEADERS, csp: env.BORGO_CSP, assetOrigin }),
    csrfEnforced: csrfEnabled(dev, env),
    csrfCookieAttrs: `Path=/; SameSite=Lax${sessionSecure(env) ? "; Secure" : ""}`,
    reloading: reloadBanner(env),
    maxBody: envInt("BORGO_MAX_BODY", env.BORGO_MAX_BODY, `${MAX_BODY_BYTES} bytes`) ?? MAX_BODY_BYTES,
    vitals: vitalsSetting(env),
    ...renderSwitches(env),
  };
}

// The topology every borgo command runs: the go binary answers the public
// port and the bun process beside it is the render service behind it. One
// boot key, minted here unless the operator set a usable one; both halves
// take their addresses from this one object, so they cannot disagree.
export type FrontTopology = {
  publicPort: number;
  apiPort: number;
  renderPort: number;
  // the ports of the other render services, with BORGO_RENDER_PROCESSES
  otherRenderPorts?: readonly number[];
  key: string;
  // BORGO_LINK_DIR: the halves are joined by two sockets in it, not by the ports
  link?: Link | null;
};

export function frontTopology(env: Record<string, string | undefined>): FrontTopology {
  // the operator's, from BORGO_INTERNAL_KEY_FILE, or the variable (link.ts)
  let key = internalKeyFromEnv(env);
  if (key.length < INTERNAL_KEY_MIN_LEN) {
    // said, not silent: an operator who set a short key and later tries it
    // by hand against the internal listener would be refused with no hint why
    if (key) {
      console.error(
        `  BORGO_INTERNAL_KEY is shorter than ${INTERNAL_KEY_MIN_LEN} bytes and is not used: a key minted for this boot replaces it`,
      );
    }
    key = mintInternalKey();
  }
  return {
    publicPort: envInt("PORT", env.PORT, "3000") ?? 3000,
    apiPort: envInt("API_PORT", env.API_PORT, "3501") ?? 3501,
    // resolved by the caller first (resolveRenderPort, pickRenderPort): a
    // topology built without it would bring the fixed default back
    renderPort:
      namedRenderPort(env) ??
      (() => {
        throw new Error("borgo: BORGO_RENDER_PORT is not set: the process starting both halves resolves it before the topology");
      })(),
    key,
    link: linkFromEnv(env),
  };
}

// 32 random bytes as hex: the floor the go side holds the key to, doubled
export function mintInternalKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// what the go binary needs to be the front: naming the render service is
// what makes it one, so there is no flag to set
export const goFrontEnv = (t: FrontTopology): Record<string, string> => ({
  PORT: String(t.publicPort),
  API_PORT: String(t.apiPort),
  BORGO_INTERNAL_KEY: t.key,
  // with a link the front finds the render service on the directory's socket, and is told no port
  BORGO_RENDER_URL: t.link ? "" : [t.renderPort, ...(t.otherRenderPorts ?? [])].map((port) => `http://127.0.0.1:${port}`).join(","),
});

// what this process, or the one it spawns, needs to be the render service
export const renderEnv = (t: FrontTopology): Record<string, string> => ({
  BORGO_RENDER: "1",
  BORGO_RENDER_PORT: String(t.renderPort),
  BORGO_INTERNAL_KEY: t.key,
  API_PORT: String(t.apiPort),
});

// what a go child is handed by a process that has already become the render
// service: that process's environment, minus the render half's own switches.
// borgo start and borgo export assign renderEnv to process.env and then
// spread process.env into the go binary, so every go child was carrying
// BORGO_RENDER=1. Go reads neither name today, which is exactly when a name
// reaching the wrong process is cheapest to take away
export function withoutRenderEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const { BORGO_RENDER: _render, BORGO_RENDER_PORT: _renderPort, ...rest } = env;
  return rest;
}

// the render half of the switches: a render service without a usable key is
// a loopback listener anyone on the box can drive, so it refuses to boot
function renderSwitches(env: Record<string, string | undefined>) {
  const render = envBool("BORGO_RENDER", env.BORGO_RENDER, "a public front server") ?? false;
  const internalKey = render ? internalKeyFromEnv(env) : (env.BORGO_INTERNAL_KEY ?? "");
  // the directory this process listens in, in place of a loopback port: a
  // production deployment's, never borgo dev's
  const link = render && !devMode(env) ? linkFromEnv(env) : null;
  if (render && internalKey.length < INTERNAL_KEY_MIN_LEN) {
    throw new Error(
      `borgo: BORGO_INTERNAL_KEY must be set to at least ${INTERNAL_KEY_MIN_LEN} bytes in render mode ` +
        `(the go front mints one per boot; by hand: openssl rand -base64 48)`,
    );
  }
  // no fallback port either: a render service that binds a fixed one meets
  // any other on the machine, and the front would not know where it went
  const renderPort = namedRenderPort(env);
  if (render && renderPort === undefined && !link) {
    throw new Error(
      "borgo: BORGO_RENDER_PORT must be set in render mode (borgo start and borgo dev set it, and the go front's BORGO_RENDER_URL names the same port)",
    );
  }
  return { render, internalKey, renderPort: renderPort ?? 0, link };
}

export const goBinName = () => "api" + (process.platform === "win32" ? ".exe" : "");

export { isConnRefused } from "./api";

// rfc 9112 §6.3: a repeated Content-Length reaches Headers as "5, 5" and
// must agree. not Number(): it takes "", "0x10", "1e3" and " 5 "
function parseContentLength(value: string): number | null {
  let length: number | null = null;
  for (const part of value.split(",")) {
    const token = part.trim();
    if (!/^\d+$/.test(token)) return null;
    const n = Number(token);
    if (length !== null && n !== length) return null;
    length = n;
  }
  return length;
}

// the size a body is framed by, null when nothing frames it. bun answers the
// smuggling pair (both headers) 400 itself, but proxyRequest and runAction
// are exported and the next caller may not be bun
export function framedLength(headers: Headers): number | null {
  if (headers.get("transfer-encoding") !== null) return null;
  const raw = headers.get("content-length");
  return raw === null ? null : parseContentLength(raw);
}

// BORGO_MAX_BODY counts bytes as they are read, not bun's maxRequestBodySize:
// that one caps a declared Content-Length only, a chunked 1 MiB under a cap
// of 64 reached the handler whole, and `maxRequestBodySize: 0` refuses every
// body rather than none
export const bodyTooLarge = (limit: number) =>
  new Response(`request body too large (over BORGO_MAX_BODY=${limit})\n`, {
    status: 413,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });

// null the moment the read passes limit; the crossing chunk is dropped, so
// memory is limit plus one socket read, never the body
export async function readBodyWithin(
  body: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  // no copy for one chunk; the cast drops the SharedArrayBuffer a socket read
  // never produces, which BodyInit will not take
  if (chunks.length === 1) return chunks[0] as Uint8Array<ArrayBuffer>;
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

// null when too big: a declared length over the limit is refused unread, any
// other framing is counted as it arrives. shares the abort signal, since
// runAction and serve() both ask it. limit 0 and a body-less request pass
// through untouched
export async function limitRequestBody(req: Request, limit: number): Promise<Request | null> {
  if (limit <= 0 || req.body === null) return req;
  const declared = framedLength(req.headers);
  if (declared !== null && declared > limit) {
    void req.body.cancel().catch(() => {});
    return null;
  }
  const bytes = await readBodyWithin(req.body, limit);
  if (bytes === null) return null;
  return new Request(req.url, {
    method: req.method,
    headers: req.headers,
    body: bytes,
    signal: req.signal,
  });
}

// a head renders for real and drops only the body, cancelled so the ssr/gzip
// pipeline stops. a null body is a claim: bun frames it as Content-Length: 0,
// which for an unmeasured response is a lie, so a closed stream is used
// instead and bun frames the head as it framed the get
export function headResponse(method: string, res: Response): Response {
  if (method !== "HEAD" || !res.body) return res;
  const measured = res.headers.has("Content-Length");
  const headers = new Headers(res.headers);
  // bun 1.4.4 frames even the empty stream as Content-Length: 0, so the mark
  // tells the go front, which answers the client, that no length was measured
  if (!measured) headers.set(UNMEASURED_HEADER, "1");
  const headless = new Response(measured ? null : emptyStream(), {
    status: res.status,
    headers,
  });
  void res.body.cancel().catch(() => {});
  return headless;
}

const emptyStream = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });

// set-cookies collected from the api ride out on whatever response ends the
// request
// `before`: they were set before the answer's own, and the later of two of one name is the one a browser keeps
export function withCookies(res: Response, cookies: string[], before = false): Response {
  if (!cookies.length) return res;
  const headers = new Headers(res.headers);
  if (before) {
    cookies = [...cookies, ...headers.getSetCookie()];
    headers.delete("Set-Cookie");
  }
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(res.body, { status: res.status, headers });
}

// The answer to a request one of whose doors said notFound(): a loader, a
// layout's loader, middleware.ts. Each door of a page gets what an address
// that matches no route gets there - the props a client navigation fetches
// are told so and the browser loads the page whole, the document is the
// app's 404 page. A form posted from a page in the browser has no page to
// swap in: it is answered plainly, and the runtime reloads into the 404.
// Cookies the door set on the way are kept: a loader that signed somebody
// out before finding nothing has still signed them out.
export async function answerNotFound(
  req: Request,
  url: URL,
  said: Response,
  doors: {
    // the app's _404 rendered with these cookies, or null without one
    page: ((cookies: string[]) => Promise<Response>) | null;
    sendJson: (req: Request, value: unknown, init?: ResponseInit) => Response;
  },
): Promise<Response> {
  const cookies = said.headers.getSetCookie();
  void said.body?.cancel().catch(() => {});
  const noStore = { "Cache-Control": "private, no-store" };
  if (url.searchParams.get("__borgo") === "props") {
    return withCookies(doors.sendJson(req, { notFound: true }, { status: 404, headers: noStore }), cookies);
  }
  const fromRuntime = req.method === "POST" && req.headers.get("x-borgo-action") === "1";
  if (doors.page && !fromRuntime) {
    const page = await doors.page(cookies);
    // a 404 page whose own loader says notFound() has nothing left to say it with
    if (!page.headers.has(NOT_FOUND_HEADER)) return page;
    void page.body?.cancel().catch(() => {});
  }
  return withCookies(new Response("not found", { status: 404, headers: noStore }), cookies);
}

// dev client for a zero-js page: css swaps in place, anything else reloads.
// it also sets __BORGO_DEV__, because islands run js on a page that emits no
// props script, and without the flag registerServiceWorker installs a caching
// worker over a dev session
export const DEV_INLINE_CLIENT =
  '<script>window.__BORGO_DEV__=1;(()=>{const w=new EventSource("/__borgo/dev");' +
  'w.onmessage=(e)=>{const m=JSON.parse(e.data);if(m.type==="css"){for(const l of document.querySelectorAll(\'link[rel="stylesheet"]\'))l.href=l.href.split("?")[0]+"?t="+Date.now();}' +
  'else if(!m.stamp||(m.stamp>performance.timeOrigin&&Number(sessionStorage.getItem("borgo:devstamp")||0)<m.stamp)){if(m.stamp)sessionStorage.setItem("borgo:devstamp",String(m.stamp));location.reload();}};' +
  "})()</script>";

export type ShellParts = {
  // everything before <!--app-->, untouched but for the nonce slot of each
  // <script>, which every part below may hold
  start: string;
  scripts: boolean;
  // as text, not markup: the browser runtime assigns it to document.title
  title: string;
  // start split at </head>, with and without its <title>
  head: [string, string];
  headNoTitle: [string, string];
  // everything after <!--app-->, split at the props slot
  endProps: [string, string];
  // the tail of a hydrate=false page: no props, no client script - or the
  // islands entry, which hydrates only those
  // (`eager`: with the links to what that entry downloads for an island that is to live at once)
  zeroJsEnd: { plain: string; islands: string; eager: string };
  // the client's script tag when it stands before the page, in <head>: a page
  // that ships no javascript is written without it
  clientInStart?: string;
  // closes the props script: the shell title for the client-side router,
  // and the dev flag
  stateTail: string;
};

// which emitted file each name an index.html is written against became
export type AssetNames = Record<string, string>;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// escapeHtml emits the first four; apos is what an author types
const NAMED_REFS: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

// <title> holds html, document.title holds text: `Tom &amp; Jerry` must not
// reach the tab on the first client navigation. an unknown reference is left
// as written rather than half-decoded
export const decodeHtmlText = (s: string): string =>
  s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ref: string) => {
    const named = NAMED_REFS[ref.toLowerCase()];
    if (named !== undefined) return named;
    if (ref[0] !== "#") return whole;
    const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    // fromCodePoint throws out of range and yields a lone surrogate in range
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      return whole;
    }
    return String.fromCodePoint(code);
  });

// index.html keeps naming /assets/client.js while the build emits hashed
// names; an unrecorded name is left alone (a revalidation, not a 404)
export function resolveAssetUrls(shell: string, names: AssetNames): string {
  let resolved = shell;
  for (const [logical, emitted] of Object.entries(names)) {
    if (emitted && emitted !== logical) {
      resolved = resolved.replaceAll(`/assets/${logical}`, `/assets/${emitted}`);
    }
  }
  return resolved;
}

type TagAttr = { name: string; raw: string; value: string };

// scanned once at boot so a render only concatenates strings
// the state the browser is told the shell's language with, when it has one
// The shell's <html> start tag, found and taken apart as a tag: past any
// comment before it, attribute by attribute, a quoted value read to its
// quote. Read with a pattern, a ">" inside a value ended the tag early and
// a "lang=" inside another attribute's value was taken for the attribute
// (found by the verifier of 1.1).
export function htmlTag(start: string): { from: number; to: number; attrs: TagAttr[] } | null {
  let i = 0;
  for (;;) {
    const open = start.indexOf("<", i);
    if (open < 0) return null;
    if (start.startsWith("<!--", open)) {
      const close = start.indexOf("-->", open + 4);
      if (close < 0) return null;
      i = close + 3;
      continue;
    }
    if (/^<html[\s/>]/i.test(start.slice(open, open + 6))) {
      i = open;
      break;
    }
    i = open + 1;
  }
  const tag = readAttributes(start, i + 5);
  return tag && { from: i, ...tag };
}

// the attributes of a start tag whose name ends at i, and where the tag ends
function readAttributes(src: string, i: number): { to: number; attrs: TagAttr[] } | null {
  const attrs: TagAttr[] = [];
  const space = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
  while (i < src.length) {
    while (i < src.length && (space(src[i]) || src[i] === "/")) i++;
    if (i >= src.length) return null;
    if (src[i] === ">") return { to: i + 1, attrs };
    const at = i;
    while (i < src.length && !space(src[i]) && src[i] !== "=" && src[i] !== ">" && src[i] !== "/") i++;
    const name = src.slice(at, i).toLowerCase();
    let j = i;
    while (j < src.length && space(src[j])) j++;
    let value = "";
    if (src[j] === "=") {
      j++;
      while (j < src.length && space(src[j])) j++;
      const quote = src[j];
      if (quote === '"' || quote === "'") {
        const close = src.indexOf(quote, j + 1);
        if (close < 0) return null;
        value = src.slice(j + 1, close);
        j = close + 1;
      } else {
        const begin = j;
        while (j < src.length && !space(src[j]) && src[j] !== ">") j++;
        value = src.slice(begin, j);
      }
      i = j;
    }
    attrs.push({ name, raw: src.slice(at, i), value });
  }
  return null;
}

// where a <script> of index.html takes the nonce of the render it is part of
// where the tag of the islands' entry says the key of the page's islands
export const ISLANDS_SLOT = String.fromCharCode(1) + "borgo-islands" + String.fromCharCode(1);
export const NONCE_SLOT = String.fromCharCode(1) + "borgo-nonce" + String.fromCharCode(1);

// every <script> start tag of the shell, with the slot after its name. Read
// as markup: a comment, and the text of a script, style, title or textarea,
// hold no tag. A tag that names a nonce of its own keeps it, and gets none
export function markShellScripts(html: string): string {
  let out = "";
  let i = 0;
  const lower = html.toLowerCase();
  while (i < html.length) {
    const open = html.indexOf("<", i);
    if (open < 0) break;
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      const after = close < 0 ? html.length : close + 3;
      out += html.slice(i, after);
      i = after;
      continue;
    }
    const element = /^<(script|style|title|textarea)(?=[\s/>])/i.exec(html.slice(open, open + 11))?.[1]?.toLowerCase();
    if (!element) {
      out += html.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    const nameEnd = open + 1 + element.length;
    const tag = readAttributes(html, nameEnd);
    if (!tag) break;
    const close = lower.indexOf("</" + element, tag.to);
    const after = close < 0 ? html.length : close;
    const slot = element === "script" && !tag.attrs.some((a) => a.name === "nonce") ? NONCE_SLOT : "";
    out += html.slice(i, nameEnd) + slot + html.slice(nameEnd, after);
    i = after;
  }
  return out + html.slice(i);
}

// the same shell with lang as the one language its <html> says
export function withHtmlLang(start: string, lang: string): string {
  const tag = htmlTag(start);
  if (!tag) return start;
  const others = tag.attrs.filter((a) => a.name !== "lang").map((a) => " " + a.raw).join("");
  return start.slice(0, tag.from) + `<html${others} lang="${lang}">` + start.slice(tag.to);
}

// the same shell with <html> painted in a theme: data-theme, and the
// color-scheme the browser draws its own parts in. A style the shell's
// <html> already carries is kept after it, so the app's own word wins
export function withHtmlTheme(start: string, theme: Theme, axes: Record<string, string> = {}): string {
  const tag = htmlTag(start);
  if (!tag) return start;
  const attrs = themeAttributes(theme);
  const style = tag.attrs.find((a) => a.name === "style")?.value.trim() ?? "";
  const more = lookAttributes({ theme, axes });
  const others = tag.attrs.filter((a) => a.name !== "data-theme" && a.name !== "style" && !Object.hasOwn(more, a.name)).map((a) => " " + a.raw).join("");
  const painted = Object.entries(more).map(([name, value]) => ` ${name}="${value}"`).join("");
  const kept = style ? `;${style.replaceAll('"', "&quot;")}` : "";
  return start.slice(0, tag.from) + `<html${others} data-theme="${attrs["data-theme"]}"${painted} style="${attrs.style}${kept}">` + start.slice(tag.to);
}

const shellLang = (start: string): string => {
  const lang = safeLang(htmlTag(start)?.attrs.find((a) => a.name === "lang")?.value);
  return lang ? `;window.__BORGO_LANG__=${scriptJson(lang)}` : "";
};

// the build's files under another origin: every src and href of the shell
// that names /assets - the client entry, the stylesheet, the fonts and their
// preloads - and a meta tag that tells <Image> in the browser the same
export function withAssetOrigin(shell: string, origin: string): string {
  if (!origin) return shell;
  const moved = shell.replace(/(\s(?:src|href)\s*=\s*["'])\/assets\//gi, `$1${origin}/assets/`);
  const at = moved.indexOf("</head>");
  if (at === -1) return moved;
  return `${moved.slice(0, at)}<meta name="${ASSET_ORIGIN_META}" content="${origin}">${moved.slice(at)}`;
}

// `devMark`: what a dev page sets window.__BORGO_DEV__ to, as script text:
// 1, or the dev session's token, which the page's own dev client sends back
// to /__borgo/dev (server.ts; dev-errors.ts says why it is the page that has it)
export function prepareShell(source: string, dev: boolean, names: AssetNames = {}, assetOrigin = "", devMark = "1", islandModules: { entry: readonly string[]; react: readonly string[] } = { entry: [], react: [] }): ShellParts {
  const origin = dev ? "" : assetOrigin;
  let shell = withAssetOrigin(resolveAssetUrls(source, names), origin);
  const assets = `${origin}/assets/`;
  // the refresh prelude must finish before any app chunk evaluates, and
  // module scripts in document order are the one sequencing the chunk graph
  // cannot reshuffle: injected ahead of the client tag, dev only
  if (dev) {
    shell = shell.replace(
      /(<script\b[^>]*src="\/assets\/(?:client|islands-client)[^"]*"[^>]*><\/script>)/,
      '<script type="module" src="/assets/refresh.js"></script>$1',
    );
  }
  shell = markShellScripts(shell);
  const [start, end = ""] = shell.split("<!--app-->");
  // decoded once: downstream sees the title as data
  const title = decodeHtmlText(shell.match(/<title>(.*?)<\/title>/s)?.[1] ?? "");
  const splitAtHead = (html: string): [string, string] => {
    const at = html.indexOf("</head>");
    return at === -1 ? [html, ""] : [html.slice(0, at), html.slice(at)];
  };
  const PROPS_SLOT = "<!--props-->";
  const splitAtProps = (html: string): [string, string] => {
    const at = html.indexOf(PROPS_SLOT);
    return at === -1 ? [html, ""] : [html.slice(0, at), html.slice(at + PROPS_SLOT.length)];
  };
  // any attribute order on the client script tag; matched on the resolved
  // name the shell now carries
  const clientSrc = escapeRe(names["client.js"] ?? "client.js");
  const clientScriptRe = new RegExp(
    `[ \\t]*<script\\b[^>]*src="${escapeRe(assets)}${clientSrc}"[^>]*></script>\\r?\\n?`,
  );
  const islandsSrc = names["islands-client.js"] ?? "islands-client.js";
  const clientInStart = start.match(clientScriptRe)?.[0];
  const zeroJsTail = (islands: readonly string[] | null) => {
    const links = (islands ?? []).map((name) => `<link rel="modulepreload" href="${assets}${name}"${NONCE_SLOT}>`).join("");
    const entry = islands ? `${links}<script${NONCE_SLOT} type="module" src="${assets}${islandsSrc}"${ISLANDS_SLOT}></script>` : "";
    const inline = dev ? DEV_INLINE_CLIENT.replace("window.__BORGO_DEV__=1;", () => `window.__BORGO_DEV__=${devMark};`).replace("<script>", `<script${NONCE_SLOT}>`) : "";
    if (!clientInStart) return end.replace(PROPS_SLOT, inline).replace(clientScriptRe, entry);
    // nothing to take the place of here: the islands' entry goes where the
    // props of a hydrated page would, or before the body closes
    const slot = end.includes(PROPS_SLOT) ? PROPS_SLOT : "</body>";
    return end.replace(slot, inline + entry + (slot === PROPS_SLOT ? "" : slot));
  };
  return {
    start,
    scripts: dev || shell.includes(NONCE_SLOT),
    title,
    head: splitAtHead(start),
    headNoTitle: splitAtHead(start.replace(/<title>.*?<\/title>/s, "")),
    endProps: splitAtProps(end),
    zeroJsEnd: { plain: zeroJsTail(null), islands: zeroJsTail(islandModules.entry), eager: zeroJsTail([...islandModules.entry, ...islandModules.react]) },
    ...(clientInStart ? { clientInStart } : {}),
    // the shell's own language rides with its title: the document a page
    // with a lang of its own was rendered into no longer says what it was
    stateTail: `;window.__BORGO_TITLE__=${scriptJson(title)}${shellLang(start)}${dev ? `;window.__BORGO_DEV__=${devMark}` : ""}</script>`,
  };
}

export type LoaderResult = Record<string, unknown> | Response;

// the messages the page ships, not every one the server holds: the title a
// client navigation reads must be the one the document was written with
// the build an answer is of, for the tab that compares it with its own
const buildSaid = (options: { build?: string; buildFor?: (req: Request) => string }, req: Request): { build?: string } => {
  const build = options.buildFor?.(req) ?? options.build;
  return build ? { build } : {};
};

const headContextOf = (language: I18nPayload | null, site: Site | null = null, origin: string | null = null) => ({
  ...(language
    ? {
        lang: language.lang,
        t: createTranslator(language.lang, language.messages ?? {}),
        ...(language.alternates ? { alternates: language.alternates } : {}),
      }
    : {}),
  ...placeFact(site),
  // a site's origin is the one origin of what is served for it
  ...((site?.origin ?? origin) ? { origin: (site?.origin ?? origin)! } : {}),
});

function actionLanguage(options: ActionOptions, req: Request, route: Route): { lang?: string; t: Translate } {
  const lang = options.languageFor?.(req, route);
  return { ...(lang ? { lang } : {}), t: lang && options.translatorFor ? options.translatorFor(lang) : createTranslator(lang ?? "en", {}) };
}

// the page's language for the browser, where the runtime and the islands
// read it: json, which a content security policy does not run
export const I18N_SCRIPT_ID = "borgo-i18n";
// the site of sites.ts the document was served for, read by useSite in the browser
export const SITE_SCRIPT_ID = "borgo-site";
const siteScript = (site: Site, nonceAttr: string, tenantStamp?: string) =>
  tenantStamp ? `<script type="application/json" id="${TENANT_SCRIPT_ID}" data-v="${tenantStamp}"${nonceAttr}>${scriptJson(site)}</script>` : `<script type="application/json" id="${SITE_SCRIPT_ID}"${nonceAttr}>${scriptJson(site)}</script>`;
// the origin a head is told (HeadContext.origin) in an app without sites.ts,
// for the head a client navigation writes: the same on both sides
export const ORIGIN_SCRIPT_ID = "borgo-origin";
const originScript = (origin: string, nonceAttr: string) =>
  `<script type="application/json" id="${ORIGIN_SCRIPT_ID}"${nonceAttr}>${scriptJson(origin)}</script>`;
// the nonce of the response, like every other script of the document,
// json or not: a policy that names the nonce is read the same on every tag
const navScript = (nav: readonly unknown[]) => `;window.__BORGO_NAV__=${scriptJson(nav)}`;
const i18nScript = (language: I18nPayload, nonceAttr: string) =>
  `<script type="application/json" id="${I18N_SCRIPT_ID}"${nonceAttr}>${scriptJson(language)}</script>`;

export type RenderPageOptions = {
  dev: boolean;
  // told when the headers of a page have left, and when it is drawn to its end (api-context.ts)
  page?: { left(req: Request): void; over(req: Request): void };
  // BORGO_ENGINE=2, a page that says hydrate = false: the "use client" boundaries the renderer wrote into the
  // body, asked for once the body is rendered - what the page's script carries, and the entry that hydrates them
  // (server.ts). Absent, or null for a page that drew none: the document ends as it always did
  boundaries?: () => { records: readonly unknown[]; entry: string; preload: readonly string[]; wait?: string; kept?: boolean } | null;
  // what is written in front of the last scripts of a server page, told what stands before them (keep-server.ts, ending)
  ending?: (end: PageEnd) => string;
  shell: ShellParts;
  security: Security | null;
  // (BORGO_NAVIGATION) what a tab that begins with this page is told: window.__BORGO_NAV__ of tab.ts
  nav?: () => readonly unknown[];
  // the address of the entry that brings the way to the next page to one of islands alone
  navEntry?: string;
  // attributes minted onto a fresh csrf cookie (path, samesite, secure)
  csrfCookieAttrs: string;
  // a render whose output may be served to more than one visitor (isr): no
  // csrf cookie is minted and no token reaches the bytes - a page that uses
  // <CsrfField /> still renders the field, which is exactly how the cache's
  // residue check catches it and refuses to share the copy
  sharedRender?: boolean;
  // the page's loader wired to the api client; collects set-cookie headers
  runLoader: (
    req: Request,
    route: Route,
    params: RouteParamValues,
    onSetCookie: (cookies: string[]) => void,
  ) => Promise<LoaderResult>;
  // the page component wrapped in its layouts - serve() owns react
  compose: (route: Route, props: Record<string, unknown>) => import("react").ReactNode;
  // react-dom's renderToReadableStream, narrowed to what the render asks
  renderToStream: (
    element: import("react").ReactNode,
    init: { nonce?: string; onError: (error: unknown) => void },
  ) => Promise<RenderStream>;
  // the local-path redaction, over the props json and the head alike
  redactText?: (text: string) => string;
  // the page's language, in an app with i18n.ts: on <html>, in the head's
  // alternates, and handed to the browser for what renders there
  i18n?: (req: Request, route: Route, params: RouteParamValues, held?: string | null) => I18nPayload | null;
  // the scripts of client/ the route's page and layouts ask for, as the
  // tags of its head, each carrying this render's nonce
  entryTags?: (route: Route, nonceAttr: string, preloaded: ReadonlySet<string>) => string;
  // the islands of other frameworks, in an app that has any: those of one
  // document, which are told of `page` where it does not hydrate
  adapterIslands?: (page: PageIslands | null) => import("./adapter-server").DocumentIslands;
  // the theme the visitor's cookie asks for, in an app with theme.ts: on
  // <html> from the first byte, and what useTheme reads on the server
  theme?: (req: Request) => Theme | null;
  // the value of each axis of theme.ts, beside the theme on <html>; absent without any
  axes?: (req: Request) => Record<string, string>;
  // the text of the script that resolves the app's own themes (themeScript),
  // in every document's head under the render's nonce; absent without any
  themeScript?: string;
  // the page's card, named in its head
  cardHead?: (req: Request, route: Route, head: Head, props: Record<string, unknown>, language: I18nPayload | null, params: RouteParamValues) => Head;
  // in an app with sites.ts: the site the request is for, and the shell of
  // that site - its feeds and its analytics in the head
  site?: (req: Request) => Site | null;
  shellFor?: (req: Request) => ShellParts;
  // in an app with tenants, where site is the request's tenant: what a tab
  // compares a later answer with
  tenantStamp?: (req: Request) => string;
  // ...and whether its origin is https, where the csrf cookie is Secure
  tenantSecure?: (req: Request) => boolean;
  // in an app without sites.ts: the origin its addresses are written under,
  // i18n.ts's or BORGO_ORIGIN's, which a head is told. Configuration, read
  // at boot: nothing of a request
  origin?: string | null;
  // the scripts a page needs before its entry has run, by url: one
  // <link rel="modulepreload"> each in its head (modulePreloads in build.ts)
  modulePreloads?: (route: Route) => readonly string[];
  // BORGO_VITALS: the text of the vitals script (vitals.ts), written into
  // every document's head under the render's nonce; absent when off
  vitals?: string;
  // injectable for tests
  randomToken?: () => string;
  onError?: (value: unknown) => void;
};

// what renderToStream hands back: the rendered body as a stream, and, when
// it can tell, whether anything is still pending. allReady is react's own:
// settled once every suspense boundary has resolved. whole is the body at
// once, the same bytes the iteration would yield, for a render with nothing
// pending: gathered without a stream layer per chunk
export type RenderStream = AsyncIterable<Uint8Array> & {
  allReady?: Promise<unknown>;
  whole?: () => Promise<Uint8Array>;
};

// whether a promise has already settled as fulfilled, asked without waiting
// on it: a reaction attached to a settled promise runs before the
// continuation of an await queued after it. A pending or rejected one is no
export const fulfilledNow = async (promise: Promise<unknown> | undefined): Promise<boolean> => {
  if (!promise) return false;
  let fulfilled = false;
  promise.then(
    () => (fulfilled = true),
    () => {},
  );
  await Promise.resolve();
  return fulfilled;
};

// What stands around a page whoever draws it - its document, or the answer to a navigation: the language, the head as
// the page and its cards say it, and the contexts a component reads
export type PageParts = Pick<RenderPageOptions, "site" | "i18n" | "origin" | "cardHead" | "theme" | "axes">;
export function pageParts(req: Request, route: Route, params: RouteParamValues, status: number, props: Record<string, unknown>, options: PageParts, held?: string | null) {
  // (the page is drawn here with its messages; what is said to a tab that holds them goes without)
  const dressed = pageAround(req, route, params, options);
  const { site, language } = dressed;
  const told = held ? (options.i18n?.(req, route, params, held) ?? null) : language;
  const localized = localizeHead(resolveHead(route.module, props, headContextOf(language, site, options.origin ?? null)), language);
  const head = options.cardHead && status === 200 ? options.cardHead(req, route, localized, props, language, params) : localized;
  return { ...dressed, told, head };
}
// (what of it a part of a page has too, which is drawn without its page)
export function pageAround(req: Request, route: Route, params: RouteParamValues, options: Pick<PageParts, "site" | "i18n" | "theme" | "axes">) {
  const site = options.site?.(req) ?? null;
  const language = options.i18n?.(req, route, params) ?? null;
  const theme = options.theme?.(req) ?? null;
  const axes = options.axes?.(req);
  return { site, language, theme, axes, around: (element: import("react").ReactNode) => withTheme(withSite(withI18n(element, language), site), theme, axes) };
}

const gatherBody = async (chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks) parts.push(chunk);
  return Buffer.concat(parts);
};

// (not a generator: its return() would wait for the part under way, and a reader who goes away ends the render)
const seen = (chunks: AsyncIterable<Uint8Array>, told: PageIslands): AsyncIterable<Uint8Array> => ({
  [Symbol.asyncIterator]() {
    const parts = chunks[Symbol.asyncIterator]();
    return {
      async next() {
        const part = await parts.next();
        if (!part.done) told.see(part.value);
        return part;
      },
      return: async () => (await parts.return?.()) ?? { done: true, value: undefined },
    };
  },
});

// The token of a request's forms, and what its cookie is called: over https the
// cookie has the name no sibling can set, and a bare one - of 1.x, or tossed -
// is replaced by a fresh token and never adopted
function formCookie(req: Request, options: Pick<RenderPageOptions, "csrfCookieAttrs" | "tenantSecure">) {
  const attrs = options.csrfCookieAttrs;
  const csrfCookieAttrs = options.tenantSecure?.(req) && !attrs.includes("Secure") ? `${attrs}; Secure` : attrs;
  const cookieHeader = req.headers.get("cookie");
  const csrfCookie = csrfCookieAttrs.includes("Secure") ? HOST_PREFIX + CSRF_COOKIE : CSRF_COOKIE;
  const readable = csrfCookie === CSRF_COOKIE || hasCookie(cookieHeader, csrfCookie);
  return { csrfCookie, csrfCookieAttrs, cookieHeader, cookieToken: readable ? csrfCookieValue(cookieHeader) : "" };
}
// ...set by the document itself, where its headers have left
const cookieScript = (name: string, token: string, attrs: string, nonceAttr: string) =>
  `<script${nonceAttr}>document.cookie=${scriptJson(`${name}=`)}+${maskedTokenScript(token)}+${scriptJson(`; ${attrs}`)}</script>`;

// What a page that never hydrates tells the browser before its islands' own
// scripts: nothing, where it drew no client component and no island of React's
function serverScripts(
  req: Request,
  options: Pick<RenderPageOptions, "nav" | "navEntry" | "tenantStamp" | "origin">,
  { bound, reacts, shell, policy, language, site, nonceAttr, redactText }: { bound: ReturnType<NonNullable<RenderPageOptions["boundaries"]>>; reacts: boolean; shell: ShellParts; policy: string; language: I18nPayload | null; site: Site | null; nonceAttr: string; redactText: (text: string) => string },
): string {
  // (a tab that goes on by data may come to a hydrated page, which writes its head in the browser and asks for the origin)
  // (one of islands alone is given the entry of a page with no client component of its own: the way to the next page is there)
  const roads = !bound && reacts && options.nav ? options.navEntry : undefined;
  const tab = (bound || roads) && options.nav ? navScript(options.nav()) + policy + shell.stateTail.slice(0, -"</script>".length) : undefined;
  const said = reacts || bound ? (language ? i18nScript(language, nonceAttr) : "") + (site ? siteScript(site, nonceAttr, options.tenantStamp?.(req)) : tab && options.origin ? originScript(options.origin, nonceAttr) : "") : "";
  return said + (bound ? boundaryTail(tab ? { ...bound, nav: tab } : bound, nonceAttr, redactText) : roads ? `<script${nonceAttr}>${tab!.slice(1)}</script><script type="module" src="${escapeHtml(roads)}"${nonceAttr}></script>` : "");
}

/**
 * The parts of a kept page that are one visitor's (live-server.ts), as lines
 * the front reads: ["v"] at once, then ["p", n, html], ["x", n] for one that
 * failed or ["b", n] for one that bars the page from being kept, as each is
 * drawn, and ["z", html] - the end of the page, with what the parts need of it.
 * ["c", html] comes before the first part with a form, once: its cookie, which
 * a form that is there already is not to wait for the slowest part to have.
 */
export function renderLive(
  req: Request,
  route: Route,
  params: RouteParamValues,
  options: RenderPageOptions,
  ask: LiveAsk,
  draw: (part: LivePart, n: number, around: (element: import("react").ReactElement) => import("react").ReactNode, nonce: string) => Promise<DrawnPart>,
): Response {
  const { redactText = (text) => text, randomToken = () => crypto.randomUUID().replaceAll("-", "") } = options;
  const { nonce, page } = ask;
  const nonceAttr = nonce ? ` nonce="${nonce}"` : "";
  const { csrfCookie, csrfCookieAttrs, cookieToken } = formCookie(req, options);
  const csrfToken = cookieToken || randomToken();
  let formed = false;
  let cookied = Boolean(cookieToken);
  const { site, language, around: dressed } = pageAround(req, route, params, options);
  const told = new PageIslands(randomToken, page.islands, page.token);
  const adapters = options.adapterIslands?.(told);
  if (adapters) adapters.resume(page.adapters);
  const islands = { rendered: 0 };
  const watch: import("./adapter-islands").IslandWatch = () => void islands.rendered++;
  watch.react = told;
  if (adapters) watch.adapter = adapters;
  const around = (element: import("react").ReactNode) => withCsrf(dressed(withIslandWatch(element, watch)), csrfToken, () => (formed = true));
  const shell = options.shellFor?.(req) ?? options.shell;
  const ending = (): string => {
    const reacts = islands.rendered > (adapters?.count ?? 0);
    const policy = routeCsp(route).key ? `;window.__BORGO_CSP__=${scriptJson(routeCsp(route).key)}` : "";
    const { table, tag, eager } = told.tail(redactText);
    return (
      (reacts && !page.reacts && !page.bound ? serverScripts(req, options, { bound: null, reacts, shell, policy, language, site, nonceAttr, redactText }) : "") +
      table +
      (adapters?.tail(nonceAttr, tag) ?? "") +
      (reacts || page.reacts ? shell.zeroJsEnd[eager ? "eager" : "islands"].replace(ISLANDS_SLOT, tag) : shell.zeroJsEnd.plain).replaceAll(NONCE_SLOT, nonceAttr)
    );
  };
  return partsAnswer(ask.parts, async (part, n, say) => {
    const drawn = await draw(part, n, around, nonce);
    if (formed && !cookied) {
      cookied = true;
      say("c", cookieScript(csrfCookie, csrfToken, csrfCookieAttrs, nonceAttr));
    }
    return "html" in drawn ? { html: redactText(told.settled(drawn.html)) } : drawn;
  }, ending, options.onError ?? console.error);
}

// The parts of a page as the front reads them (isr_live.go), each when it is there
export function partsAnswer(parts: LivePart[], draw: (part: LivePart, n: number, say: (...line: unknown[]) => void) => Promise<DrawnPart>, ending: () => string, onError: (error: unknown) => unknown): Response {
  let gone = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const say = (...line: unknown[]) => {
        if (!gone) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      };
      say("v");
      void Promise.all(
        parts.map(async (part, n) => {
          const drawn = await draw(part, n, say);
          if ("html" in drawn) say("p", n, drawn.html);
          else say("bar" in drawn ? "b" : "x", n);
        }),
      )
        .then(() => say("z", ending()))
        .catch(onError)
        .finally(() => {
          if (!gone) controller.close();
        });
    },
    cancel() {
      gone = true;
    },
  });
  return new Response(body, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "private, no-store", [LIVE_HEADER]: "1" } });
}

export async function renderPage(
  req: Request,
  route: Route,
  params: RouteParamValues,
  status: number,
  options: RenderPageOptions,
  extraProps?: Record<string, unknown>,
  extraCookies: string[] = [],
): Promise<Response> {
  const {
    dev,
    security,
    runLoader,
    compose,
    renderToStream,
    redactText = (text) => text,
    randomToken = () => crypto.randomUUID().replaceAll("-", ""),
    onError = console.error,
  } = options;

  const shell = options.shellFor?.(req) ?? options.shell;
  const apiCookies = [...extraCookies];
  const loaded = await runLoader(req, route, params, (c) => apiCookies.push(...c));
  // a loader may short-circuit with a response, e.g. redirect() as a guard
  if (loaded instanceof Response) return withCookies(loaded, apiCookies);
  const props = extraProps ? { ...loaded, ...extraProps } : loaded;

  // one token for the cookie and every <CsrfField />. a shared render mints
  // nothing: a token frozen into a copy served to everyone matches nobody's
  // cookie, so the field renders empty and the cache's residue check refuses
  // the page rather than sharing a broken form that looks like a working one
  const { csrfCookie, csrfCookieAttrs, cookieHeader, cookieToken: held } = formCookie(req, options);
  const cookieToken = options.sharedRender ? "" : held;
  const csrfToken = options.sharedRender ? "" : cookieToken || randomToken();
  // The cookie is issued to a browser that has a use for it, and a page
  // nobody posts from sets none. Three uses: a <CsrfField /> rendered into
  // this document, which is told below; a session, whose calls to /api echo
  // the token; and a token that cannot be read - duplicates that disagree -
  // which a fresh one replaces. Under all three, a post from another origin
  // is refused by the browser's own word (foreignOrigin), token or not
  const csrf = { used: false, sent: false };
  const unreadable = !cookieToken && hasOwnCookie(cookieHeader, CSRF_COOKIE);
  const mintable = !cookieToken && !options.sharedRender;

  // minted before the render: react's own suspense scripts need the nonce
  const nonce = security?.needsNonce ? randomToken() : "";
  // what the page and its layouts add to the policy, checked at boot
  const pageCsp = routeCsp(route);

  // serialized before the render: a bigint or a cycle throws here, and a
  // render already in flight would be walked to the end for nobody
  const propsJson = route.module.hydrate === false ? "" : redactText(scriptJson(props));

  const { site, language, head, theme, axes, around } = pageParts(req, route, params, status, props, options);
  // whether an <Island> rendered, wherever it sits: the page, a layout, a
  // component either of them draws. Read when the stream has ended, which
  // is after every suspense boundary has resolved
  const islands = { rendered: 0 };
  // what is mounted on a page that does not hydrate, and with what: said once, at its end (island-table.ts)
  const told = route.module.hydrate === false ? new PageIslands(randomToken) : null;
  const adapters = options.adapterIslands?.(told);
  const watch: import("./adapter-islands").IslandWatch = () => void islands.rendered++;
  if (told) watch.react = told;
  if (adapters) watch.adapter = adapters;
  const tree = withCsrf(
    around(withIslandWatch(compose(route, props), watch)),
    csrfToken,
    () => (csrf.used = true),
  );
  let stream: Awaited<ReturnType<typeof renderToStream>>;
  try {
    stream = await renderToStream(tree, {
      nonce: nonce || undefined,
      onError(error) {
        onError(error);
      },
    });
  } catch (error) {
    options.page?.over(req);
    throw error;
  }

  // filled before anything rendered joins the shell: a slot in rendered
  // text must never become a nonce
  const nonceAttr = nonce ? ` nonce="${nonce}"` : "";
  const fill = shell.scripts ? (part: string) => part.replaceAll(NONCE_SLOT, nonceAttr) : (part: string) => part;
  const noClient = route.module.hydrate === false ? shell.clientInStart : undefined;
  const opening = noClient ? (part: string) => fill(part.replace(noClient, "")) : fill;
  let start = opening(shell.start);
  // a page that ships no javascript is asked for none
  const preloads = route.module.hydrate === false ? [] : (options.modulePreloads?.(route) ?? []);
  let injected = redactText(headHtml(head));
  for (const href of preloads) injected += `<link rel="modulepreload" href="${escapeHtml(href)}"${nonceAttr}>`;
  // the entries of client/ are borgo's own markup, from the build's record:
  // past the redaction, and without a chunk the page's own preloads named
  injected += options.entryTags?.(route, nonceAttr, new Set(preloads)) ?? "";
  // the islands of other frameworks the first part drew: their stylesheets, in time for it
  if (adapters) injected += adapters.headHtml(nonceAttr, redactText);
  // the vitals script, borgo's own as well, on every page - one that ships no
  // javascript of its own too: what a visitor waits for is measured where
  // nothing hydrates as much as where something does
  if (options.themeScript) injected += `<script${nonceAttr}>${options.themeScript}</script>`;
  if (options.vitals) injected += vitalsTag(options.vitals, nonceAttr);
  if (injected) {
    const [before, after] = head.title ? shell.headNoTitle : shell.head;
    // an icon or a manifest the head names is the document's: index.html's own steps aside
    const shown = shownRels(head);
    start = opening(withoutShellLinks(before, shown)) + injected + opening(after);
  }
  // a page in a language of its own says so on <html>, in place of the
  // shell's: one attribute, whatever the shell wrote there
  const lang = safeLang(head.lang);
  if (lang) {
    start = withHtmlLang(start, lang);
  }
  if (theme) start = withHtmlTheme(start, theme, axes);

  // what renders in the browser is told the language too: the islands of a
  // page without a bundle, and the page that hydrates. Written once the body
  // has streamed: only then is it known whether an island rendered
  // the policy this document was served under, when the page adds to it:
  // a client navigation to a page under another one is the browser's
  const policy = pageCsp.key ? `;window.__BORGO_CSP__=${scriptJson(pageCsp.key)}` : "";
  const end = (): string => {
    options.page?.over(req);
    if (route.module.hydrate === false) {
      // no props and no client script; islands get their own entry, and a
      // page that rendered none ships no javascript at all
      const bound = options.boundaries?.() ?? null;
      const reacts = islands.rendered > (adapters?.count ?? 0);
      const scripts = serverScripts(req, options, { bound, reacts, shell, policy, language, site, nonceAttr, redactText });
      // (the children that wait are in it, with the markers of their islands)
      told!.see(encoder.encode(scripts));
      const { table, tag, eager } = told!.tail(redactText);
      return (
        scripts +
        (options.ending?.({ bound: bound !== null, token: bound?.records[0] as string | undefined, reacts, adapters: adapters?.state() ?? null, islands: told!.state() }) ?? "") +
        table +
        (adapters?.tail(nonceAttr, tag) ?? "") +
        fill(reacts ? shell.zeroJsEnd[eager ? "eager" : "islands"].replace(ISLANDS_SLOT, tag) : shell.zeroJsEnd.plain)
      );
    }
    // the origin only to a page whose head is written again in the browser:
    // a site carries its own, and an island reads no head
    const said =
      (language ? i18nScript(language, nonceAttr) : "") +
      (site ? siteScript(site, nonceAttr, options.tenantStamp?.(req)) : options.origin ? originScript(options.origin, nonceAttr) : "");
    const tag = nonce ? `<script nonce="${nonce}">` : "<script>";
    // which page this document is, by its file: the address does not say -
    // middleware.ts may have rewritten it, and _404 and _500 answer at
    // addresses of other pages. The client hydrates what it is told was
    // rendered, not what it would have matched
    return `${said}${fill(shell.endProps[0])}${tag}window.__PROPS__=${propsJson};window.__BORGO_ROUTE__=${scriptJson(route.file)}${policy}${options.nav ? navScript(options.nav()) : ""}${shell.stateTail}${fill(shell.endProps[1])}`;
  };

  // the shell is rendered: a field in it has been read by now
  const signedIn =
    hasOwnCookie(cookieHeader, "borgo_session") || apiCookies.some((cookie) => /^\s*(?:__Host-)?borgo_session=[^;\s]/.test(cookie));
  if (mintable && (csrf.used || signedIn || unreadable)) {
    apiCookies.push(`${csrfCookie}=${csrfToken}; ${csrfCookieAttrs}`);
    csrf.sent = true;
  }
  // A field under a suspense boundary is read after the headers have left.
  // Its token still has to be the cookie's, or the browser that takes the
  // page over would write another into the same field: the cookie is set by
  // the document itself, at its end. A page that streams no such field pays
  // nothing, and one whose script is refused is still covered by the
  // browser's word on who posted
  const lateCookie = () =>
    mintable && csrf.used && !csrf.sent ? cookieScript(csrfCookie, csrfToken, csrfCookieAttrs, nonceAttr) : "";

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-store",
    Vary: "Accept-Encoding",
  });
  // the page's own additions go into its document's policy alone: a policy
  // with no nonce in it is the security layer's to add when the page adds
  // nothing, and written here when it does
  if (pageCsp.key && security?.policyFor) {
    const policy = withCsp(security.policyFor(nonce), pageCsp.csp);
    if (policy) headers.set("Content-Security-Policy", policy);
  } else if (nonce) headers.set("Content-Security-Policy", security!.cspFor(nonce));
  for (const c of apiCookies) headers.append("Set-Cookie", c);
  options.page?.left(req);
  // gzip only, brotli is too slow for dynamic responses
  const gzip = !dev && !!pickEncoding(req.headers.get("accept-encoding"), GZIP);
  if (gzip) headers.set("Content-Encoding", "gzip");

  // A render with nothing pending leaves as one body: the shell, react's
  // bytes and the tail joined, deflated by Bun.gzipSync for a gzip client,
  // with its length. Through the streams below, a 2 kB page cost three
  // stream layers of promises per chunk and a node:zlib stream with a flush
  // per chunk, on the thread that renders: three times the identity render
  // for a gzip client, and five pieces for the front to read and flush. The
  // bytes are the stream's: the same tail, written after the body, so the
  // islands and the late cookie are read when they are now. Anything still
  // pending streams as before - a suspense boundary arrives when it
  // resolves - and a promise that cannot be read as settled right now only
  // costs the fast path, never correctness
  if (await fulfilledNow(stream.allReady)) {
    const rendered = await (stream.whole ? stream.whole() : gatherBody(stream));
    told?.see(rendered);
    const document = Buffer.concat([encoder.encode(start), rendered, encoder.encode(lateCookie() + end())]);
    const sent = gzip ? Bun.gzipSync(document) : document;
    headers.set("Content-Length", String(sent.byteLength));
    return new Response(sent, { status, headers });
  }

  // react-dom's bun build misbehaves under a manual reader pump
  const body = documentStream(start, told ? seen(stream, told) : stream, () => lateCookie() + end());
  // no length: a stream's is unknown up front
  return new Response(gzip ? gzipStream(body) : body, { status, headers });
}

const encoder = new TextEncoder();

// an action's own headers survive the translation to json. location and
// set-cookie are re-stated by the envelope and the append below, content-*
// would describe a body this response no longer carries
export function carryHeaders(from: Response, json: Response): Response {
  const headers = new Headers(json.headers);
  from.headers.forEach((value, key) => {
    const k = key.toLowerCase();
    if (k === "location" || k === "set-cookie" || k.startsWith("content-")) return;
    headers.set(key, value);
  });
  for (const c of from.headers.getSetCookie()) headers.append("Set-Cookie", c);
  // the body goes nowhere and holds whatever is behind it (an upstream
  // socket, a file handle) until cancelled; a hand-built 302 often has one
  void from.body?.cancel().catch(() => {});
  return new Response(json.body, { status: json.status, headers });
}

// the loader after an action sees the jar as the action left it
export function freshCookieRequest(req: Request, setCookies: string[]): Request {
  if (!setCookies.length) return req;
  const headers = new Headers(req.headers);
  const cookie = freshCookieHeader(req.headers.get("cookie"), setCookies, pageAddress(req, true));
  if (cookie) headers.set("cookie", cookie);
  else headers.delete("cookie");
  return new Request(req.url, { method: req.method, headers });
}

// the match a request already did, handed on
export type RouteMatch = { route: Route; params: RouteParamValues };

// An entry of the context that says when it is read. For all else it is the
// plain property it stands for: assigned, redefined, deleted or copied, it is
// the loader's own from there on, on the object that was written to
function toldWhenRead<T extends object>(ctx: T, name: string, read: () => unknown): T {
  return Object.defineProperty(ctx, name, {
    enumerable: true,
    configurable: true,
    get: read,
    set(this: object, value: unknown) {
      Object.defineProperty(this, name, { value, enumerable: true, configurable: true, writable: true });
    },
  });
}

// The request of the copy everybody is served, as a page's loader is given it.
// It has nobody's cookie; who asks for one is told on, since the page they get
// is the one of who is not signed in. A clone of it says nothing
function nobodysRequest(req: Request, read: (what: string) => void): Request {
  const own = new Request(req.url, { headers: req.headers });
  // (the number of the visit that caused it, for borgo's own calls)
  for (const name of ["traceparent", "tracestate"]) own.headers.delete(name);
  for (const method of ["get", "has"] as const) {
    const real = Headers.prototype[method];
    Object.defineProperty(own.headers, method, {
      configurable: true,
      writable: true,
      value: (name: string) => {
        if (/^(cookie|authorization|user-agent|x-forwarded-for)$/i.test(name)) read(`the ${name.toLowerCase()} header`);
        return (real as (this: Headers, name: string) => unknown).call(own.headers, name);
      },
    });
  }
  return own;
}

export type RunLoaderFn = (
  req: Request,
  route: Route,
  params: RouteParamValues,
  onSetCookie?: (cookies: string[]) => void,
) => Promise<LoaderResult>;

// What LoaderContext.once keeps for one run of a route's loaders: a promise
// per key, started by whoever asked first. Wrapped in a then, so a load that
// throws before its first await is a rejection like any other.
export function onceFor(): LoaderContext["once"] {
  const kept = new Map<string, Promise<unknown>>();
  return <T>(key: string, load: () => T | Promise<T>) => {
    let asked = kept.get(key);
    if (!asked) {
      asked = Promise.resolve().then(load);
      kept.set(key, asked);
    }
    return asked as Promise<T>;
  };
}

// The two ways a route's loaders are run for a request, wired to what the
// request carries. Here and not inside serve(): which page is the error
// page, and what a guard is handed to read, are decisions with a test.
export function routeLoaders(wiring: {
  apiUrl: string;
  serverError: Route | null;
  apiFor: (req: Request, onSetCookie?: (cookies: string[]) => void) => ApiClient;
  sessionFor: (req: Request) => LoaderContext["session"];
  localsFor: (req: Request) => LoaderContext["locals"];
  // the language of the page, in an app with i18n.ts, and its messages
  languageFor?: (req: Request, route: Route) => string;
  translatorFor?: (lang: string) => Translate;
  // the visitor's country (countryFrom); "" when absent
  countryFor?: (req: Request) => string;
  // the theme of theme.ts the request's cookie asks for; absent without one
  themeFor?: (req: Request) => Theme;
  // the site of sites.ts the request is for; absent without one
  siteFor?: (req: Request) => Site | null;
  // whether the request is the go front's cache asking for the copy every
  // visitor is served, and where to say that a loader read the country there
  sharedRender?: (req: Request) => boolean;
  // told what a loader reads of a visitor in that copy, where nobody is there: null in an app that does not ask (keep-server.ts)
  sharedRead?: (req: Request) => ((what: string) => void) | null;
  // told that one read the session in it, in any app: who keeps the copy says so, once it is one
  sharedSession?: (req: Request) => void;
  // the request as the page is told of it: a navigation by data asks for the page's own address (navigation-server.ts)
  told?: (req: Request) => Request;
  // a request made here for work that is part of another: what it calls is counted with that one (visits.ts)
  partOf?: (own: Request, req: Request) => void;
  // what the request may ask of borgo-framework/permissions
  permissionsFor?: (req: Request) => GivenPermissions;
  // whether the request draws the copy of a page whose guards run for each visitor before it is sent
  verdictFirst?: (req: Request, route: Route) => boolean;
  warn?: (line: string) => void;
}): { runLoader: RunLoaderFn; runGuards: NonNullable<ActionOptions["runGuards"]>; askGuards: NonNullable<ActionOptions["runGuards"]>; leftLets: (req: Request, route: Route, onSetCookie: (cookies: string[]) => void) => Promise<boolean> } {
  const { apiUrl, serverError, apiFor, sessionFor, localsFor, languageFor, translatorFor, countryFor, themeFor, siteFor, sharedRender } = wiring;
  const warn = wiring.warn ?? ((line: string) => console.error(line));
  // said once per page: a shared copy is rendered for nobody, so the country
  // it reads is "" for every visitor it is served to
  const warnedShared = new Set<string>();
  // (2.0) a slot's loader is one of the route's, as a layout's is
  const framed = (route: Route) =>
    route.layouts.some((layout) => layout.loader) || (route.slots ?? []).some((slots) => Object.values(slots).some((slot) => slot.loader));
  const guarded = (route: Route) => routeGuards(route).length > 0;
  const context = (
    req: Request,
    asked: Request,
    route: Route,
    params: RouteParamValues,
    onSetCookie?: (cookies: string[]) => void,
  ): LoaderContext<RouteParamValues> => {
    if (asked !== req) wiring.partOf?.(asked, req);
    const lang = languageFor?.(req, route);
    const country = countryFor?.(req) ?? "";
    const theme = themeFor?.(req);
    const site = siteFor?.(req) ?? null;
    const shared = sharedRender?.(req) ?? false;
    const ctx: LoaderContext<RouteParamValues> = {
      request: asked === req ? (wiring.told?.(req) ?? req) : asked,
      params,
      api: apiFor(asked, onSetCookie),
      apiUrl,
      session: sessionFor(req),
      locals: localsFor(req),
      // filled by the route's guards before a loader reads it (loadRoute, guardRoute)
      guarded: {} as GuardData,
      once: onceFor(),
      ...(lang ? { lang } : {}),
      t: lang && translatorFor ? translatorFor(lang) : createTranslator(lang ?? "en", {}),
      country,
      ...(theme ? { theme } : {}),
      ...placeFact(site),
      ...(wiring.permissionsFor ?? nobodysPermissions)(req),
    };
    if (!shared) return plainContext(ctx);
    const read = wiring.sharedRead?.(req);
    const noted = (name: "session" | "locals", told: () => void) => {
      const value = ctx[name];
      toldWhenRead(ctx, name, () => (told(), value));
    };
    noted("session", () => (read?.("the session"), wiring.sharedSession?.(req)));
    if (read) {
      noted("locals", () => read("the locals of api/middleware.go"));
      ctx.request = nobodysRequest(ctx.request, read);
    }
    return toldWhenRead(ctx, "country", () => {
      read?.("the visitor's country");
      if (!warnedShared.has(route.file)) {
        warnedShared.add(route.file);
        warn(
          `pages/${route.file} read the visitor's country while rendering the copy the cache shares with every visitor: it is "" there. Decide by country in middleware.ts or api/middleware.go, or leave revalidate off this page`,
        );
      }
      return country;
    });
  };
  // the route without its guards: they are asked before the copy is sent (askGuards), and what
  // they hand down is one visitor's
  const unguarded = (req: Request, route: Route): Route => {
    const read = wiring.sharedRead?.(req);
    const loads = <T extends { loader?: unknown }>(one: T): T => {
      const loader = one.loader as ((ctx: object) => unknown) | undefined;
      if (typeof loader !== "function") return one;
      const get = () => (read?.("what the guard handed down"), {});
      return { ...one, loader: (ctx: object) => loader(toldWhenRead(Object.defineProperties({}, Object.getOwnPropertyDescriptors(ctx)), "guarded", get)) };
    };
    return {
      ...route,
      module: { ...loads(route.module), guard: undefined },
      layouts: route.layouts.map((layout) => ({ ...loads(layout), guard: undefined })),
      ...(route.slots ? { slots: route.slots.map((slots) => Object.fromEntries(Object.entries(slots).map(([name, slot]) => [name, loads(slot)]))) } : {}),
    } as Route;
  };
  return {
    // the guards alone, as they run in front of the loaders: for a page that is kept, whose parts are asked for
    askGuards: (req, route, params, onSetCookie) => (guarded(route) ? guardRoute({ ...route, layouts: route.layouts.map((layout) => ({ ...layout, loader: undefined })) }, context(req, req, route, params, onSetCookie)) : Promise.resolve(null)),
    // whether the page being left lets this visitor in, and `route`, an interceptor's, may be shown over it. Asked by a
    // request for it: the browser says the path it leaves and no more, so that has this one's headers, no query and no
    // body. However it refuses, the page asked for is opened as any other, by its own rules; nobody asked for this one,
    // so it answers nobody, and its failure is a line in the log
    leftLets: async (req, route, onSetCookie) => {
      const { left } = route;
      if (!left) return true;
      const at = new URL(req.url);
      at.pathname = left.at;
      at.search = "";
      const asked = new Request(at, { headers: (wiring.told?.(req) ?? req).headers, signal: req.signal });
      try {
        return await passLeft(left, context(req, asked, left.route, left.params, onSetCookie));
      } catch (error) {
        // (a question nobody answered is in the log already, with its reason)
        if (!isHangUp(req, error) && !isUndecided(error)) warn(`pages/${route.file} is not shown over pages/${left.route.file}, which failed to load: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    },
    runLoader: (req, route, params, onSetCookie) =>
      route.module.loader || framed(route) || guarded(route)
        ? // _500 is rendered without its layouts when one of them is what failed
          // the copy for whoever the guards let in: they are asked before it is sent (askGuards)
          loadRoute(wiring.verdictFirst?.(req, route) ? unguarded(req, route) : route, context(req, req, route, params, onSetCookie), {
            bare: route === serverError,
            // a slot that failed to load is shown as failed, and said here: nothing else would
            onSlotError: (error, slot) => {
              if (isHangUp(req, error)) return;
              noteSlotFailure(req, slot);
              warn(`the slot ${slot} of pages/${route.file} failed to load: ${error instanceof Error ? error.message : String(error)}`);
              reportServerError(error, { request: req });
            },
          })
        : Promise.resolve({}),
    // a layout's loader is heard before a form action runs, on a request of
    // its own: the action's body is the action's to read
    // (2.0) and so are the route's guards, the page's own included; what they
    // hand down is kept for the action
    runGuards: (req, route, params, onSetCookie) =>
      framed(route) || guarded(route)
        ? guardRoute(route, context(req, new Request(req.url, { headers: req.headers }), route, params, onSetCookie), (handed) => rememberGuarded(req, handed))
        : Promise.resolve(null),
  };
}

export type RenderPageFn = (
  req: Request,
  route: Route,
  params: RouteParamValues,
  status: number,
  extraProps?: Record<string, unknown>,
  extraCookies?: string[],
) => Promise<Response>;

// dev answers with Response.json, production with the compressing jsonResponse
export type SendJsonFn = (req: Request, value: unknown, init?: ResponseInit) => Response;

export type ActionOptions = {
  dev: boolean;
  // the build the answer's props were made by, as in PropsOptions
  build?: string;
  // in an app with tenants: the build and the tenant the answer is of
  buildFor?: (req: Request) => string;
  // raw base url handed to the action, for anything the typed client misses
  apiUrl: string;
  // the _500 page, rendered when an enhanced action throws in production
  serverError: Route | null;
  // serve() has already resolved the enforced flag from the environment
  csrfRejects: (req: Request) => Promise<boolean>;
  // bytes, 0 for no limit. not optional: a limit absent by default fails open
  maxBody: number;
  // the api client bound to this request's cookies, collecting set-cookie
  apiFor: (req: Request, onSetCookie?: (cookies: string[]) => void) => ActionContext["api"];
  // the verified session for this request (sessionFrom). Optional because
  // absent reads as "nobody", which is the safe default
  sessionFor?: (req: Request) => ActionContext["session"];
  // what the go middleware forwarded (localsFrom); absent is nothing forwarded
  localsFor?: (req: Request) => ActionContext["locals"];
  // the language of the page, in an app with i18n.ts, and its messages
  languageFor?: (req: Request, route: Route) => string;
  translatorFor?: (lang: string) => Translate;
  // the visitor's country (countryFrom); "" when absent
  countryFor?: (req: Request) => string;
  // the site of sites.ts the request is for; absent without one
  siteFor?: (req: Request) => Site | null;
  permissionsFor?: (req: Request) => GivenPermissions;
  // a request made here in the place of another (routeLoaders)
  partOf?: (own: Request, req: Request) => void;
  runLoader: RunLoaderFn;
  // the layouts' loaders alone, before an action: a Response refuses it
  runGuards?: (
    req: Request,
    route: Route,
    params: RouteParamValues,
    onSetCookie?: (cookies: string[]) => void,
  ) => Promise<Response | null>;
  renderPage: RenderPageFn;
  sendJson: SendJsonFn;
  // overlayHtml in dev; never called in production
  // `request`: what was asked for, which the overlay names as the route
  renderOverlay: (error: unknown, request?: Request) => string;
  // injectable for tests
  onError?: (value: unknown) => void;
  // the answer is the app's own Response, whose body may still be running
  onAppResponse?: () => void;
};

// what bun's request.formData() throws for a body it cannot read as a form:
// a json post, a multipart one without its boundary
function unreadableForm(error: unknown): boolean {
  return error instanceof TypeError && (error as { code?: unknown }).code === "ERR_FORMDATA_PARSE_ERROR";
}

// a POST on the page routes; null for "not mine" (the caller answers 405).
// X-Borgo-Action: 1 gets json (props + actionData, or a redirect), a no-js
// post gets the document. X-Borgo marks every enhanced answer (action = json
// envelope, raw = a document to swap in); unmarked means the runtime reloads
export async function runAction(
  original: Request,
  target: RouteMatch | null,
  options: ActionOptions,
): Promise<Response | null> {
  const {
    dev,
    apiUrl,
    serverError,
    csrfRejects: rejectsCsrf,
    maxBody,
    apiFor,
    sessionFor = () => null,
    localsFor = () => ({}),
    countryFor = () => "",
    runLoader,
    runGuards,
    renderPage,
    sendJson,
    renderOverlay,
    onError = console.error,
  } = options;

  const wantsJson = original.headers.get("x-borgo-action") === "1";
  // the action the address names: "?/delete" runs actions.delete, an address
  // without a name runs action (or actions.default, the same thing)
  const pageModule = target?.route.module;
  const named = pageModule?.actions;
  if (named !== undefined && (named === null || typeof named !== "object" || Array.isArray(named))) {
    throw new Error(`the actions export of pages/${target!.route.file} must be an object of functions: export const actions = { create, remove }`);
  }
  if (pageModule?.action && named && Object.hasOwn(named, "default")) {
    throw new Error(`pages/${target!.route.file} exports action and actions.default: a page has one default action - keep one of the two`);
  }
  const hasActions = !!pageModule && (!!pageModule.action || (!!named && Object.keys(named).length > 0));
  const actionName = actionNameOf(new URL(original.url).search);
  const action =
    !pageModule || actionName === null
      ? undefined
      : actionName === "default"
        ? (pageModule.action ?? (named && Object.hasOwn(named, "default") ? named.default : undefined))
        : named && Object.hasOwn(named, actionName)
          ? named[actionName]
          : undefined;
  if (target && hasActions && !action) {
    // a name the page has no action for: a mistake in the form, said as one.
    // The enhanced post goes native, and the document says it
    if (wantsJson) {
      const headers = new Headers({ Allow: "GET, HEAD", "X-Borgo": "action", "Cache-Control": "private, no-store" });
      return sendJson(original, { unsupported: true }, { status: 405, headers });
    }
    const said = actionName === null ? "an action name is letters, digits, '_' and '-'" : `pages/${target.route.file} has no action named "${actionName}"`;
    return new Response(`${said}\n`, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const actionJson = (value: unknown, init: ResponseInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("X-Borgo", "action");
    headers.set("Cache-Control", "private, no-store");
    return sendJson(original, value, { ...init, headers });
  };
  const rawDocument = (doc: Response) => {
    const headers = new Headers(doc.headers);
    headers.set("X-Borgo", "raw");
    return new Response(doc.body, { status: doc.status, headers });
  };

  if (target && action) {
    if (typeof action !== "function") {
      throw new Error(`the action export of pages/${target.route.file} must be a function`);
    }
    // before the csrf check, which clones and parses the whole body
    const limited = await limitRequestBody(original, maxBody);
    if (limited === null) return bodyTooLarge(maxBody);
    const req = limited;
    options.partOf?.(req, original);
    if (await rejectsCsrf(req)) {
      if (wantsJson) return actionJson({ csrf: true }, { status: 403 });
      // the first line is the whole answer in production; borgo dev, where
      // the check is first met, says which mistake it is (2.0)
      const why = dev
        ? `\n\n${original.method} ${new URL(original.url).pathname}: ${await csrfRefusalCause(req)}\n\n(this explanation is borgo dev's: in production the answer is the first line alone. docs/security.md has the check; BORGO_CSRF=0 switches it off.)\n`
        : "";
      return new Response(`invalid csrf token${why}`, { status: 403 });
    }
    const apiCookies: string[] = [];
    try {
      // a layout that answers for its pages answers for their actions: heard
      // first, so what it refuses has changed nothing
      const refused = runGuards
        ? await runGuards(req, target.route, target.params, (c) => apiCookies.push(...c))
        : null;
      if (refused) {
        const location = refused.headers.get("Location");
        if (wantsJson && location) {
          return withCookies(carryHeaders(refused, actionJson({ redirect: location })), apiCookies);
        }
        return withCookies(refused, apiCookies);
      }
      const result = await action({
        request: req,
        params: target.params,
        api: apiFor(req, (c) => apiCookies.push(...c)),
        apiUrl,
        session: sessionFor(req),
        locals: localsFor(req),
        guarded: guardedOf(req),
        ...actionLanguage(options, req, target.route),
        country: countryFor(req),
        action: actionName ?? "default",
        ...placeFact(options.siteFor?.(req)),
        ...(options.permissionsFor ?? nobodysPermissions)(req),
      });
      if (result instanceof Response) {
        options.onAppResponse?.();
        const location = result.headers.get("Location");
        if (wantsJson && location) {
          return withCookies(carryHeaders(result, actionJson({ redirect: location })), apiCookies);
        }
        // case-insensitive: the action owns this content-type
        if (wantsJson && (result.headers.get("content-type") ?? "").toLowerCase().includes("text/html")) {
          return withCookies(rawDocument(result), apiCookies);
        }
        return withCookies(result, apiCookies);
      }
      const freshReq = freshCookieRequest(req, apiCookies);
      options.partOf?.(freshReq, original);
      if (wantsJson) {
        const loaded = await runLoader(freshReq, target.route, target.params, (c) =>
          apiCookies.push(...c),
        );
        if (loaded instanceof Response) {
          const location = loaded.headers.get("Location");
          if (location) {
            return withCookies(carryHeaders(loaded, actionJson({ redirect: location })), apiCookies);
          }
          return withCookies(loaded, apiCookies);
        }
        return withCookies(actionJson({ props: propsForBrowser(target.route, loaded), actionData: result, route: target.route.file, ...buildSaid(options, req) }), apiCookies);
      }
      // awaited, not returned: the catch below must see this render fail
      return await renderPage(
        freshReq,
        target.route,
        target.params,
        200,
        { actionData: result },
        apiCookies,
      );
    } catch (error) {
      // the 500 is rendered here when cookies were collected: an action that
      // logged in through go and then threw must not drop the session cookie.
      // a client already gone is serve()'s 499, enhanced or native alike, and
      // is checked first so a cookie-less client cannot buy a _500 render
      if (req.signal.aborted) throw error;
      // a body that is not a form, read by the action as one: the client's
      // mistake, so a 400 - it was a _500 render and a stack trace in the log
      // for every json post anyone sent to a page with an action (found by
      // the 1.4 stability soak)
      if (unreadableForm(error)) {
        return withCookies(
          new Response("the request body is not a form\n", {
            status: 400,
            headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
          }),
          apiCookies,
        );
      }
      if (!wantsJson && !apiCookies.length) throw error;
      // one nobody decided is in the log already, with its reason
      if (!isUndecided(error)) onError(error);
      if (!wantsJson) {
        if (dev) {
          return withCookies(
            new Response(renderOverlay(error, req), {
              status: errorStatus(error),
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }),
            apiCookies,
          );
        }
        if (serverError) {
          try {
            return await renderPage(req, serverError, {}, errorStatus(error), undefined, apiCookies);
          } catch {}
        }
        return withCookies(new Response(errorText(error), { status: errorStatus(error) }), apiCookies);
      }
      // the enhanced flow gets the same document as the native one, with the
      // same cookies, not a silent reload
      const errorDocument = (doc: Response) => withCookies(rawDocument(doc), apiCookies);
      if (dev) {
        return errorDocument(
          new Response(renderOverlay(error, req), {
            status: errorStatus(error),
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
        );
      }
      if (serverError) {
        try {
          return errorDocument(await renderPage(req, serverError, {}, errorStatus(error)));
        } catch {}
      }
      return errorDocument(new Response(errorText(error), { status: errorStatus(error) }));
    }
  }
  if (wantsJson && target) {
    // a post to a page without an action: tell the runtime to go native
    return actionJson({ unsupported: true }, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  return null;
}

export type PropsOptions = {
  runLoader: RunLoaderFn;
  sendJson: SendJsonFn;
  // the build these props were made by: the name of its client entry,
  // which carries a hash of the client code. A tab opened on the build
  // before reads it and lets the browser load the new page whole, instead
  // of handing new data to old components
  build?: string;
  // in an app with tenants: the build and the tenant the answer is of
  buildFor?: (req: Request) => string;
  i18n?: RenderPageOptions["i18n"];
};

// What a page's loader returns goes to the browser with a page that hydrates.
// One that says hydrate = false is drawn on the server, and its document leaves
// the props out: these two doors, which answer json, leave them out as well -
// its layouts' and its slots' too, and an interceptor's of such a page, which
// no script in a browser draws (BORGO_E4006). The loaders and the guards have
// run by then: a redirect or a refusal is still the answer
const propsForBrowser = (route: Route, props: Record<string, unknown>) => (route.module.hydrate === false ? {} : props);

// ?__borgo=props: the next page's loader data alone, never cached
export async function runPropsRequest(
  req: Request,
  route: Route,
  params: RouteParamValues,
  { runLoader, sendJson, build, buildFor, i18n }: PropsOptions,
  // (2.0) an intercepted navigation: the slot of the page being left that these props are shown in
  intercept?: { layout: number; slot: string },
): Promise<Response> {
  const apiCookies: string[] = [];
  const props = await runLoader(req, route, params, (c) => apiCookies.push(...c));
  const noStore = { headers: { "Cache-Control": "private, no-store" } };
  if (props instanceof Response) {
    // surface loader redirects as data, so the client runtime can follow
    const location = props.headers.get("Location");
    if (location) {
      return withCookies(carryHeaders(props, sendJson(req, { redirect: location }, noStore)), apiCookies);
    }
    return withCookies(props, apiCookies);
  }
  // route: the page these props are for, which a rewrite makes a different
  // one from the one the address matches
  // the version of the messages this tab holds: the same version is not sent twice
  const language = i18n?.(req, route, params, new URL(req.url).searchParams.get("__borgo_i18n")) ?? null;
  const policy = routeCsp(route).key;
  return withCookies(
    // the page's additions to the policy: a document served under another
    // one cannot take this page in, and the runtime hands it to the browser
    sendJson(req, { props: propsForBrowser(route, props), route: route.file, ...buildSaid({ build, buildFor }, req), ...(language ? { i18n: language } : {}), ...(policy ? { csp: policy } : {}), ...(intercept ? { intercept } : {}) }, noStore),
    apiCookies,
  );
}

// what borgogen writes for an api with no routes, byte for byte
export const NO_API_TYPES = [
  "// generated by borgogen - do not edit",
  "",
  'declare module "borgo-framework" {',
  "  interface ApiRoutes {",
  "  }",
  "}",
  "",
  "export {};",
  "",
].join("\n");

// an app without api/: the types of no routes, and none of what borgogen
// writes from an api - the typed exports, the middleware cover and the
// routes' record - left behind by one that had it
export function clearApiTypes(root = process.cwd()): void {
  const types = join(root, ".borgo", "api-types.d.ts");
  if (!existsSync(types) || readFileSync(types, "utf8") !== NO_API_TYPES) {
    mkdirSync(join(root, ".borgo"), { recursive: true });
    writeFileSync(types, NO_API_TYPES);
  }
  for (const stale of ["go.ts", "rules.ts", "middleware.json", "api-routes.json", "ts-routes.json", "ts-routes.gen.ts"]) rmSync(join(root, ".borgo", stale), { force: true });
}

// regenerates .borgo/api-types.d.ts via go.mod's `tool` directive; build and
// export refuse on false, dev keeps serving
// Ends a build that was given up, with the processes it started: go runs the
// compiler, the linker and its tools as processes of their own, and on
// windows a kill reaches only the one it names - the rest would go on
// building for nobody
export function stopTree(proc: { pid: number; kill: () => void }): void {
  if (process.platform === "win32") {
    try {
      Bun.spawn(["taskkill", "/pid", String(proc.pid), "/T", "/F"], { windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      return;
    } catch {
      // no taskkill: the one process, then
    }
  }
  proc.kill();
}

// A signal's default action ends the process with none of its "exit" handlers
// run, which is where a build takes back what it left halfway. Until the
// returned function is called, one nobody else listens to is an exit instead
export function exitOnSignals(): () => void {
  const added = (["SIGINT", "SIGTERM", "SIGHUP"] as const)
    .filter((signal) => process.listenerCount(signal) === 0)
    .map((signal) => {
      const end = () => process.exit({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal]);
      process.on(signal, end);
      return () => void process.off(signal, end);
    });
  return () => added.forEach((remove) => remove());
}

let borgogenSaid = "";

// `signal`: borgo dev's, for a generation a newer save made pointless. Aborted,
// it stops and answers false without a word - nothing failed
export async function runBorgogen({ fresh = false, signal }: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
  // env/env.gen.go first: the go build that follows compiles it, and an
  // app with no api/ still has a go side that may read the environment
  try {
    (await import("./go-major")).refuseOtherMajor();
    await writeGoEnv(process.cwd(), { fresh });
  } catch (error) {
    console.error(`  ${c.red(g.err)} ${(error as Error).message}`);
    return false;
  }
  // no api/ is no routes: the types say so. A file kept from a template or
  // from a copied app went on declaring routes nobody serves - GET /api/hello
  // of the sample - and every api() call to them typechecked
  if (!existsSync("api")) {
    clearApiTypes();
    return true;
  }
  // the routes of api/*.ts, which borgogen mounts beside Go's
  try {
    await (await import("./ts-routes")).writeRoutes();
  } catch (error) {
    console.error(`  ${c.red(g.err)} ${(error as Error).message}`);
    return false;
  }
  if (signal?.aborted) return false;
  const proc = Bun.spawn(["go", "tool", "borgogen"], { windowsHide: true, stdout: "ignore", stderr: "pipe" });
  const stop = () => stopTree(proc);
  signal?.addEventListener("abort", stop, { once: true });
  // read as it is written: a pipe nobody empties holds the tool at its last line
  const said = new Response(proc.stderr).text();
  const code = await proc.exited;
  signal?.removeEventListener("abort", stop);
  if (signal?.aborted) return false;
  const stderr = await said;
  if (code !== 0) {
    console.error(stderr.trimEnd());
    // the go.mod hint only when the failure IS the missing tool: printed on
    // a plain syntax error it sent the reader to go.mod for a bug in their
    // own handler (observed)
    const toolMissing = /no required module provides package|unknown tool|is not a tool/i.test(stderr);
    console.error(
      `  ${c.red(g.err)} borgogen failed - api types are stale${toolMissing ? ` ${c.dim("(is `tool github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen` in go.mod?)")}` : ""}`,
    );
    return false;
  }
  // its warnings, and not again at every save of dev while they stay the same
  const warnings = stderr.split("\n").filter((line) => line.startsWith("borgogen: ")).join("\n");
  if (warnings && warnings !== borgogenSaid) console.error(warnings);
  borgogenSaid = warnings;
  return true;
}
