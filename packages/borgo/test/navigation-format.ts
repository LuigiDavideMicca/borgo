// The reference of docs/design/navigation-format.md: an encoder and a decoder of the answers a navigation by data
// reads, as short as the text is, for the tests alone. No page is drawn with it and nothing of borgo imports it:
// what is shipped is written from the document and held to the same file of cases (fixtures/navigation-format.json),
// which internal/navigation/format_test.go reads too. Section numbers below are the document's.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Tab = { build: string; csp?: string; file: string; templates: Record<string, Json> };
// what is drawn: a text, or [name, attributes, ...children], or ["#c", reference, key, props, slots] of a component
export type Drawn = { dom: Json[]; ids: string[]; head: Json; route: string };

export class Refusal extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const refuse = (code: string): never => {
  throw new Refusal(code);
};

// (section 4)
export const LIMITS = { line: 16 * 1024 * 1024, depth: 500, nodes: 200_000, waits: 1000, clients: 100, props: 128 };

const NAME = /^[a-zA-Z][\w.-]*$/;
const ATTRIBUTE = /^[:A-Z_a-z\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD][:A-Z_a-z\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\-.0-9\u00B7]*$/;
const FILE = /^[\w-][\w.-]*$/;
const TOKEN = /^[0-9a-z]{8}$/;
const SCRIPT_URL = /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;
const BLOCKED = "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')";
const NEVER = new Set(["script", "style", "link", "meta", "base", "html", "head", "body", "frameset", "noscript", "template"]);
const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "source", "track", "wbr"]);
const TEXT_ONLY = new Set(["textarea", "option", "title"]);
const CSRF = "__borgo_csrf";

const isObject = (v: unknown): v is Record<string, Json> => v !== null && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown, from = 0): v is number => Number.isSafeInteger(v) && (v as number) >= from;
// a text value: a string, or a whole number written as its digits (section 3)
const text = (v: Json): string => (typeof v === "string" ? v : Number.isSafeInteger(v) ? String((v as number) + 0) : refuse("value"));
const urlAttribute = (tag: string, name: string) =>
  name === "href" || name === "src" || name === "xlink:href" || (name === "action" && tag === "form") || (name === "formaction" && (tag === "input" || tag === "button")) || (name === "data" && tag === "object");

// ---------------------------------------------------------------- the reader

