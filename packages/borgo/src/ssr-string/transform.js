// Static-segment transform for the SERVER build of a module (the browser build keeps ordinary JSX).
// Runs on original source, before JSX is lowered, with a real parser (oxc). Static host JSX becomes a
// pre-escaped string; partially static host JSX becomes a template: strings + attribute holes + child slots.
// Everything it cannot prove byte-identical to what the renderer would write stays untouched.
import { parseSync } from "oxc-parser";
import { drawnIn, finished, sameAsHtml } from "./navigation-templates.js";
export function createTransform(React, engine) {
const { renderToHtml, compileHelpers } = engine;

const NEVER = new Set(["title", "meta", "link", "script", "style", "html", "head", "body", "base", "noscript", "template", "slot"]);
const EVENT = /^on[A-Z]/;

function cleanText(text) {
  // the JSX whitespace rules as Bun's transpiler applies them (checked by test/ssr-string/transform-fuzz.test.ts against Bun's own output)
  const lines = text.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  for (let i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i])) lastNonEmpty = i;
  let str = "";
  for (let i = 0; i < lines.length; i++) {
    // Bun (which compiles the browser build) keeps a tab inside a line as a tab
    let line = lines[i];
    if (i !== 0) line = line.replace(/^[ \t]+/, "");
    if (i !== lines.length - 1) line = line.replace(/[ \t]+$/, "");
    if (line) {
      if (i !== lastNonEmpty) line += " ";
      str += line;
    }
  }
  return str;
}
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "\u00a9", middot: "\u00b7", mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", rarr: "\u2192", larr: "\u2190", times: "\u00d7", laquo: "\u00ab", raquo: "\u00bb", euro: "\u20ac" };
function decodeEntities(text) {
  if (!text.includes("&")) return text;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "&") { out += text[i]; continue; }
    const end = text.indexOf(";", i);
    const body = end === -1 ? "" : text.slice(i + 1, end);
    if (body[0] === "#") {
      const hex = body[1] === "x";
      const digits = body.slice(hex ? 2 : 1);
      if (!(hex ? /^[0-9a-fA-F]{1,6}$/ : /^[0-9]{1,7}$/).test(digits)) return null;
      const cp = parseInt(digits, hex ? 16 : 10);
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
      out += String.fromCodePoint(cp);
    } else if (Object.hasOwn(NAMED, body)) out += NAMED[body];
    else return null; // an entity outside the table, or a bare ampersand: not ours to guess
    i = end;
  }
  return out;
}
const BAIL = Symbol("bail");
function literal(node) {
  // a compile-time constant we can serialise, or BAIL
  if (!node) return BAIL;
  if (node.type === "Literal") {
    if (typeof node.value === "string") return typeof node.raw === "string" && /[&\n\r]/.test(node.raw) ? BAIL : node.value;
    if (typeof node.value === "number" || typeof node.value === "boolean") return node.value;
    return BAIL;
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis.length === 1) return node.quasis[0].value.cooked ?? BAIL;
  return BAIL;
}

