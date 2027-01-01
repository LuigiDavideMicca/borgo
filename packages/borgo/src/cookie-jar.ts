// What the browser would send once it has the Set-Cookie lines the api wrote
// during a page's request: the storage model of RFC 6265bis for this page's
// address. An api call that follows in the same request carries it, and a
// question to borgo-framework/permissions is about whoever it makes.
//
// Of a cookie the browser sent we have the name and the value, never its
// path or its domain: whether a line writes over it or beside it, only the
// browser knows. jarAfter takes it for the same cookie, which it nearly always
// is; jarsAfter gives every jar there may be, and Go asks about each.

type Held = {
  name: string;
  // as it stands in the Cookie header
  pair: string;
  // which cookie it is: known for one written during this request
  id?: string;
  // the ones a cookie of the browser's was found not to be
  not?: string[];
  // whether it goes to this page
  sent: boolean;
};

type Written = Held & {
  id: string;
  path: string;
  expired: boolean;
  // whether browsers agree to take it: over plain http, or with SameSite=None
  // alone, they do not
  unsure: boolean;
};

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** RFC 6265bis 5.1.1, which takes what Date.parse does not, and the reverse. */
export function cookieDate(text: string): number | null {
  let time: number[] | undefined;
  let day: number | undefined;
  let month: number | undefined;
  let year: number | undefined;
  for (const token of text.split(/[\t\x20-\x2f\x3b-\x40\x5b-\x60\x7b-\x7e]+/)) {
    const clock = time ? null : /^(\d{1,2}):(\d{1,2}):(\d{1,2})(?!\d)/.exec(token);
    if (clock) time = clock.slice(1).map(Number);
    else if (day === undefined && /^\d{1,2}(?!\d)/.test(token)) day = parseInt(token, 10);
    else if (month === undefined && MONTHS.includes(token.slice(0, 3).toLowerCase())) month = MONTHS.indexOf(token.slice(0, 3).toLowerCase());
    else if (year === undefined && /^\d{2,4}(?!\d)/.test(token)) year = parseInt(token, 10);
  }
  if (!time || day === undefined || month === undefined || year === undefined) return null;
  if (year >= 70 && year <= 99) year += 1900;
  else if (year <= 69) year += 2000;
  const [h, m, s] = time as [number, number, number];
  if (day < 1 || day > 31 || year < 1601 || h > 23 || m > 59 || s > 59) return null;
  const at = new Date(Date.UTC(year, month, day, h, m, s));
  return at.getUTCDate() === day ? at.getTime() : null;
}

const LOOPBACK = /^(localhost|.*\.localhost|127(\.\d+){3}|\[::1\])$/;
const ADDRESS = /^(\d+(\.\d+){3}|\[.*\])$/;

/** One Set-Cookie line as a browser at `page` stores it; null when it does not. */
function written(line: string, page: URL): Written | null {
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(line)) return null;
  const [pair = "", ...attributes] = line.split(";");
  const eq = pair.indexOf("=");
  const name = (eq === -1 ? "" : pair.slice(0, eq)).trim();
  const value = pair.slice(eq + 1).trim();
  if ((!name && !value) || Buffer.byteLength(name + value) > 4096) return null;
  let domain = "";
  let path = "";
  let given = false;
  let secure = false;
  let everywhere = false;
  let lasts: number | null = null;
  let until: number | null = null;
  // the last one of a name counts
  for (const attribute of attributes) {
    const at = attribute.indexOf("=");
    const key = (at === -1 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
    const said = at === -1 ? "" : attribute.slice(at + 1).trim();
    if (said.length > 1024) continue;
    if (key === "secure") secure = true;
    else if (key === "domain") domain = said.replace(/^\./, "").toLowerCase();
    else if (key === "path") {
      given = said.startsWith("/");
      path = given ? said : "";
    } else if (key === "samesite") everywhere = said.toLowerCase() === "none";
    else if (key === "max-age") {
      if (/^-?\d+$/.test(said)) lasts = Number(said);
    } else if (key === "expires") until = cookieDate(said) ?? until;
  }
  const host = page.hostname;
  if (domain) {
    try {
      domain = new URL(`http://${domain}`).hostname;
    } catch {
      return null;
    }
    // a name of one label is nobody's to write for: com, not localhost. The
    // longer public suffixes, co.uk, are a list this has not
    if (domain !== host && (!host.endsWith(`.${domain}`) || ADDRESS.test(host) || !domain.includes("."))) return null;
  }
  if (!given) path = page.pathname.startsWith("/") && page.pathname.lastIndexOf("/") > 0 ? page.pathname.slice(0, page.pathname.lastIndexOf("/")) : "/";
  const prefix = (name || value).toLowerCase();
  if (!name && (prefix.startsWith("__host-") || prefix.startsWith("__secure-"))) return null;
  if (prefix.startsWith("__secure-") && !secure) return null;
  if (prefix.startsWith("__host-") && (!secure || domain || !given || path !== "/")) return null;
  const at = page.pathname || "/";
  return {
    name,
    pair: name ? `${name}=${value}` : value,
    id: `${domain || host} ${domain ? "and below" : "alone"} ${path}`,
    path,
    sent: at === path || (at.startsWith(path) && (path.endsWith("/") || at[path.length] === "/")),
    expired: lasts !== null ? lasts <= 0 : until !== null && until <= Date.now(),
    unsure: (secure && page.protocol !== "https:" && !LOOPBACK.test(host)) || (everywhere && !secure),
  };
}