export function decode(bytes: Uint8Array, tab: Tab): Drawn | { load: string } | { go: string } {
  let source = "";
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    refuse("utf8");
  }
  const lines = source.split("\n");
  // what follows the last line end is a line that was cut
  const cut = lines.pop() !== "";
  let templates: Record<string, Json> = Object.assign(Object.create(null), tab.templates);
  type Place = { at: string; space: string; clients: number; fallback?: boolean; list: Json[]; late: string[] };
  const waiting = new Map<number, Place>();
  const seenWaits = new Set<number>();
  const slotsSeen = new Set<number>();
  const code = new Set<number>();
  const ids: string[] = [];
  let nodes = 0;
  let token = "";
  let route = "";
  let head: Json = {};
  let tree: Json[] | null = null;
  let ended = false;
  let named = false;

  const attributes = (tag: string, given: Json, holes?: (n: number) => Json): Record<string, Json> => {
    if (!isObject(given)) return refuse("attribute");
    const out: Record<string, Json> = Object.create(null);
    for (const [name, raw] of Object.entries(given)) {
      if (!ATTRIBUTE.test(name) || /^on/i.test(name) || name.toLowerCase() === "nonce" || name === "__proto__") refuse("attribute");
      let value: string | null;
      if (holes && typeof raw === "number") value = holes(raw) === null ? null : text(holes(raw));
      else if (holes && Array.isArray(raw)) value = raw.map((part) => (typeof part === "number" ? text(holes(part)) : text(part))).join("");
      else value = holes || raw !== null ? text(raw) : null;
      if (value === null) continue;
      if (urlAttribute(tag, name.toLowerCase()) && SCRIPT_URL.test(value) && value !== BLOCKED) refuse("url");
      out[name] = value;
    }
    if (tag === "input" && out.name === CSRF && "value" in out) refuse("csrf");
    return out;
  };
  // the namespace an element is made in is its place's, never the answer's word
  const element = (name: Json, space: string): { full: string; tag: string; inner: string } => {
    if (typeof name !== "string" || !NAME.test(name)) return refuse("name");
    const tag = name;
    const own = tag === "svg" ? "svg:" : tag === "math" ? "math:" : space;
    if (NEVER.has(tag.toLowerCase()) || (tag.toLowerCase() === "title" && own !== "svg:")) refuse("name");
    return { full: own + tag, tag, inner: own === "svg:" && tag === "foreignObject" ? "" : own };
  };
  const put = (list: Json[], one: Json) => {
    const last = list.length - 1;
    if (typeof one === "string" && typeof list[last] === "string") list[last] = (list[last] as string) + one;
    else list.push(one);
  };
  type At = { at: string; space: string; clients: number; fallback?: boolean };
  const id = (at: string, what: string) => ids.push(`${at} ${what}`);

  // a node, into the list it is drawn in (section 2)
  const node = (n: Json, list: Json[], c: At): void => {
    if (++nodes > LIMITS.nodes) refuse("limit");
    if (n === null || n === "") return;
    if (typeof n === "string" || typeof n === "number") return put(list, text(n));
    if (!Array.isArray(n)) return refuse("node");
    const step = (name: string | number, more: Partial<At> = {}): At => ({ ...c, at: `${c.at}/${name}`, ...more });
    switch (n[0]) {
      case "t": {
        const [, name, ...values] = n;
        if (typeof name !== "string") return refuse("node");
        id(c.at, `t:${name}`);
        return instance(name, values, list, c);
      }
      case "h": {
        if (n.length < 3) refuse("node");
        const { full, tag, inner } = element(n[1]!, c.space);
        id(c.at, `h:${full}`);
        const kids: Json[] = [];
        if (n.length > 3 && VOID.has(tag)) refuse("name");
        const made = [full, attributes(tag, n[2]!), kids];
        n.slice(3).forEach((kid, i) => {
          if (TEXT_ONLY.has(tag) && kid !== null && typeof kid === "object") refuse("node");
          node(kid, kids, step(i, { space: inner }));
        });
        return put(list, [made[0]!, made[1]!, ...kids]);
      }
      case "r": {
        if (n.length !== 4 || typeof n[3] !== "string") refuse("node");
        const { full, tag } = element(n[1]!, c.space);
        if (VOID.has(tag) || TEXT_ONLY.has(tag)) refuse("name");
        if (/<\/?script/i.test(n[3] as string)) refuse("html");
        id(c.at, `r:${full}`);
        return put(list, [full, attributes(tag, n[2]!), { html: n[3]! }]);
      }
      case "f":
        return n.slice(1).forEach((kid, i) => node(kid, list, step(i)));
      case "l": {
        const [, name, ...rows] = n;
        if (typeof name !== "string") return refuse("node");
        return keyed(rows, (row, at) => {
          id(at, `t:${name}`);
          instance(name, row, list, { ...c, at });
        }, c);
      }
      case "k":
        return keyed(n.slice(1), (row, at) => {
          if (row.length !== 1) refuse("node");
          node(row[0]!, list, { ...c, at });
        }, c);
      case "g": {
        const [, name, address, kid, fallback] = n;
        if (n.length < 4 || n.length > 5 || typeof name !== "string" || typeof address !== "string") return refuse("node");
        // (the page says so: what stands in for it if a client component of its fails, or null - the plain notice)
        if (n.length === 5 && fallback !== null && !code.has(fallback as number)) refuse("component");
        return node(kid!, list, step(`g${JSON.stringify(name + "|" + address)}`));
      }
      case "w": {
        if (n.length !== 3 || !count(n[1])) return refuse("node");
        // 0: a Suspense whose content was there in time
        if (n[1] === 0) return node(n[2]!, list, step("w"));
        // (what stands in while one thing is waited for does not wait itself)
        if (seenWaits.has(n[1]) || c.fallback) refuse("number");
        if (seenWaits.add(n[1]).size > LIMITS.waits) refuse("limit");
        const place: Json[] = [];
        const from = ids.length;
        node(n[2]!, place, step("w~", { fallback: true }));
        const holder = { wait: place } as unknown as Json;
        list.push(holder);
        waiting.set(n[1], { ...c, at: `${c.at}/w`, list: place, late: ids.slice(from) });
        return;
      }
      case "c": {
        const [, ref, key, props, slots] = n;
        if (n.length !== 5 || !count(ref) || !Array.isArray(slots)) return refuse("node");
        if (!code.has(ref)) refuse("component");
        if (c.clients >= LIMITS.clients) refuse("limit");
        const kept = key === null ? null : text(key!);
        id(c.at, `c:${ref}:${JSON.stringify(kept)}`);
        const given = checkProps(props!);
        const drawn: Json[] = [];
        for (const slot of slots) {
          if (!Array.isArray(slot) || slot.length !== 4) return refuse("node");
          const [number, path, built, held] = slot;
          if (!count(number, 1) || slotsSeen.has(number)) return refuse("number");
          slotsSeen.add(number);
          if (!Array.isArray(path) || !path.length || !vacant(given, path)) return refuse("slot");
          if (drawn.some((d) => JSON.stringify((d as Json[])[0]) === JSON.stringify(path))) refuse("slot");
          // (which namespace is known when the component shows it: "?")
          const within = { ...c, at: `${c.at}/s${JSON.stringify(path)}`, space: "?", clients: c.clients + 1 };
          const kids: Json[] = [];
          if (built === 1) asElements(held!, kids, within);
          else if (built === 0) node(held!, kids, within);
          else refuse("node");
          drawn.push([path, built!, ...kids]);
        }
        list.push(["#c", ref, kept, given, drawn]);
        return;
      }
    }
    refuse("node");
  };
  // the rows of a list: [key, ...]. A key is of one row; those without one are told apart by their order
  const keyed = (rows: Json[], draw: (row: Json[], at: string) => void, c: At) => {
    const keys = new Set<string>();
    let unnamed = 0;
    for (const row of rows) {
      if (!Array.isArray(row) || !row.length) return refuse("node");
      const key = row[0] === null ? null : text(row[0]!);
      if (key !== null && (keys.has(key) || !keys.add(key))) refuse("key");
      draw(row.slice(1), `${c.at}/${key === null ? "#" + unnamed++ : "k" + JSON.stringify(key)}`);
    }
  };
  // a template with its values: as many as it has holes, each used where the template names its number
  const instance = (name: string, values: Json[], list: Json[], c: At): void => {
    const template = Object.hasOwn(templates, name) ? templates[name]! : refuse("template");
    if (!Array.isArray(template) || !count(template[0]) || template[0] !== values.length) return refuse("holes");
    const used = new Set<number>();
    const hole = (n: number): Json => {
      if (!count(n) || n >= values.length) refuse("holes");
      used.add(n);
      return values[n]!;
    };
    const build = (part: Json, into: Json[], at: At): void => {
      if (typeof part === "string") return put(into, part);
      if (typeof part === "number") return node(hole(part), into, { ...at, at: `${c.at}/${part}` });
      if (!Array.isArray(part)) return refuse("template");
      const { full, tag, inner } = element(part[0]!, at.space);
      const kids: Json[] = [];
      const own = attributes(tag, part[1]!, hole);
      for (const kid of part.slice(2)) {
        if (TEXT_ONLY.has(tag) && typeof kid === "number" && values[kid] !== null && typeof values[kid] === "object") refuse("node");
        build(kid, kids, { ...at, space: inner });
      }
      put(into, [full, own, ...kids]);
    };
    for (const part of template.slice(1)) build(part, list, c);
    if (used.size !== values.length) refuse("holes");
  };
  // what a component reads of its children: elements by their props (section 2, built slots)
  const asElements = (n: Json, list: Json[], c: At): void => {
    if (++nodes > LIMITS.nodes) refuse("limit");
    if (!Array.isArray(n)) {
      if (isObject(n)) refuse("node");
      if (typeof n === "number" && !Number.isFinite(n)) refuse("value");
      list.push(n);
      return;
    }
    if (n[0] === "s") {
      if (n.length < 3 || n.length > 4 || !count(n[1], 1) || slotsSeen.has(n[1])) refuse("number");
      slotsSeen.add(n[1] as number);
      const kids: Json[] = [];
      node(n[2]!, kids, { ...c, at: `${c.at}/s` });
      // (one that has a key says it: a component may read it)
      list.push(n.length === 4 ? ["#s", { key: text(n[3]!) }, ...kids] : ["#s", ...kids]);
      return;
    }
    if (n[0] === "c") return node(n, list, c);
    if (n[0] === "a") {
      const kids: Json[] = ["#a"];
      n.slice(1).forEach((kid, i) => asElements(kid, kids, { ...c, at: `${c.at}/${i}` }));
      list.push(kids);
      return;
    }
    if (n[0] !== "e" || n.length < 4) refuse("node");
    // ("": a fragment, which has a key and children and nothing else)
    const { full, tag } = n[1] === "" ? { full: "", tag: "" } : element(n[1]!, "?");
    const key = n[2] === null ? null : text(n[2]!);
    const props = checkProps(n[3]!);
    if (tag === "" && Object.keys(props).length) refuse("attribute");
    for (const [name, value] of Object.entries(props)) {
      if (/^on/i.test(name) || name === "dangerouslySetInnerHTML" || name === "ref" || name === "children" || name === "key" || name === "nonce") refuse("attribute");
      if (typeof value === "string" && urlAttribute(tag, name.toLowerCase()) && SCRIPT_URL.test(value) && value !== BLOCKED) refuse("url");
    }
    const kids: Json[] = [];
    n.slice(4).forEach((kid, i) => asElements(kid, kids, { ...c, at: `${c.at}/${i}` }));
    list.push(["#e", full, key, props, ...kids]);
  };
  const checkProps = (given: Json): Record<string, Json> => {
    if (!isObject(given)) return refuse("props");
    const walk = (v: Json, depth: number): void => {
      if (depth > LIMITS.props) refuse("limit");
      if (typeof v === "number" && !Number.isFinite(v)) refuse("value");
      if (v === null || typeof v !== "object") return;
      if (!Array.isArray(v) && Object.hasOwn(v, "__proto__")) refuse("props");
      for (const one of Object.values(v)) walk(one, depth + 1);
    };
    walk(given, 0);
    return given;
  };

  for (let i = 0; i < lines.length; i++) {
    if (ended) refuse("order");
    const frame = parseLine(lines[i]!);
    if (!Array.isArray(frame)) return refuse("frame");
    if (i === 0) {
      if (frame[0] !== "borgo") refuse("frame");
      if (frame[1] !== 1) refuse("version");
      if (frame.length !== 6 || typeof frame[2] !== "string" || !TOKEN.test(frame[2]) || typeof frame[3] !== "string" || typeof frame[4] !== "string" || !isObject(frame[5])) return refuse("frame");
      if (frame[3] !== tab.build) refuse("build");
      [, , token, , route] = frame as [string, number, string, string, string];
      head = header(frame[5], tab, code);
      named = Object.hasOwn(frame[5], "tpl");
      if (isObject(frame[5].t)) templates = Object.assign(Object.create(null), frame[5].t);
      continue;
    }
    if (typeof frame[0] !== "string") return refuse("frame");
    if (frame[1] !== token) refuse("token");
    switch (frame[0]) {
      case "load":
      case "go": {
        if (frame.length !== 3 || typeof frame[2] !== "string") return refuse("frame");
        // an answer that sends the visitor elsewhere says nothing after it
        if (i !== lines.length - 1 || cut) refuse("order");
        if (frame[0] === "load") return { load: frame[2] };
        if (!/^(?:https?:\/\/|\/(?![\/\\]))/i.test(frame[2]) || /[\u0000-\u0020\\]/.test(frame[2])) refuse("url");
        return { go: frame[2] };
      }
      case "d": {
        if (frame.length !== 4 || typeof frame[2] !== "string") return refuse("frame");
        if (Object.hasOwn(templates, frame[2])) refuse("template");
        templates[frame[2]] = frame[3]!;
        continue;
      }
      case "n": {
        if (frame.length !== 3) refuse("frame");
        // (a page names the file of its templates, whether it uses one or not)
        if (!named) refuse("template");
        if (tree) refuse("order");
        tree = [];
        node(frame[2]!, tree, { at: "", space: "", clients: 0 });
        continue;
      }
      case "w":
      case "x": {
        if (!tree) refuse("order");
        if (frame.length !== 4 || !count(frame[2], 1)) return refuse("frame");
        const place = waiting.get(frame[2]);
        if (!place) return refuse("number");
        waiting.delete(frame[2]);
        // a part that failed leaves its fallback, and says a digest and nothing else
        if (frame[0] === "x") {
          if (typeof frame[3] !== "string" || !/^[\w-]{0,64}$/.test(frame[3])) refuse("frame");
          continue;
        }
        for (const gone of place.late) ids.splice(ids.indexOf(gone), 1);
        const { list } = place;
        list.length = 0;
        node(frame[3]!, list, place);
        continue;
      }
      case "z":
        if (frame.length !== 3 || frame[2] !== i) refuse("count");
        if (!tree) refuse("order");
        if (waiting.size) refuse("truncated");
        ended = true;
        continue;
      default:
        refuse("frame");
    }
  }
  if (cut || !ended) refuse("truncated");
  return { dom: flat(tree!), ids: ids.sort(), head, route };
}

