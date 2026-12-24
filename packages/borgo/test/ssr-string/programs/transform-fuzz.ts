// Program of transform-fuzz.test.ts. Random JSX SOURCE -> (a) the plain module rendered by react-dom/server, (b) the
// transformed module rendered by the renderer, (c) the transformed module rendered by react-dom/server (the fallback
// path). All three must be equal.
import { renderToString } from "react-dom/server";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { FULL, GEN, renderToHtml, report, RUNTIME, transform } from "../engine";
const N = FULL ? 6000 : 900, PER = 150;
let seed = +(process.argv[2] ?? 12345);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const TXT = ["a", "b ", " c", "é", "&amp;", "&lt;", "&gt;", "&nbsp;", "&#65;", "&#x1F600;", "'", '"', "\n  ", "\n", "  ", "\t", "1", "--", "/", "=", "&copy;", "]]", "&quot;"];
const text = () => Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(TXT)).join("");
const STR = ["", "a", "a b", "x<y>&z", "it's", "é ü", "a\\nb", "javascript:alert(1)", "</script>", "\\\"q\\\"", " "];
const strLit = () => '"' + pick(STR) + '"';
const expr = () => pick([() => `v[${Math.floor(rnd() * 12)}]`, () => `v[${Math.floor(rnd() * 12)}]`, strLit, () => "" + Math.floor(rnd() * 5), () => "null", () => "undefined", () => "true", () => "false", () => "`tpl`", () => `v[${Math.floor(rnd() * 12)}] ?? "d"`])();
const attrVal = () => (rnd() < 0.45 ? '"' + pick(["a", "a b", "x<y>&z", "it's", "é", "", "a&amp;b", " lead", "/p?a=1&b=2", "#"]) + '"' : "{" + expr() + "}");
const ATTRS = ["className", "id", "title", "data-x", "aria-label", "hidden", "tabIndex", "lang", "role", "dir", "draggable", "spellCheck", "key", "style", "suppressHydrationWarning", "onClick", "ref"];
const SPECIAL: Record<string, string[]> = { a: ["href", "target", "download"], input: ["value", "defaultValue", "checked", "defaultChecked", "type", "name", "disabled", "readOnly"], textarea: ["defaultValue", "value", "rows"], select: ["defaultValue", "value", "multiple"], option: ["value", "selected"], button: ["type", "disabled", "name", "value"], form: ["action", "method"], img: ["src", "alt", "loading", "width"], label: ["htmlFor"], td: ["colSpan"], svg: ["viewBox", "strokeWidth"], path: ["d", "strokeWidth", "fillOpacity"], ol: ["start", "reversed"], time: ["dateTime"] };
function attrs(tag: string) {
  let s = "";
  const seen = new Set<string>();
  const n = Math.floor(rnd() * 4);
  for (let i = 0; i < n; i++) {
    const name = rnd() < 0.5 && SPECIAL[tag] ? pick(SPECIAL[tag]) : pick(ATTRS);
    if (seen.has(name)) continue; seen.add(name);
    if (name === "style") s += rnd() < 0.5 ? ` style={{ color: "red", marginTop: ${Math.floor(rnd() * 9)}, lineHeight: 1.5 }}` : ` style={v[12]}`;
    else if (name === "onClick") s += ` onClick={${pick(["() => {}", "noop"])}}`;
    else if (name === "ref") s += ` ref={noop}`;
    else if (name === "key") s += ` key=${rnd() < 0.5 ? '"k"' : "{v[3]}"}`;
    else if (name === "loading") s += ` loading=${pick(['"lazy"', '"eager"', "{v[1]}"])}`;
    else if (rnd() < 0.12) s += ` ${name}`;
    else s += ` ${name}=${attrVal()}`;
  }
  return s;
}
const TAGS = ["div", "span", "p", "b", "i", "a", "ul", "li", "h1", "section", "table", "tbody", "tr", "td", "select", "option", "textarea", "input", "pre", "svg", "path", "g", "button", "form", "img", "label", "br", "hr", "ol", "time", "em", "code", "listing", "math", "foreignObject", "picture", "noscript", "title", "meta", "my-element", "C", "C", "F"];
function el(depth: number): string {
  const tag = pick(TAGS);
  if (tag === "F") return "<>" + children(depth) + "</>";
  if (tag === "C") return rnd() < 0.5 ? `<C n={${expr()}} />` : `<C n={${expr()}}>${children(depth)}</C>`;
  if (["input", "img", "br", "hr", "meta", "path"].includes(tag)) return `<${tag}${attrs(tag)} />`;
  if (tag === "textarea") return `<textarea${attrs(tag)} />`;
  if (tag === "title") return `<title>${pick(["t", "a b"])}</title>`;
  return rnd() < 0.08 ? `<${tag}${attrs(tag)} />` : `<${tag}${attrs(tag)}>${children(depth)}</${tag}>`;
}
function children(depth: number): string {
  let s = "";
  const n = depth <= 0 ? Math.floor(rnd() * 2) : Math.floor(rnd() * 5);
  for (let i = 0; i < n; i++) {
    const r = rnd();
    if (r < 0.3) s += text();
    else if (r < 0.5) s += "{" + expr() + "}";
    else if (r < 0.54) s += "{/* c */}";
    else if (r < 0.58) s += `{[<i key="a">x</i>, v[${Math.floor(rnd() * 12)}], "s"]}`;
    else if (r < 0.62) s += `{v[5] ? ${depth > 0 ? el(depth - 1) : '"y"'} : null}`;
    else if (r < 0.66) s += `{v.slice(0, 3).map((x, i) => <li key={i}>{x}${text()}</li>)}`;
    else s += depth > 0 ? el(depth - 1) : text();
  }
  return s;
}
const values = () => [pick(["s", "x<y>&\"z'", "", " sp ", "é"]), Math.floor(rnd() * 100), pick([null, undefined, true, false]), "key" + Math.floor(rnd() * 3), pick(["", "t", 0]), rnd() < 0.5, pick(["a", null]), pick([3.5, "n"]), pick(["/u?a=1&b=2", "", "javascript:x"]), pick([undefined, "u"]), pick([1n as any, "big"]).toString(), pick(["lazy", "z"]), pick([{ color: "blue", width: 3 }, null, { "--v": "1", opacity: 0.5 }])];
const dir = GEN + "transform-fuzz/";
rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
const runtime = RUNTIME;
let same = 0, diff = 0, fbDiff = 0, bothThrow = 0, changedFns = 0, total = 0, parseFail = 0;
const stats = { hostElements: 0, staticElements: 0, templatedElements: 0 };
const shown: string[] = [];
const render = (f: () => string) => { try { return f(); } catch (e: any) { return "THROW:" + String(e?.message).slice(0, 80); } };
for (let m = 0; total < N; m++) {
  const fns: string[] = [];
  for (let i = 0; i < PER; i++) fns.push(el(3));
  const src = `import { useId } from "react";\nconst noop = () => {};\nfunction C({ n, children }: any) { const id = useId(); return <u id={id}>{n}{children}</u>; }\nexport const fns = [\n${fns.map((f) => `  (v: any[]) => ${f.startsWith("<") ? f : "<>" + f + "</>"},`).join("\n")}\n];\n`;
  const r = transform(src, `m${m}.tsx`, runtime);
  if (r.error) { parseFail++; if (shown.length < 3) shown.push("PARSE " + r.error); total += PER; continue; }
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] += (r.stats as any)[k];
  writeFileSync(dir + `m${m}.plain.tsx`, src); writeFileSync(dir + `m${m}.t.tsx`, r.code);
  const plain = (await import(dir + `m${m}.plain.tsx`)).fns, tr = (await import(dir + `m${m}.t.tsx`)).fns;
  for (let i = 0; i < PER; i++, total++) {
    const v = values();
    const silent = { onError() {} };
    const a = render(() => renderToString(plain[i](v)));
    const b = render(() => { const x = renderToHtml(tr[i](v), silent); if (typeof x !== "string") throw new Error("async"); return x; });
    const c = render(() => renderToString(tr[i](v)));
    if (String(tr[i]) !== String(plain[i])) changedFns++;
    const unsupported = b.startsWith("THROW:") && !a.startsWith("THROW:");
    // an Unsupported throw is the per-page fallback: then the fallback render (c) is what the visitor gets
    const got = unsupported ? c : b;
    if (a.startsWith("THROW:") && got.startsWith("THROW:")) bothThrow++;
    else if (a === got) same++;
    else { diff++; if (shown.length < 4) shown.push(`DIFF module ${m} fn ${i}\n src: ${fns[i].slice(0, 500)}\n v: ${JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? "" + x : x)).slice(0, 200)}\n fizz : ${a.slice(0, 400)}\n ours+t: ${got.slice(0, 400)}`); }
    if (c !== a && !(a.startsWith("THROW:") && c.startsWith("THROW:"))) { fbDiff++; if (shown.length < 4) shown.push(`FALLBACK-DIFF module ${m} fn ${i}\n src: ${fns[i].slice(0, 400)}\n fizz plain: ${a.slice(0, 300)}\n fizz on transformed: ${c.slice(0, 300)}`); }
  }
}
rmSync(dir, { recursive: true, force: true });
report({ total, changedFns, stats, same, bothThrow, diff, fbDiff, parseFail, shown });
