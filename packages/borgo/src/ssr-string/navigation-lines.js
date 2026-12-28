// What the lines of a navigation by data are written with (docs/design/navigation-format.md), beside the walk that
// writes them (engine.js, `wire`): nothing here knows of a page.
import { asParsed } from "./navigation-templates.js";

// (section 3; `line` in bytes)
export const LIMITS = { line: 16 * 1024 * 1024, depth: 500, nodes: 200_000, waits: 1000, clients: 100 };

// a text or an attribute's value, as a parser would have left it
const UNPARSED = /[\r\0\ud800-\udfff]/;
// (what JSON writes as it is, and a parser leaves so: most texts)
const NEITHER = /["\\\0-\x1f\ud800-\udfff]/;
export const textOf = (s, nul) => (s.length < 200 && !NEITHER.test(s) ? '"' + s + '"' : JSON.stringify(UNPARSED.test(s) ? asParsed(s, nul) : s));
// whether raw HTML names a script: the word after a "<" or a "</", in any case, wherever it stands
// (the word first: an article has a thousand "<", and hardly ever that)
export const namesScript = (html) => /script/i.test(html) && /<\/?script/i.test(html);

// a key: "1" and 1 are one, and the shorter is written
const DIGITS = /^(?:0|[1-9]\d{0,14})$/;
export const keyOf = (key) => {
  let s = "" + key;
  if (UNPARSED.test(s)) s = asParsed(s, "");
  return DIGITS.test(s) ? s : textOf(s, "");
};

// the five entities the renderer writes, and no other
const ENTITY = /&(?:quot|amp|#x27|lt|gt);/g;
const CHARACTER = { "&quot;": '"', "&amp;": "&", "&#x27;": "'", "&lt;": "<", "&gt;": ">" };
export const unescaped = (s) => (s.includes("&") ? s.replace(ENTITY, (e) => CHARACTER[e]) : s);

// (2.6) elements no answer has, and names the reader does not make
const NAME = /^[a-zA-Z][\w.-]*$/;
const NEVER = new Set(["script", "style", "link", "meta", "base", "html", "head", "body", "frameset", "noscript", "template"]);
export function neverInAnAnswer(name, svg) {
  const tag = name.toLowerCase();
  return !NAME.test(name) || NEVER.has(tag) || (tag === "title" && !svg);
}

// The attributes of a tag as the renderer wrote them - ` name="value"`, one after the other, every value escaped - as the
// JSON of an object. Null: one of them has no place in an answer, and the document has it
const ATTRIBUTE = /^[:A-Z_a-z\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD][:A-Z_a-z\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\-.0-9\u00B7]*$/;
export function attributesOf(tag, s, facts, sanitizeURL) {
  // (a custom element's address is written as it is given, and a reader takes no javascript: one)
  const custom = tag.includes("-");
  if (s === "") return "{}";
  let json = "", seen = null, csrf = false, value = null;
  for (let at = 0; at < s.length; ) {
    const eq = s.indexOf('="', at), end = s.indexOf('"', eq + 2);
    const name = s.slice(at + 1, eq);
    at = end + 1;
    if (name === "nonce") continue;
    if (!ATTRIBUTE.test(name) || name === "__proto__" || ((name.charCodeAt(0) | 32) === 111 && (name.charCodeAt(1) | 32) === 110)) return null;
    // (a parser keeps the first of two, whatever the case they are written in)
    const lower = name.toLowerCase();
    if (seen === null) seen = [lower];
    else if (seen.includes(lower)) continue;
    else seen.push(lower);
    const pair = (json === "" ? "" : ",") + '"' + name + '":' + textOf(unescaped(s.slice(eq + 2, end)), "\uFFFD");
    if (custom && (lower === "href" || lower === "src" || lower === "xlink:href")) {
      const url = unescaped(s.slice(eq + 2, end));
      if (sanitizeURL(url) !== url) return null;
    }
    if (tag === "input") {
      if (name === "name" && s.slice(eq + 2, end) === "__borgo_csrf") csrf = true;
      if (name === "value") value = pair;
    }
    json += pair;
  }
  if (csrf) {
    // the visitor's own token is in their cookie, and the browser writes it
    facts.csrf = true;
    if (value !== null) json = json.replace(value, () => "");
    if (json[0] === ",") json = json.slice(1);
  }
  return "{" + json + "}";
}

// how deep a piece of JSON goes, by a loop
export function bracketsIn(json) {
  let depth = 0, most = 0, quoted = false;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    if (quoted) {
      if (c === 92) i++;
      else if (c === 34) quoted = false;
    } else if (c === 34) quoted = true;
    else if (c === 91 || c === 123) { if (++depth > most) most = depth; }
    else if (c === 93 || c === 125) depth--;
  }
  return most;
}