function header(given: Record<string, Json>, tab: Tab, code: Set<number>): Json {
  for (const [name, value] of Object.entries(given)) {
    switch (name) {
      case "tpl":
        if (typeof value !== "string" || !(value === tab.file || Object.hasOwn(given, "t"))) refuse("template");
        break;
      case "t":
        if (!isObject(value) || !Object.hasOwn(given, "tpl")) refuse("template");
        break;
      case "csp":
        if (typeof value !== "string") refuse("frame");
        break;
      case "code":
        if (!Array.isArray(value)) return refuse("frame");
        for (const one of value) {
          if (!Array.isArray(one) || one.length !== 3 || !count(one[0]) || code.has(one[0]) || typeof one[1] !== "string" || !FILE.test(one[1]) || !one[1].endsWith(".js") || typeof one[2] !== "string") return refuse("component");
          code.add(one[0]);
        }
        break;
      case "js":
        if (!Array.isArray(value)) return refuse("frame");
        for (const one of value) {
          if (!Array.isArray(one) || !one.length || !one.every((file, i) => typeof file === "string" && FILE.test(file) && file.endsWith(i ? ".css" : ".js"))) return refuse("component");
        }
        break;
      case "head":
        if (!isObject(value)) return refuse("frame");
        for (const list of [value.meta, value.links]) {
          for (const tag of (list as Json[]) ?? []) {
            if (!isObject(tag)) return refuse("frame");
            for (const [key, v] of Object.entries(tag)) if (!/^[a-zA-Z][\w:-]*$/.test(key) || /^on/i.test(key) || typeof v !== "string") refuse("attribute");
            if (typeof tag.href === "string" && !/^(?:https?:\/\/|\/(?![\/\\]))/i.test(tag.href)) refuse("url");
          }
        }
        break;
      case "over":
        if (!Array.isArray(value) || value.length !== 2 || value.some((v) => typeof v !== "string")) refuse("frame");
        break;
      case "vt":
      case "i18n":
        break;
      default:
        // both halves are of one build: what is not known here is a mistake, not a newer server
        refuse("frame");
    }
  }
  if ((given.csp ?? "") !== (tab.csp ?? "")) refuse("csp");
  return given.head ?? {};
}