const held = (header: string | null): Held[] =>
  (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => ({ name: pair.includes("=") ? pair.slice(0, pair.indexOf("=")).trim() : "", pair, sent: true }));

// the ones borgo writes are written one way, at / and for the host alone, and
// a browser holds a __Host- cookie in no other
const oneOfAKind = (name: string) => name === "borgo_session" || name === "borgo_csrf" || name.toLowerCase().startsWith("__host-");

const without = (jar: Held[], gone: Held) => jar.filter((one) => one !== gone);
const over = (jar: Held[], old: Held, c: Written) => (c.expired ? without(jar, old) : jar.map((one) => (one === old ? c : one)));

/** The jars there may be once `c` is stored in one of them. */
function store(jar: Held[], c: Written): Held[][] {
  const same = jar.find((one) => one.name === c.name && one.id === c.id);
  if (same) return [over(jar, same, c)];
  // it could be one the browser sent: that one came here, so c has to as well
  const maybe = c.sent ? jar.filter((one) => one.name === c.name && one.id === undefined && !one.not?.includes(c.id)) : [];
  const jars = maybe.map((old) => over(jar, old, c));
  if (maybe.length && oneOfAKind(c.name)) return jars;
  const beside = jar.map((one) => (maybe.includes(one) ? { ...one, not: [...(one.not ?? []), c.id] } : one));
  if (c.expired) return [...jars, beside];
  jars.push([...beside, c]);
  // the longer path goes first, and theirs is unknown
  const first = beside.findIndex((one) => one.name === c.name && one.sent);
  if (first !== -1 && c.path !== "/" && c.sent) jars.push([...beside.slice(0, first), c, ...beside.slice(first)]);
  return jars;
}

const header = (jar: Held[]) => jar.filter((one) => one.sent).map((one) => one.pair).join("; ");

/**
 * Every Cookie header the browser may send to `page` next: one, unless a line
 * was written under the name of a cookie it had sent. None at all when there
 * are more than `most` - too many to ask about.
 */
export function jarsAfter(sent: string | null, lines: string[], page: URL, most = 8): string[] {
  const came = held(sent);
  let jars = [came];
  for (const line of lines) {
    const c = written(line, page);
    if (!c) continue;
    // a client may send the name as often as its headers hold it, and each is
    // a jar of its own: counted before any is made
    if (c.sent && came.filter((one) => one.name === c.name).length > most) return [];
    const next: Held[][] = [];
    for (const jar of jars) {
      next.push(...store(jar, c));
      if (c.unsure) next.push(jar);
      if (next.length > 256) return [];
    }
    jars = next;
  }
  const all = [...new Set(jars.map(header))];
  return all.length > most ? [] : all;
}

/** The one an api call carries: a line of a name takes the place of what had it. */
export function jarAfter(sent: string | null, lines: string[], page: URL): string {
  let jar = held(sent);
  for (const line of lines) {
    const c = written(line, page);
    if (!c) continue;
    const old = new Set(jar.filter((one) => one.name === c.name && (one.id === c.id || (one.id === undefined && c.sent))));
    const [first] = old;
    if (first) jar = over(jar.filter((one) => one === first || !old.has(one)), first, c);
    else if (!c.expired) jar = [...jar, c];
  }
  return header(jar);
}