// `lazy`: a specifier for this file's fallbacks module. When given, the Fizz fallbacks (the original host JSX) are not
// emitted in the module: they are returned as `fallbackCode` (a JSX module exporting an array of functions) and the
// module only keeps `__ssrF(() => import(lazy))`. The fallbacks close over nothing but their holes, so they can live
// anywhere; they are needed only when a page is handed back to Fizz.
// `compact` = { base, runtime }: the build keeps ONE list of fallbacks for all modules. A fallback is then a number
// (base + its index in this file), the module imports nothing but the two helpers of `compact.runtime`, and the
// fallback sources are returned as `fallbacks` for the build to put in one lazily imported module.
// `opts.nav`: the same analysis has a second output, `nav`: of each element that became a string or a template, the
// template a navigation by data sends (docs/design/navigation-format.md, 2.5), and what each component of the module
// draws whatever the data is (navigation-templates.js). What cannot be said in one stays JSX, in both outputs.
function transform(source, filename, runtimePath = "ssr-string/static-runtime", lazy = null, compact = null, opts = null) {
  const fbs = [];
  const CE = compact ? "" : "__ssrCE, ";
  const SN = compact && compact.globals ? "__bS" : "__ssrS", TN = compact && compact.globals ? "__bT" : "__ssrT";
  const fbRef = (fn) => (compact ? "" + (compact.base + fbs.push(fn) - 1) : lazy === null ? fn : `__ssrFB(${fbs.push(fn) - 1})`);
  const nav = opts && opts.nav ? { made: new Map(), code: new Map() } : null;
  const stats = { jsxElements: 0, hostElements: 0, staticElements: 0, templatedElements: 0, staticRoots: 0, templateRoots: 0, slots: 0, attrHoles: 0 };
  let ast;
  try {
    const r = parseSync(filename, source);
    if (r.errors.length) return { code: source, changed: false, stats, error: r.errors[0].message };
    ast = r.program;
  } catch (e) {
    return { code: source, changed: false, stats, error: String(e) };
  }
  const hoisted = [];
  const statics = new Map();
  let uid = 0;
  const slice = (n) => source.slice(n.start, n.end);
  const hostName = (el) => {
    const n = el.openingElement.name;
    return n.type === "JSXIdentifier" && /^[a-z]/.test(n.name) ? n.name : null;
  };
  // JSX children as the JSX transform hands them to createElement
  const kids = (el) => {
    const out = [];
    for (const c of el.children) {
      if (c.type === "JSXText") {
        // oxc hands JSX text over undecoded: decode the entities we know, leave the element alone on any other
        const t = decodeEntities(cleanText(source.slice(c.start, c.end)));
        if (t === null) return null;
        if (t) out.push({ text: t });
      } else if (c.type === "JSXExpressionContainer") {
        if (c.expression.type === "JSXEmptyExpression") continue;
        const v = literal(c.expression);
        if (typeof v === "string") out.push({ text: v });
        else if (typeof v === "number") out.push({ text: "" + v });
        else out.push({ expr: c.expression });
      } else if (c.type === "JSXElement") out.push({ el: c });
      else if (c.type === "JSXFragment") out.push({ expr: c });
      else return null;
    }
    return out;
  };
  // static attributes: [name, value] pairs, or null when the element has anything dynamic we do not take
  const attrsOf = (el) => {
    const list = [];
    const names = new Set();
    for (const a of el.openingElement.attributes) {
      if (a.type !== "JSXAttribute" || a.name.type !== "JSXIdentifier") return null;
      const name = a.name.name;
      // A name written twice (TypeScript refuses it, Bun and the parser do not). JSX keeps the last - the props
      // are an object - while a browser keeps the FIRST of two attributes in the HTML: written as the source has
      // them, <a href={u} href="/safe"> would send the visitor to u. Such an element stays JSX, key and ref too.
      if (names.has(name)) return null;
      names.add(name);
      if (name === "children" || name === "dangerouslySetInnerHTML") return null;
      if (name === "key" || name === "ref") {
        // not rendered; an expression with side effects keeps the element dynamic
        if (a.value && a.value.type === "JSXExpressionContainer" && !/^(Identifier|MemberExpression|Literal|ArrowFunctionExpression|FunctionExpression|TemplateLiteral)$/.test(a.value.expression.type)) return null;
        continue;
      }
      if (a.value === null) { list.push({ name, value: true }); continue; }
      if (a.value.type === "Literal") {
        const v = literal(a.value);
        if (v === BAIL) return null;
        list.push({ name, value: v });
        continue;
      }
      if (a.value.type !== "JSXExpressionContainer") return null;
      const ex = a.value.expression;
      if (EVENT.test(name) && /^(Identifier|MemberExpression|ArrowFunctionExpression|FunctionExpression)$/.test(ex.type)) continue; // a function: never written
      const v = literal(ex);
      if (v !== BAIL) list.push({ name, value: v });
      else if (ex.type === "Literal" && ex.value === null) continue;
      else list.push({ name, expr: ex });
    }
    return list;
  };
  // a fully static subtree as a React element (rendered by the renderer itself at build time), or null
  const staticElement = (el, inSelect) => {
    const tag = hostName(el);
    if (!tag || NEVER.has(tag)) return null;
    if ((tag === "option" || tag === "optgroup") && !inSelect) return null;
    const attrs = attrsOf(el);
    if (!attrs || attrs.some((a) => a.expr)) return null;
    const props = {};
    for (const a of attrs) props[a.name] = a.value;
    if (tag === "img" && props.loading !== "lazy") return null; // registers a preload in the request
    if (tag === "form" || tag === "input" || tag === "button") { /* string actions only: literals */ }
    const ch = kids(el);
    if (!ch) return null;
    const children = [];
    for (const c of ch) {
      if (c.text !== undefined) children.push(c.text);
      else if (c.el) {
        const e = staticElement(c.el, inSelect || tag === "select");
        if (!e) return null;
        children.push(e);
      } else return null;
    }
    return React.createElement(tag, props, ...children);
  };
  // (nav) an attribute as the template has it, [name, text]; null: not written. REFUSED: this format does not carry it
  const REFUSED = Symbol("refused");
  const written = (tag, a) => (tag === "a" && a.name === "href" && a.value === "" ? ' href=""' : compileHelpers.attr(a.name, a.value));
  const setAttr = (attrs, name, value) => {
    // two of React's names for one of HTML's (class and className): a parser keeps the first, an object the last
    if (/^(?:on|nonce$)/i.test(name) || Object.keys(attrs).some((n) => n.toLowerCase() === name.toLowerCase())) return false;
    attrs[name] = value;
    return true;
  };
  const bareAttr = (attrs, tag, a) => {
    let pair;
    try { pair = compileHelpers.bare(() => written(tag, a)); } catch { return false; }
    return pair === null || setAttr(attrs, pair[0], pair[1]);
  };
  // (nav) a static subtree as a template node, when the HTML the renderer wrote for it is that node's and nothing more:
  // what an <input>, a <select> or a <pre> has of its own shows as a difference, and the element is not taken as static
  const staticNodes = new Map();
  const staticNode = (el) => {
    const tag = hostName(el);
    const attrs = {};
    for (const a of attrsOf(el)) if (!bareAttr(attrs, tag, a)) return REFUSED;
    if (tag === "input" && attrs.name === "__borgo_csrf" && "value" in attrs) return REFUSED;
    const node = [tag, attrs];
    for (const c of kids(el)) {
      if (c.text === "") continue;
      const kid = c.text !== undefined ? c.text : staticNode(c.el);
      if (kid === REFUSED) return REFUSED;
      node.push(kid);
    }
    return node;
  };
  const inTemplate = (el, html) => {
    if (nav === null) return true;
    const node = staticNode(el);
    if (node === REFUSED || !sameAsHtml(node, html, compileHelpers)) return false;
    staticNodes.set(el, node);
    return true;
  };
  const countHost = (el) => {
    let n = 1;
    for (const c of el.children) if (c.type === "JSXElement") n += countHost(c);
    return n;
  };
  const renderStatic = (element) => {
    try {
      const html = renderToHtml(element, { onError() {} });
      return typeof html === "string" ? html : null;
    } catch {
      return null;
    }
  };
  // normalised JSX for the Fizz fallback: same children, same count
  const jsxAttr = (a, holeRef) => (a.expr ? ` ${a.name}={${holeRef}}` : a.value === true ? ` ${a.name}` : ` ${a.name}={${JSON.stringify(a.value)}}`);

  // compile a generic host element into ops; returns the fallback JSX text, or null when it cannot be taken
  function compile(el, st, ci, total) {
    const tag = hostName(el);
    if (!tag || NEVER.has(tag)) return null;
    let info;
    try { info = compileHelpers.tag(tag); } catch { return null; }
    // generic elements, plus <a>, <button> and <form> when they carry none of the attributes Fizz reorders;
    // every other special element is taken only as a fully static subtree
    const attrs = attrsOf(el);
    const ch = attrs && kids(el);
    if (!ch) return null;
    const has = (list) => attrs.some((a) => list.includes(a.name));
    if (!(info.kind === 0 || info.kind === 2 || (info.kind === 7 && !has(["name", "formAction", "formEncType", "formMethod", "formTarget"])) || (info.kind === 8 && !has(["action", "encType", "method", "target"])))) return null;
    const isStatic = (c) => { if (!c.el) return false; if (!statics.has(c.el)) { const se = staticElement(c.el, false); const html = se ? renderStatic(se) : null; statics.set(c.el, html !== null && inTemplate(c.el, html) ? html : null); } return statics.get(c.el) != null; };
    const needPush = ch.some((c) => c.expr !== undefined || (c.el && !isStatic(c)));
    const node = nav === null ? null : [tag, {}];
    let fb = "<" + tag;
    if (node !== null) {
      for (const a of attrs) {
        const name = a.expr ? compileHelpers.name(a.name) : "";
        // (a value never written, and a hole no template would name)
        if (a.expr ? name === "" || !setAttr(node[1], name, 0) : !bareAttr(node[1], tag, a)) return null;
      }
    }
    const raw = (s2) => { st.buf += s2; st.text = false; };
    raw(info.open);
    for (const a of attrs) {
      if (a.expr) {
        flush(st);
        if (node !== null) node[1][compileHelpers.name(a.name)] = st.holes.length;
        st.ops.push(tag === "a" && a.name === "href" ? 7 : 4, a.name, st.holes.length);
        fb += jsxAttr(a, `h[${st.holes.length}]`);
        st.holes.push(srcOf(a.expr));
        stats.attrHoles++;
      } else {
        raw(written(tag, a));
        st.payload++;
        fb += jsxAttr(a);
      }
    }
    raw(">");
    fb += ">";
    const n = ch.length;
    const pushed = needPush;
    if (needPush) {
      flush(st);
      st.ops.push(5, info.f, ci, total);
    }
    for (let i = 0; i < n; i++) {
      const c = ch[i];
      const idx = n > 1 ? i : -1;
      if (c.text === "") { fb += '{""}'; continue; } // a child that counts and writes nothing
      if (c.text !== undefined) {
        const e = compileHelpers.esc(c.text);
        if (st.text === null) { flush(st); st.ops.push(2, e); st.text = true; st.pendingT = true; }
        else { st.buf += st.text ? "<!-- -->" + e : e; st.text = true; }
        st.payload++;
        if (node !== null) node.push(c.text);
        fb += `{${JSON.stringify(c.text)}}`;
        continue;
      }
      if (c.el) {
        const html = isStatic(c) ? statics.get(c.el) : null;
        if (html != null) {
          st.buf += html; st.text = false;
          if (node !== null) node.push(staticNodes.get(c.el));
          st.payload++;
          stats.staticElements += countHost(c.el);
          fb += fbStatic(c.el);
          continue;
        }
        const inner = compile(c.el, st, idx, n);
        if (inner !== null) { fb += inner; if (node !== null) node.push(st.node); continue; }
        stats.jsxElements++;
        if (hostName(c.el)) stats.hostElements++;
      }
      // a dynamic child: one slot
      flush(st);
      if (node !== null) node.push(st.holes.length);
      st.ops.push(3, st.holes.length, idx, n);
      fb += `{h[${st.holes.length}]}`;
      st.holes.push(c.el ? keep(c.el) : srcOf(c.expr, true));
      st.text = null;
      stats.slots++;
    }
    if (pushed) { flush(st); st.ops.push(6); }
    st.buf += info.close;
    st.text = false;
    fb += "</" + tag + ">";
    st.node = node;
    stats.templatedElements++;
    return fb;
  }
  function flush(st) {
    if (st.buf !== "") {
      st.ops.push(st.text === true ? 1 : 0, st.buf);
      st.buf = "";
    }
  }
  function fbStatic(el) {
    const tag = hostName(el);
    const attrs = attrsOf(el);
    let s = "<" + tag;
    for (const a of attrs) s += jsxAttr(a);
    s += ">";
    for (const c of kids(el)) s += c.text !== undefined ? `{${JSON.stringify(c.text)}}` : fbStatic(c.el);
    return s + "</" + tag + ">";
  }
  const keyString = (lit) => {
    if (typeof lit.value !== "string") return undefined;
    const v = decodeEntities(lit.value); // null: an entity outside the table, and the element stays as written
    return v === null ? undefined : JSON.stringify(v);
  };
  // (nav) `as`: what the first output says of the element - its HTML, or its operations - which is what the element that
  // is drawn carries: the writer of an answer finds the template by it
  const keepTemplate = (el, holes, node, as) => {
    const template = finished([holes, node]);
    nav.made.set(el, template);
    nav.code.set(as, template);
  };
  // replacement expression for a JSX element, or null to leave it as JSX
  function tryElement(el) {
    if (!hostName(el)) return null;
    // the key stays on the element the page's own code sees
    const keyAttr = el.openingElement.attributes.find((a) => a.type === "JSXAttribute" && a.name.type === "JSXIdentifier" && a.name.name === "key");
    const keySrc = !keyAttr || !keyAttr.value ? null : keyAttr.value.type === "JSXExpressionContainer" ? srcOf(keyAttr.value.expression) : keyString(keyAttr.value);
    // (a key written as a JSX string is its VALUE, written again as a JavaScript string: the source text of a JSX
    // string is not one - no escapes, entities - and copied as it was, key="a\" ended the module's string early)
    if (keySrc === undefined) return null;
    const se = staticElement(el, false);
    if (se) {
      const html = renderStatic(se);
      if (html != null && inTemplate(el, html)) {
        if (nav !== null) keepTemplate(el, 0, staticNodes.get(el), html);
        const id = `__s${uid++}`;
        stats.staticElements += countHost(el);
        stats.staticRoots++;
        if (keySrc !== null) {
          if (compact) { hoisted.push(`const ${id}h = ${JSON.stringify(html)};`); return `${SN}(${id}h, ${fbRef(`() => ${fbStatic(el)}`)}, ${keySrc})`; }
          hoisted.push(`const ${id}h = ${JSON.stringify(html)};`, `const ${id}f = ${fbRef(`() => ${fbStatic(el)}`)};`);
          return `__ssrS(${CE}${id}h, ${id}f, ${keySrc})`;
        }
        hoisted.push(`const ${id} = ${SN}(${CE}${JSON.stringify(html)}, ${fbRef(`() => ${fbStatic(el)}`)});`);
        return id;
      }
    }
    const st = { ops: [], holes: [], buf: "", text: false, payload: 0 };
    const save = { ...stats };
    const hl = hoisted.length;
    const fb = compile(el, st, -1, 0);
    // nothing static inside (only tags around holes): the plain element is as fast or faster (measured, deep200)
    if (fb === null || st.holes.length === 0 || st.payload === 0) { Object.assign(stats, save); hoisted.length = hl; return null; }
    flush(st);
    if (nav !== null) keepTemplate(el, st.holes.length, st.node, JSON.stringify(st.ops));
    const id = uid++;
    if (compact) { hoisted.push(`const __t${id} = ${JSON.stringify(st.ops)};`); return `${TN}(__t${id}, [${st.holes.join(", ")}], ${fbRef(`(h) => ${fb}`)}${keySrc !== null ? ", " + keySrc : ""})`; }
    hoisted.push(`const __t${id} = ${JSON.stringify(st.ops)};`, `const __f${id} = ${fbRef(`(h) => ${fb}`)};`);
    stats.templateRoots++;
    return `__ssrT(${CE}__t${id}, [${st.holes.join(", ")}], __f${id}${keySrc !== null ? ", " + keySrc : ""})`;
  }
  // ---- where an element may be compiled ------------------------------------------------------------------------
  // A host element can be a string only where nothing but the renderer will ever look at it, and the transform has
  // to SEE that, in this file, or leave the JSX as written. The one place it can see it: the element is (part of)
  // what a component returns - through host elements, fragments, React's own wrappers, conditionals, `&&`/`||`/`??`,
  // arrays, and the callback of an Array.prototype.map (checked when it runs, see __ssrM). What a component returns
  // goes to the renderer and to nobody else. Everything else an element can do is a way to be read by code: be
  // returned by a function that is not known to be a component, be assigned, held in a variable, an object or a
  // closure, be passed as an argument or as a prop, be spread, or sit anywhere under a component's tag - Radix's Slot
  // (`asChild`) clones its child with more props, a list filters its children by `type`. All of those stay JSX.
  //
  // A function is a component when this file shows it: a capitalised function declaration or `const Name = ` (also
  // through memo/forwardRef), or the default export, AND its name is never used as a value here (called, passed,
  // stored): only as a JSX tag, in an export, or handed to memo/forwardRef. What the file cannot show is another
  // module calling an exported component as a plain function and reading what it returns; React's own rule that a
  // component is rendered and not called is the one assumption left.
  const isFn = (n) => n && (n.type === "ArrowFunctionExpression" || n.type === "FunctionExpression" || n.type === "FunctionDeclaration");
  const cap = (name) => typeof name === "string" && /^[A-Z]/.test(name);
  const reactNames = new Map(); // local name -> name exported by "react"
  const reactNs = new Set(); // default / namespace imports of "react"
  const valueUsed = new Set(); // identifiers used as a value somewhere in the file
  const contexts = new Set(); // const X = createContext(...)
  const components = new Set(); // function nodes
  const wrapperOf = (call) => {
    if (!call || call.type !== "CallExpression") return null;
    const c = call.callee;
    const name = c.type === "Identifier" ? reactNames.get(c.name) : c.type === "MemberExpression" && !c.computed && c.object.type === "Identifier" && reactNs.has(c.object.name) ? c.property.name : null;
    return name === "memo" || name === "forwardRef" || name === "createContext" ? name : null;
  };
  // the function a declarator or a default export names, through memo(forwardRef(...))
  const unwrapFn = (n) => {
    while (n && n.type === "CallExpression" && (wrapperOf(n) === "memo" || wrapperOf(n) === "forwardRef") && n.arguments.length >= 1) n = n.arguments[0];
    while (n && (n.type === "ParenthesizedExpression" || n.type === "TSAsExpression" || n.type === "TSSatisfiesExpression")) n = n.expression;
    return isFn(n) && !n.generator ? n : null;
  };
  for (const st of ast.body) {
    if (st.type !== "ImportDeclaration" || st.source.value !== "react") continue;
    for (const sp of st.specifiers) {
      if (sp.type === "ImportSpecifier") reactNames.set(sp.local.name, sp.imported.name ?? sp.imported.value);
      else reactNs.add(sp.local.name);
    }
  }
  // names are compared, not scopes: a name bound more than once in the file (a parameter that shadows an import,
  // two functions of one name) is trusted for nothing
  const bound = new Map();
  const bindIn = (bound, pt) => {
    if (!pt) return;
    if (pt.type === "Identifier") bound.set(pt.name, (bound.get(pt.name) ?? 0) + 1);
    else if (pt.type === "ObjectPattern") for (const pr of pt.properties) bindIn(bound, pr.type === "RestElement" ? pr.argument : pr.value);
    else if (pt.type === "ArrayPattern") for (const e of pt.elements) bindIn(bound, e);
    else if (pt.type === "AssignmentPattern") bindIn(bound, pt.left);
    else if (pt.type === "RestElement") bindIn(bound, pt.argument);
    else if (pt.type === "TSParameterProperty") bindIn(bound, pt.parameter);
  };
  const bind = (pt) => bindIn(bound, pt);
  const once = (name) => bound.get(name) === 1;
  const candidates = []; // [name | null, fn]
  (function scan(n, parent, key) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) scan(x, parent, key); return; }
    if (typeof n.type !== "string") return;
    if (n.type === "Identifier") {
      const declared = (parent.type === "FunctionDeclaration" && key === "id") || (parent.type === "VariableDeclarator" && key === "id") || parent.type === "ExportSpecifier" || (parent.type === "ExportDefaultDeclaration" && key === "declaration") || (parent.type === "CallExpression" && key === "arguments" && (wrapperOf(parent) === "memo" || wrapperOf(parent) === "forwardRef"));
      if (!declared) valueUsed.add(n.name);
      return;
    }
    if (isFn(n)) { if (n.type !== "ArrowFunctionExpression" && n.id) bind(n.id); for (const prm of n.params) bind(prm); }
    else if (n.type === "VariableDeclarator") bind(n.id);
    else if (n.type === "ClassDeclaration" || n.type === "ClassExpression") bind(n.id);
    else if (n.type === "CatchClause") bind(n.param);
    else if (n.type === "ImportSpecifier" || n.type === "ImportDefaultSpecifier" || n.type === "ImportNamespaceSpecifier") bind(n.local);
    if (n.type === "FunctionDeclaration" && !n.generator && n.id && cap(n.id.name)) candidates.push([n.id.name, n]);
    if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && n.init) {
      if (wrapperOf(n.init) === "createContext") contexts.add(n.id.name);
      const fn = cap(n.id.name) ? unwrapFn(n.init) : null;
      if (fn) candidates.push([n.id.name, fn]);
    }
    if (n.type === "ExportDefaultDeclaration") {
      const fn = unwrapFn(n.declaration);
      if (fn) candidates.push([fn.id ? fn.id.name : null, fn]);
    }
    for (const k of Object.keys(n)) if (k !== "type" && k !== "start" && k !== "end") scan(n[k], n, k);
  })(ast, { type: "" }, "");
  for (const [name, fn] of candidates) if (name === null || (!valueUsed.has(name) && once(name))) components.add(fn);
  // React's own wrappers render their children and read none: <Suspense>, <Fragment>, <StrictMode>, <Profiler>,
  // imported from "react" in this file, and a context made here with createContext (<Ctx>, <Ctx.Provider>)
  const TRANSPARENT = new Set(["Suspense", "Fragment", "StrictMode", "Profiler"]);
  const transparent = (el) => {
    const n = el.openingElement.name;
    if (n.type === "JSXIdentifier") return once(n.name) && (TRANSPARENT.has(reactNames.get(n.name)) || contexts.has(n.name));
    if (n.type === "JSXMemberExpression" && n.object.type === "JSXIdentifier") {
      if (!once(n.object.name)) return false;
      if (reactNs.has(n.object.name)) return TRANSPARENT.has(n.property.name);
      return contexts.has(n.object.name) && n.property.name === "Provider";
    }
    return false;
  };
  const everyFunctionRenders = !!(opts && opts.everyFunctionRenders); // tests only: the corpus is written as `() => <jsx/>`
  let underComponent = 0;

  // source of a node with the JSX inside it transformed; `safe`: the node's value goes to the renderer and nowhere else
  function srcOf(node, safe = false) {
    const edits = [];
    visit(node, edits, false, safe, false);
    return apply(node.start, node.end, edits);
  }
  // an element we leave as JSX: its attributes and children are still visited
  function keep(el) {
    const edits = [];
    insideElement(el, edits, true);
    return apply(el.start, el.end, edits);
  }
  function insideElement(el, edits, safe) {
    const host = hostName(el);
    const through = host !== null || transparent(el);
    if (!through) underComponent++;
    for (const a of el.openingElement.attributes) {
      // what <Suspense> shows while it waits is rendered like its children
      const rendered = safe && !host && through && a.type === "JSXAttribute" && a.name.name === "fallback" && a.value && a.value.type === "JSXExpressionContainer";
      if (rendered) visit(a.value.expression, edits, false, true, false);
      else visit(a, edits, false, false, false);
    }
    for (const c of el.children) visit(c, edits, true, through && safe, false);
    if (!through) underComponent--;
  }
  function visitFn(fn, edits, renders) {
    for (const prm of fn.params) visit(prm, edits, false, false, false);
    if (fn.body && fn.body.type !== "BlockStatement") visit(fn.body, edits, false, renders, false);
    else visit(fn.body, edits, false, false, renders);
  }
  // xs.map((x) => <li>...</li>) in a place that is rendered: the elements go from the callback into the array and
  // from the array to the renderer, IF map is the array's own. That is known only when it runs, so both callbacks
  // are written and __ssrM picks: the compiled one for a real array, the one as written for anything else
  function arrayMap(node, edits) {
    if (compact || node.optional || node.arguments.length !== 1) return false;
    const c = node.callee, fn = node.arguments[0];
    if (c.type !== "MemberExpression" || c.computed || c.optional || c.property.name !== "map") return false;
    if (!(fn.type === "ArrowFunctionExpression" || fn.type === "FunctionExpression") || fn.async || fn.generator) return false;
    const save = { ...stats }, hl = hoisted.length, u = uid, fl = fbs.length;
    const e2 = [];
    visitFn(fn, e2, true);
    if (e2.length === 0) { Object.assign(stats, save); hoisted.length = hl; uid = u; fbs.length = fl; return false; }
    edits.push({ start: node.start, end: node.end, text: `__ssrM(${srcOf(c.object)}, ${apply(fn.start, fn.end, e2)}, ${slice(fn)})` });
    return true;
  }
  function visit(node, edits, jsxChild, safe, ret) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const n of node) visit(n, edits, jsxChild, safe, ret); return; }
    if (typeof node.type !== "string") return;
    const t = node.type;
    if (isFn(node)) return visitFn(node, edits, components.has(node) || (everyFunctionRenders && underComponent === 0));
    if (t === "JSXElement") {
      if (safe && hostName(node)) {
        const a0 = stats.staticElements + stats.templatedElements;
        const r = tryElement(node);
        if (r !== null) {
          const absorbed = stats.staticElements + stats.templatedElements - a0; // the host elements folded into it
          stats.jsxElements += absorbed;
          stats.hostElements += absorbed;
          edits.push({ start: node.start, end: node.end, text: jsxChild ? `{${r}}` : r });
          return;
        }
      }
      stats.jsxElements++;
      if (hostName(node)) stats.hostElements++;
      return insideElement(node, edits, safe);
    }
    if (t === "JSXFragment") { for (const c of node.children) visit(c, edits, true, safe, false); return; }
    if (t === "JSXExpressionContainer" || t === "ParenthesizedExpression" || t === "TSAsExpression" || t === "TSSatisfiesExpression" || t === "TSNonNullExpression") return visit(node.expression, edits, false, safe, false);
    if (t === "ConditionalExpression") { visit(node.test, edits, false, false, false); visit(node.consequent, edits, false, safe, false); visit(node.alternate, edits, false, safe, false); return; }
    if (t === "LogicalExpression") { visit(node.left, edits, false, safe, false); visit(node.right, edits, false, safe, false); return; }
    if (t === "SequenceExpression") { node.expressions.forEach((e, i) => visit(e, edits, false, safe && i === node.expressions.length - 1, false)); return; }
    if (t === "ArrayExpression") { for (const e of node.elements) if (e) visit(e, edits, false, safe && e.type !== "SpreadElement", false); return; }
    if (t === "ReturnStatement") return visit(node.argument, edits, false, ret, false);
    if (t === "CallExpression" && safe && arrayMap(node, edits)) return;
    for (const k of Object.keys(node)) {
      if (k === "type" || k === "start" || k === "end") continue;
      visit(node[k], edits, false, false, ret);
    }
  }
  function apply(start, end, edits) {
    edits.sort((a, b) => a.start - b.start);
    let s = "", pos = start;
    for (const e of edits) { s += source.slice(pos, e.start) + e.text; pos = e.end; }
    return s + source.slice(pos, end);
  }
  const bodyEdits = [];
  visit(ast, bodyEdits, false, false, false);
  const body = apply(ast.start, ast.end, bodyEdits);
  // the denominators come from a walk of their own, not from the decisions above
  stats.jsxElements = 0;
  stats.hostElements = 0;
  (function count(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) count(x); return; }
    if (n.type === "JSXElement") { stats.jsxElements++; if (hostName(n)) stats.hostElements++; }
    for (const k of Object.keys(n)) if (k !== "type" && k !== "start" && k !== "end") count(n[k]);
  })(ast);
  const second = nav === null ? null : { nav: { templates: nav.code, ...drawnIn(ast, { made: nav.made, components, candidates, once, hostName, transparent, reactNames, reactNs, isFn, unwrapFn, bind: bindIn }) } };
  if (hoisted.length === 0) return { code: source, changed: false, stats, ...second };
  if (compact) {
    // compact.globals: the two helpers are globals the framework installs before it imports the build (no import line
    // per module: with code splitting that line is ~45 B in every page module)
    const head = compact.globals ? "" : `import { __ssrS2 as __ssrS, __ssrT2 as __ssrT } from ${JSON.stringify(compact.runtime)};\n`;
    return { code: head + hoisted.join("\n") + "\n" + body, changed: true, stats, fallbacks: fbs };
  }
  if (lazy !== null) {
    const head = `import { createElement as __ssrCE } from "react";\nimport { __ssrS, __ssrT, __ssrM, __ssrF } from ${JSON.stringify(runtimePath)};\nconst __ssrFB = __ssrF(() => import(${JSON.stringify(lazy)}), __ssrCE);\n`;
    return { code: head + hoisted.join("\n") + "\n" + body, changed: true, stats, fallbackCode: "/** @jsxRuntime classic */\n/** @jsx __ce */\nexport const __ssrFallback = (__ce) => [\n" + fbs.join(",\n") + "\n];\n" };
  }
  const head = `import { createElement as __ssrCE } from "react";\nimport { __ssrS, __ssrT, __ssrM } from ${JSON.stringify(runtimePath)};\n`;
  return { code: head + hoisted.join("\n") + "\n" + body, changed: true, stats, ...second };
}

return transform;
}