// one line of the answer. How deep it goes is counted by a loop, before anything goes down it
function parseLine(line: string): Json {
  if (Buffer.byteLength(line) > LIMITS.line) refuse("limit");
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (quoted) {
      if (c === 92) i++;
      else if (c === 34) quoted = false;
    } else if (c === 34) quoted = true;
    else if (c === 91 || c === 123) {
      if (++depth > LIMITS.depth) refuse("limit");
    } else if (c === 93 || c === 125) depth--;
  }
  let value: Json = null;
  try {
    value = JSON.parse(line) as Json;
  } catch {
    refuse("json");
  }
  return whole(value);
}
// half a surrogate pair is U+FFFD, as in a document: bytes cannot say it
function whole(v: Json): Json {
  if (typeof v === "string") return v.toWellFormed();
  if (Array.isArray(v)) return v.map(whole);
  if (!isObject(v)) return v;
  // (without a prototype: "__proto__" of the answer is a key like another, and is seen)
  const out: Record<string, Json> = Object.create(null);
  for (const key of Object.keys(v)) out[key.toWellFormed()] = whole(v[key]!);
  return out;
}
// whether nothing stands in the props where a slot goes: under a key nothing, in a list a 0
function vacant(props: Json, path: Json[]): boolean {
  let at: Json = props;
  for (let i = 0; i < path.length; i++) {
    const key = path[i]!;
    const last = i === path.length - 1;
    if (typeof key === "string" && isObject(at) && key !== "__proto__") {
      if (last) return !Object.hasOwn(at, key);
      if (!Object.hasOwn(at, key)) return false;
      at = at[key]!;
    } else if (count(key) && Array.isArray(at) && key < at.length) {
      if (last) return at[key] === 0;
      at = at[key]!;
    } else return false;
  }
  return false;
}
// what waited is drawn where it stands, texts beside one another are one
function flat(list: Json[]): Json[] {
  const out: Json[] = [];
  for (const one of list) {
    const wait = (one as { wait?: Json[] } | null)?.wait;
    const parts = isObject(one as Json) && wait ? flat(wait) : [Array.isArray(one) ? inner(one) : one];
    for (const p of parts) {
      const last = out.length - 1;
      if (typeof p === "string" && typeof out[last] === "string") out[last] = (out[last] as string) + p;
      else out.push(p);
    }
  }
  return out;
}
const each = (one: Json): Json => (Array.isArray(one) && typeof one[0] === "string" && one[0][0] === "#" ? inner(one) : one);
function inner(el: Json[]): Json {
  if (el[0] === "#c") return ["#c", el[1]!, el[2]!, el[3]!, (el[4] as Json[][]).map((s) => [s[0]!, s[1]!, ...(s[1] === 1 ? s.slice(2).map(each) : flat(s.slice(2)))])];
  if (el[0] === "#s") return ["#s", ...flat(el.slice(1))];
  if (el[0] === "#e" || el[0] === "#a") return el.map(each);
  return [el[0]!, el[1]!, ...(isObject(el[2] ?? null) && "html" in (el[2] as object) ? el.slice(2) : flat(el.slice(2)))];
}

