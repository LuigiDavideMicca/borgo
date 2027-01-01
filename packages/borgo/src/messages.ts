// The messages of a language and the t() that reads them: ICU-lite over
// next-intl-shaped JSON files, and the parity of the files across languages.
// Shared by the server and the browser; nothing here touches the disk.
import type { ReactNode } from "react";
import { fragment } from "./fragment";
export { registerFragment } from "./fragment";

// a language's file, as messages/<lang>.json holds it: namespaces of nested
// keys, strings at the leaves, arrays and objects where t.raw reads them
export type Messages = Record<string, unknown>;

// the messages a page ships to the browser: the namespaces it names in its
// `messages` export, or all of them
export function shippedMessages(all: Messages, namespaces: unknown): Messages {
  if (!Array.isArray(namespaces)) return all;
  const out: Messages = {};
  for (const ns of namespaces) if (typeof ns === "string" && Object.hasOwn(all, ns)) out[ns] = all[ns];
  return out;
}

// --- t() -------------------------------------------------------------------------

export type TranslationValues = Record<string, string | number | Date>;
export type RichValues = Record<string, string | number | Date | ((chunks: ReactNode[]) => ReactNode)>;

export type Translate = {
  (key: string, values?: TranslationValues): string;
  // the value as it is in the file: an array, an object, a string untouched
  raw(key: string): unknown;
  // <em>tags</em> in the message become what the function of their name returns
  rich(key: string, values?: RichValues): ReactNode;
  has(key: string): boolean;
};

type Node =
  | string
  | { arg: string; kind: "plain" | "number" | "date" }
  | { arg: string; kind: "plural" | "select"; options: Record<string, Node[]> }
  | { tag: string; children: Node[] }
  | { pound: true };

const parsed = new Map<string, Node[] | null>();

