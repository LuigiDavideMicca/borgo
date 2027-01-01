// Program of transform-fuzz.test.ts. Random JSX SOURCE -> (a) the plain module rendered by react-dom/server, (b) the
// transformed module rendered by the renderer, (c) the transformed module rendered by react-dom/server (the fallback
// path). All three must be equal.
// The modules are written the way an app is: components (capitalised, rendered as tags) that return the JSX, and
// around it everything that can READ an element instead of rendering it - components that clone, filter, count, map
// and name the type of their children and props (cloneElement, Children.*, isValidElement, a render prop, a Slot
// that merges props), helpers that return elements, capitalised functions that are called or passed instead of
// rendered, elements held in variables, arrays, objects, ternaries and closures, contexts in between. A reader that
// meets a compiled segment where the page wrote an element writes other bytes: `Types` prints the type of each child.
import { renderToString } from "react-dom/server";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FULL, GEN, renderToHtml, report, RUNTIME, transform } from "../engine";
import { register } from "../navigation-runtime";
// "navigation" as the second argument: what the transform compiled is drawn from its other output, the templates of
// a navigation by data and the values of their holes, and must be the same three times over
const NAV = process.argv[3] === "navigation";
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
    // now and then a name twice (TypeScript refuses it, Bun does not): JSX keeps the last, a browser the first of
    // two attributes, so such an element must stay JSX
    if (seen.has(name) && rnd() >= 0.1) continue;
    seen.add(name);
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
let scope: string[] = []; // the bindings of the component being written: `held0`, `arr1`, `obj2.a`, `cl3()`, `tern4`
let readers = 0;
const one = (depth: number) => { let e = el(depth); while (!e.startsWith("<") || e.startsWith("<>")) e = el(depth); return e; };
const given = (depth: number) => pick([() => one(depth), () => one(depth), () => `{help${Math.floor(rnd() * 4)}()}`, () => `{Hc${Math.floor(rnd() * 2)}()}`, () => (scope.length ? `{${pick(scope)}}` : one(depth)), () => `{v[5] ? ${one(depth)} : ${one(depth)}}`, () => `{v[6] && ${one(depth)}}`])();
function reader(depth: number): string {
  readers++;
  const d = Math.max(0, depth - 1);
  return pick([
    () => `<Slot className="s" data-k={${expr()}}>${given(d)}</Slot>`,
    () => `<Only tag="${pick(["li", "p", "div", "span"])}">${given(d)}${children(d)}${given(d)}</Only>`,
    () => `<Count>${children(d)}${given(d)}</Count>`,
    () => `<Types>${given(d)}${children(d)}${given(d)}</Types>`,
    () => `<Each of={[1, 2]} render={${pick([`(n: number) => ${one(d)}`, `(n: number) => <li>{n}${text()}<b>s</b></li>`, `Rp${Math.floor(rnd() * 2)}`, `help${Math.floor(rnd() * 4)}`])}} />`,
    () => `<PropEl icon={${pick([() => one(d), () => `help${Math.floor(rnd() * 4)}()`, () => (scope.length ? pick(scope) : one(d))])()}}>${children(d)}</PropEl>`,
    () => `<Ctx value={${expr()}}>${children(d)}<Use />${one(d)}</Ctx>`,
    () => `<Between>${given(d)}${children(d)}</Between>`,
    () => `<Suspense fallback={${one(0)}}>${children(d)}${one(d)}</Suspense>`,
    () => `<Types>{[${one(d)}, ${one(d)}]}{{ a: ${one(d)} }.a}{(() => ${one(d)})()}</Types>`,
  ])();
}
function el(depth: number): string {
  if (depth > 0 && rnd() < 0.16) return reader(depth);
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
    else if (r < 0.70) s += `{v.slice(0, 3).map((x: any, i: number) => (i ? ${depth > 0 ? one(depth - 1) : "<b>m</b>"} : <i key="z">first {x}</i>))}`;
    else if (r < 0.73) s += `{notArray.map((x: any) => <li>mapped {x}</li>)}`;
    else if (r < 0.77 && scope.length) s += `{${pick(scope)}}`;
    else if (r < 0.80) s += `{${pick(["help", "help", "Hc"])}${Math.floor(rnd() * 2)}()}`;
    else s += depth > 0 ? el(depth - 1) : text();
  }
  return s;
}
const values = () => [pick(["s", "x<y>&\"z'", "", " sp ", "é"]), Math.floor(rnd() * 100), pick([null, undefined, true, false]), "key" + Math.floor(rnd() * 3), pick(["", "t", 0]), rnd() < 0.5, pick(["a", null]), pick([3.5, "n"]), pick(["/u?a=1&b=2", "", "javascript:x"]), pick([undefined, "u"]), pick([1n as any, "big"]).toString(), pick(["lazy", "z"]), pick([{ color: "blue", width: 3 }, null, { "--v": "1", opacity: 0.5 }])];
const dir = GEN + "transform-fuzz/";
rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
const runtime = NAV ? fileURLToPath(new URL("../navigation-runtime.ts", import.meta.url)).replace(/\\/g, "/") : RUNTIME;
let same = 0, diff = 0, fbDiff = 0, bothThrow = 0, changedFns = 0, total = 0, parseFail = 0;
const stats = { hostElements: 0, staticElements: 0, templatedElements: 0 };
const shown: string[] = [];
const render = (f: () => string) => { try { return f(); } catch (e: any) { return "THROW:" + String(e?.message).slice(0, 80); } };
for (let m = 0; total < N; m++) {
  const fns: string[] = [];
  const comps: string[] = [];
  for (let i = 0; i < PER; i++) {
    // the bindings first, so that the JSX can name them; what they hold is written after, and names none
    const kinds = rnd() < 0.5 ? Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["held", "arr", "obj", "cl", "tern"])) : [];
    scope = kinds.map((k, n) => (k === "obj" ? `obj${n}.a` : k === "cl" ? `cl${n}()` : `${k}${n}`));
    const body = el(3);
    scope = [];
    const pre = kinds.map((k, n) => (k === "held" ? `const held${n} = ${one(1)};` : k === "arr" ? `const arr${n} = [${one(1)}, ${one(0)}];` : k === "obj" ? `const obj${n} = { a: ${one(1)} };` : k === "cl" ? `const cl${n} = () => ${one(1)};` : `const tern${n} = v[5] ? ${one(1)} : ${one(0)};`)).join(" ");
    fns.push(body);
    const jsx = body.startsWith("<") ? body : "<>" + body + "</>";
    // half of them the way a page is written, half an arrow in a const, some through memo
    comps.push(i % 3 === 0 ? `function P${i}() { ${pre} return ${jsx}; }` : i % 3 === 1 ? `const P${i} = () => { ${pre} return (${jsx}); };` : pre ? `const P${i} = memo(function () { ${pre} return ${jsx}; });` : `const P${i} = memo(() => ${jsx});`);
  }
  const helpers = [0, 1, 2, 3].map((n) => `const help${n} = (n?: number) => ${one(1)};`).concat([0, 1].map((n) => `function Hc${n}() { return ${one(1)}; }`), [0, 1].map((n) => `function Rp${n}(n: number) { return ${one(1)}; }`)).join("\n");
  const src = `import { Children, Suspense, cloneElement, createContext, isValidElement, memo, useContext, useId } from "react";
let v: any[] = [];
export const setV = (x: any[]) => { v = x; };
const noop = () => {};
const notArray = { map: (f: any) => { const e = f("q"); return isValidElement(e) ? cloneElement(e as any, { "data-mapped": typeof e.type }) : e; } };
const Ctx = createContext<any>("none");
const tname = (c: any) => (isValidElement(c) ? (typeof c.type === "string" ? c.type : typeof c.type === "symbol" ? "frag" : "fn:" + Object.keys(c.props as object).sort().join("+")) : c === null ? "null" : typeof c);
function C({ n, children }: any) { const id = useId(); return <u id={id}>{n}{children}</u>; }
function Slot({ children, ...rest }: any) { return isValidElement(children) ? cloneElement(children, rest) : <s>{children}</s>; }
function Only({ children, tag }: any) { return <ul>{Children.toArray(children).filter((c: any) => isValidElement(c) && c.type === tag).map((c: any) => cloneElement(c, { "data-seen": "y" }))}</ul>; }
function Count({ children }: any) { return <span data-n={Children.count(children)}>{Children.map(children, (c: any, i: number) => (isValidElement(c) ? cloneElement(c as any, { "data-i": i }) : c))}</span>; }
function Types({ children }: any) { return <span data-types={Children.toArray(children).map(tname).join(",")}>{children}</span>; }
function Each({ of, render }: any) { return <ol>{of.map((n: number) => { const e = render(n); return isValidElement(e) ? cloneElement(e as any, { key: n, className: "row", "data-t": tname(e) }) : e; })}</ol>; }
function PropEl({ icon, children }: any) { return <b data-icon={tname(icon)}>{isValidElement(icon) ? cloneElement(icon as any, { "aria-hidden": true }) : icon}{children}</b>; }
function Use() { const c = useContext(Ctx); const id = useId(); return <q id={id}>{String(c)}</q>; }
function Between({ children }: any) { return <Ctx value="between"><Types>{children}</Types><Use /></Ctx>; }
${helpers}
${comps.join("\n")}
export const fns = [${fns.map((_f, i) => `() => <P${i} />`).join(", ")}];
`;
  const r = transform(src, `m${m}.tsx`, runtime, null, null, (NAV ? { nav: true } : null) as never);
  if (NAV && r.nav) register(r.nav.templates);
  if (r.error) { parseFail++; if (shown.length < 3) shown.push("PARSE " + r.error); total += PER; continue; }
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] += (r.stats as any)[k];
  writeFileSync(dir + `m${m}.plain.tsx`, src); writeFileSync(dir + `m${m}.t.tsx`, r.code);
  const pm = await import(dir + `m${m}.plain.tsx`), tm = await import(dir + `m${m}.t.tsx`);
  const plain = pm.fns, tr = tm.fns;
  if (r.changed) changedFns += PER;
  for (let i = 0; i < PER; i++, total++) {
    const v = values();
    const silent = { onError() {} };
    pm.setV(v); tm.setV(v);
    const a = render(() => renderToString(plain[i]()));
    const b = render(() => { const x = renderToHtml(tr[i](), silent); if (typeof x !== "string") throw new Error("async"); return x; });
    const c = render(() => renderToString(tr[i]()));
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
report({ total, readers, changedFns, stats, same, bothThrow, diff, fbDiff, parseFail, shown });