// What stays between two answers (section 2.3): what has the same place, kind and name in both
export function kept(before: Drawn, after: Drawn): { kept: string[]; made: string[]; gone: string[] } {
  const was = new Set(before.ids);
  const is = new Set(after.ids);
  return { kept: after.ids.filter((i) => was.has(i)), made: after.ids.filter((i) => !was.has(i)), gone: before.ids.filter((i) => !is.has(i)) };
}

// ---------------------------------------------------------------- the writer

// a page this format does not carry: the answer says so in one word, and the browser loads the document (section 4)
class Whole extends Error {}

// What the server draws, before any of it is written: the nodes of section 2 with the values as components give
// them, and one form more - {"read": [template, data, paths]} for values read off a loader's object, of which only
// what is read is written
type Page = { token: string; build: string; route: string; head?: Record<string, Json>; defs?: Record<string, Json>; tree: Json; late?: Json[] };
export function encode(page: Page, templates: Record<string, Json>): string {
  const first: Json = ["borgo", 1, page.token, page.build, page.route, page.head ?? {}];
  const known = { ...templates, ...page.defs };
  let lines: Json[] = [first];
  try {
    for (const [name, def] of Object.entries(page.defs ?? {})) lines.push(["d", page.token, name, def]);
    lines.push(["n", page.token, write(page.tree, known)]);
    for (const part of page.late ?? []) {
      const [kind, number, what] = part as [string, number, Json];
      lines.push([kind, page.token, number, kind === "x" ? what : write(what, known)]);
    }
    lines.push(["z", page.token, lines.length]);
  } catch (error) {
    if (!(error instanceof Whole)) throw error;
    // (nobody was drawn the page: the name of its file is not told, section 2.5)
    lines = [["borgo", 1, page.token, page.build, page.route, {}], ["load", page.token, error.message]];
  }
  return lines.map((line) => JSON.stringify(line) + "\n").join("");
}
// what a parser leaves of a text: one line end, no NUL (U+FFFD in an attribute), whole characters
const clean = (s: string, nul: string) => s.replace(/\r\n?/g, "\n").replaceAll("\0", nul).toWellFormed();
const said = (v: Json, nul: string): Json => (typeof v === "number" ? (Number.isSafeInteger(v) ? v + 0 : String(v)) : clean(String(v), nul));
const attribute = (tag: string, name: string, v: Json): Json => {
  if (v === null || v === false) return null;
  if (v === true) return /^(?:aria|data)-/.test(name) ? "true" : "";
  const value = said(v, "\uFFFD");
  return typeof value === "string" && urlAttribute(tag, name) && SCRIPT_URL.test(value) ? BLOCKED : value;
};
// where a template puts its value number n: the attribute it is the whole of, or null for a child or a part
function whereOf(part: Json, n: number): [string, string] | null {
  if (!Array.isArray(part)) return null;
  if (typeof part[0] !== "string") return part.slice(1).map((p) => whereOf(p, n)).find(Boolean) ?? null;
  for (const [name, v] of Object.entries(part[1] as Record<string, Json>)) if (v === n) return [part[0], name];
  return part.slice(2).map((p) => whereOf(p, n)).find(Boolean) ?? null;
}
function write(n: Json, known: Record<string, Json>): Json {
  const child = (v: Json): Json => (v !== null && typeof v === "object" ? write(v, known) : v === null || typeof v === "boolean" || v === "" ? null : said(v, "") === "" ? null : said(v, ""));
  const values = (name: string, given: Json[]) => given.map((v, i) => {
    const at = whereOf(known[name]!, i);
    return at ? attribute(at[0], at[1], v) : child(v);
  });
  if (isObject(n)) {
    if (!("read" in n)) throw new Error("an object is not something that can be drawn");
    const [name, data, paths] = n.read as [string, Json, string[]];
    return ["t", name, ...values(name, paths.map((path) => path.split(".").reduce<Json>((at, key) => (isObject(at) && Object.hasOwn(at, key) ? at[key]! : null), data)))];
  }
  if (!Array.isArray(n)) return child(n);
  if ((n[0] === "h" || n[0] === "r") && NEVER.has(String(n[1]))) throw new Whole("element");
  switch (n[0]) {
    case "t":
      return ["t", n[1]!, ...values(n[1] as string, n.slice(2))];
    case "r":
      // no code of borgo's reads HTML: the word anywhere in it is enough
      if (/<\/?script/i.test(String(n[3]))) throw new Whole("raw");
      return n;
    case "h": {
      const tag = n[1] as string;
      const given = n[2] as Record<string, Json>;
      const attrs: Record<string, Json> = {};
      for (const [name, v] of Object.entries(given)) {
        if (/^on/i.test(name) || name === "nonce" || !ATTRIBUTE.test(name)) continue;
        // the visitor's own token is in their cookie, and the browser writes it (section 5)
        if (tag === "input" && name === "value" && given.name === CSRF) continue;
        const value = attribute(tag, name, v);
        if (value !== null) attrs[name] = value;
      }
      return ["h", tag, attrs, ...n.slice(3).map(child)];
    }
    case "f":
      return ["f", ...n.slice(1).map(child)];
    case "l":
    case "k": {
      // a key given twice is the first's alone
      const seen = new Set<string>();
      const from = n[0] === "l" ? 2 : 1;
      return [...n.slice(0, from), ...n.slice(from).map((row) => {
        const [key, ...rest] = row as Json[];
        const own = key === null || key === undefined ? null : said(key, "");
        const twice = own !== null && (seen.has(String(own)) || !seen.add(String(own)));
        return [twice ? null : own, ...(from === 2 ? values(n[1] as string, rest) : rest.map(child))];
      })];
    }
    case "g":
      return ["g", n[1]!, n[2]!, child(n[3]!)];
    case "w":
      return ["w", n[1]!, child(n[2]!)];
    case "c":
      return ["c", n[1]!, n[2] ?? null, n[3]!, (n[4] as Json[][]).map((s) => [s[0]!, s[1]!, s[2]!, s[2] === 0 ? child(s[3]!) : s[3]!])];
    default:
      throw new Error("no such node");
  }
}