// ICU-lite, the part of ICU next-intl's files use: {name}, {n, number},
// {d, date}, {n, plural, =0 {...} one {# x} other {# xs}}, {g, select, a {...}
// other {...}}, <tag>...</tag>, and '' for an apostrophe, '{...}' to quote.
export function parseMessage(source: string): Node[] | null {
  if (parsed.has(source)) return parsed.get(source)!;
  let at = 0;
  const fail = () => {
    throw new Error("malformed");
  };
  const text = (inPlural: boolean, closer: string | null): Node[] => {
    const out: Node[] = [];
    let buf = "";
    const flush = () => {
      if (buf) out.push(buf);
      buf = "";
    };
    while (at < source.length) {
      if (closer && source.startsWith(closer, at)) break;
      const c = source[at]!;
      if (c === "'") {
        if (source[at + 1] === "'") {
          buf += "'";
          at += 2;
          continue;
        }
        const next = source[at + 1];
        if (next === "{" || next === "}" || next === "<" || (inPlural && next === "#")) {
          let end = source.indexOf("'", at + 1);
          // doubled, it is an apostrophe of the quoted text and not its end
          while (end >= 0 && source[end + 1] === "'") end = source.indexOf("'", end + 2);
          if (end < 0) fail();
          buf += source.slice(at + 1, end).replaceAll("''", "'");
          at = end + 1;
          continue;
        }
      } else if (c === "{") {
        flush();
        out.push(argument());
        continue;
      } else if (c === "}") {
        fail();
      } else if (c === "#" && inPlural) {
        flush();
        out.push({ pound: true });
        at++;
        continue;
      } else if (c === "<") {
        const rest = source.slice(at);
        if (/^<\//.test(rest)) fail();
        const open = /^<([A-Za-z][\w-]*)>/.exec(rest);
        if (open) {
          flush();
          at += open[0].length;
          const end = `</${open[1]}>`;
          const children = text(inPlural, end);
          if (!source.startsWith(end, at)) fail();
          at += end.length;
          out.push({ tag: open[1]!, children });
          continue;
        }
        const selfClosing = /^<([A-Za-z][\w-]*)\s*\/>/.exec(rest);
        if (selfClosing) {
          flush();
          at += selfClosing[0].length;
          out.push({ tag: selfClosing[1]!, children: [] });
          continue;
        }
      }
      buf += c;
      at++;
    }
    flush();
    return out;
  };
  const word = () => {
    const m = /^\s*([\w$-]+)\s*/.exec(source.slice(at));
    if (!m) fail();
    at += m![0].length;
    return m![1]!;
  };
  const argument = (): Node => {
    at++; // {
    const name = word();
    if (source[at] === "}") {
      at++;
      return { arg: name, kind: "plain" };
    }
    if (source[at] !== ",") fail();
    at++;
    const kind = word();
    if (kind === "number" || kind === "date") {
      if (source[at] === ",") {
        const end = source.indexOf("}", at);
        if (end < 0) fail();
        at = end;
      }
      if (source[at] !== "}") fail();
      at++;
      return { arg: name, kind };
    }
    if (kind !== "plural" && kind !== "select") fail();
    if (source[at] !== ",") fail();
    at++;
    const options: Record<string, Node[]> = {};
    for (;;) {
      while (/\s/.test(source[at] ?? "")) at++;
      if (source[at] === "}") {
        at++;
        break;
      }
      const m = /^(=\d+|[\w-]+)\s*\{/.exec(source.slice(at));
      if (!m) fail();
      at += m![0].length;
      options[m![1]!] = text(kind === "plural", "}");
      if (source[at] !== "}") fail();
      at++;
    }
    if (!options.other) fail();
    return { arg: name, kind: kind as "plural" | "select", options };
  };
  let nodes: Node[] | null;
  try {
    nodes = text(false, null);
    if (at !== source.length) fail();
  } catch {
    nodes = null;
  }
  if (parsed.size > 4096) parsed.clear();
  parsed.set(source, nodes);
  return nodes;
}

function lookup(messages: Messages, key: string): unknown {
  let value: unknown = messages;
  for (const part of key.split(".")) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

// The Intl of a language, made when a message first asks and kept: useT()
// makes a translator at every render of every component that calls it, and
// each made a PluralRules whether or not a message had a plural
type Formats = { plural?: Intl.PluralRules; number?: Intl.NumberFormat; date?: Intl.DateTimeFormat };
const formats = new Map<string, Formats>();
const formatsOf = (lang: string): Formats => {
  let kept = formats.get(lang);
  if (!kept) formats.set(lang, (kept = {}));
  return kept;
};
const pluralRules = (lang: string) => {
  try {
    return new Intl.PluralRules(lang);
  } catch {
    return new Intl.PluralRules("en");
  }
};

// (missing is for the server and for borgo dev: the browser's half of a production build tells nobody)
// t() for one language. missing is told of a key the messages do not have,
// or of one that is not a string where a string is asked for: the key itself
// is shown in its place, so a missing translation is visible, never blank.
export function createTranslator(
  lang: string,
  messages: Messages,
  { namespace, missing, createElement }: {
    namespace?: string;
    missing?: (key: string, why: string) => void;
    // for t.rich: the react the app registers, to key what a tag returns
    createElement?: (type: any, props?: any, ...children: any[]) => any;
  } = {},
): Translate {
  const full = (key: string) => (namespace ? `${namespace}.${key}` : key);
  const intl = formatsOf(lang);
  const number = (n: number) => {
    try {
      return (intl.number ??= new Intl.NumberFormat(lang)).format(n);
    } catch {
      return String(n);
    }
  };
  const render = (nodes: Node[], values: RichValues, count: number | null, rich: boolean, path: string): unknown[] => {
    const out: unknown[] = [];
    for (const node of nodes) {
      if (typeof node === "string") {
        out.push(node);
      } else if ("pound" in node) {
        out.push(count === null ? "#" : number(count));
      } else if ("tag" in node) {
        const children = render(node.children, values, count, rich, path);
        const fn = values[node.tag];
        if (rich && typeof fn === "function") {
          const made = fn(children as ReactNode[]);
          out.push(createElement && fragment() ? createElement(fragment(), { key: `${node.tag}-${out.length}` }, made) : made);
        } else {
          out.push(...children);
        }
      } else {
        const value = values[node.arg];
        if (value === undefined) {
          if (globalThis.__BORGO_BROWSER__ !== true) missing?.(path, `the value {${node.arg}} was not given`);
          out.push(`{${node.arg}}`);
          continue;
        }
        if (node.kind === "plural" || node.kind === "select") {
          const options = node.options;
          let branch: Node[] | undefined;
          let n: number | null = count;
          if (node.kind === "plural") {
            n = typeof value === "number" ? value : Number(value);
            branch = options[`=${n}`] ?? options[(intl.plural ??= pluralRules(lang)).select(n)] ?? options.other;
          } else {
            // own: "constructor" is a value somebody may have, and no branch
            const said = String(value);
            branch = Object.hasOwn(options, said) ? options[said] : options.other;
          }
          out.push(...render(branch!, values, n, rich, path));
        } else if (node.kind === "number" && typeof value === "number") {
          out.push(number(value));
        } else if (node.kind === "date" && value instanceof Date) {
          try {
            out.push((intl.date ??= new Intl.DateTimeFormat(lang)).format(value));
          } catch {
            out.push(value.toISOString());
          }
        } else if (typeof value === "function") {
          out.push(rich ? (value as () => ReactNode)() : "");
        } else {
          out.push(value instanceof Date ? value.toISOString() : String(value));
        }
      }
    }
    return out;
  };
  const format = (key: string, values: RichValues, rich: boolean): unknown[] => {
    const path = full(key);
    const raw = lookup(messages, path);
    if (typeof raw !== "string") {
      if (globalThis.__BORGO_BROWSER__ !== true) missing?.(path, raw === undefined ? "no message" : "not a string - read it with t.raw");
      return [path];
    }
    const nodes = parseMessage(raw);
    if (!nodes) {
      if (globalThis.__BORGO_BROWSER__ !== true) missing?.(path, "the message is not ICU this t() reads");
      return [raw];
    }
    return render(nodes, values, null, rich, path);
  };
  const t = ((key: string, values: TranslationValues = {}) => format(key, values, false).join("")) as Translate;
  t.raw = (key) => lookup(messages, full(key));
  t.has = (key) => typeof lookup(messages, full(key)) === "string";
  t.rich = (key, values = {}) => {
    const parts = format(key, values, true);
    return parts.length === 1 ? (parts[0] as ReactNode) : (parts as ReactNode);
  };
  return t;
}

// --- parity -----------------------------------------------------------------------

export type ParityProblem = { lang: string; key: string; problem: string };

// what one language has that another has not: every key path, array
// positions included (a list of steps that is shorter in one language is a
// missing key), and the {placeholders} of each message.
export function messageParity(files: Record<string, Messages>, reference?: string): ParityProblem[] {
  const langs = Object.keys(files);
  if (langs.length === 0) return [];
  const base = reference ?? langs[0]!;
  const flatten = (value: unknown, prefix: string, out: Map<string, unknown>) => {
    if (Array.isArray(value)) value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
    else if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
    } else out.set(prefix, value);
    return out;
  };
  const args = (text: unknown) => {
    if (typeof text !== "string") return "";
    const nodes = parseMessage(text);
    if (!nodes) return "!";
    const names = new Set<string>();
    const walk = (list: Node[]) => {
      for (const n of list) {
        if (typeof n === "string" || "pound" in n) continue;
        if ("tag" in n) {
          names.add(`<${n.tag}>`);
          walk(n.children);
        } else {
          names.add(n.arg);
          if ("options" in n) for (const branch of Object.values(n.options)) walk(branch);
        }
      }
    };
    walk(nodes);
    return [...names].sort().join(",");
  };
  const flat = Object.fromEntries(langs.map((l) => [l, flatten(files[l], "", new Map())]));
  const problems: ParityProblem[] = [];
  for (const lang of langs) {
    for (const [key, value] of flat[lang]!) {
      if (args(value) === "!") problems.push({ lang, key, problem: "is not a message t() can read" });
    }
    if (lang === base) continue;
    for (const [key, value] of flat[base]!) {
      if (!flat[lang]!.has(key)) problems.push({ lang, key, problem: `is missing (${base} has it)` });
      else if (args(value) !== args(flat[lang]!.get(key))) {
        problems.push({ lang, key, problem: `has {${args(flat[lang]!.get(key))}} where ${base} has {${args(value)}}` });
      }
    }
    for (const key of flat[lang]!.keys()) {
      if (!flat[base]!.has(key)) problems.push({ lang, key, problem: `is not in ${base}` });
    }
  }
  return problems;
}
