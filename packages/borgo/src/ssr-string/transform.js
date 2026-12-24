// Static-segment transform for the SERVER build of a module (the browser build keeps ordinary JSX).
// Runs on original source, before JSX is lowered, with a real parser (oxc). Static host JSX becomes a
// pre-escaped string; partially static host JSX becomes a template: strings + attribute holes + child slots.
// Everything it cannot prove byte-identical to what the renderer would write stays untouched.
import { parseSync } from "oxc-parser";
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
function transform(source, filename, runtimePath = "ssr-string/static-runtime", lazy = null, compact = null) {
  const fbs = [];
  const CE = compact ? "" : "__ssrCE, ";
  const SN = compact && compact.globals ? "__bS" : "__ssrS", TN = compact && compact.globals ? "__bT" : "__ssrT";
  const fbRef = (fn) => (compact ? "" + (compact.base + fbs.push(fn) - 1) : lazy === null ? fn : `__ssrFB(${fbs.push(fn) - 1})`);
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
    for (const a of el.openingElement.attributes) {
      if (a.type !== "JSXAttribute" || a.name.type !== "JSXIdentifier") return null;
      const name = a.name.name;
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
    const isStatic = (c) => { if (!c.el) return false; if (!statics.has(c.el)) { const se = staticElement(c.el, false); statics.set(c.el, se ? renderStatic(se) : null); } return statics.get(c.el) != null; };
    const needPush = ch.some((c) => c.expr !== undefined || (c.el && !isStatic(c)));
    let fb = "<" + tag;
    const raw = (s2) => { st.buf += s2; st.text = false; };
    raw(info.open);
    for (const a of attrs) {
      if (a.expr) {
        flush(st);
        st.ops.push(tag === "a" && a.name === "href" ? 7 : 4, a.name, st.holes.length);
        fb += jsxAttr(a, `h[${st.holes.length}]`);
        st.holes.push(srcOf(a.expr));
        stats.attrHoles++;
      } else {
        raw(tag === "a" && a.name === "href" && a.value === "" ? ' href=""' : compileHelpers.attr(a.name, a.value));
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
        fb += `{${JSON.stringify(c.text)}}`;
        continue;
      }
      if (c.el) {
        const html = isStatic(c) ? statics.get(c.el) : null;
        if (html != null) {
          st.buf += html; st.text = false;
          st.payload++;
          stats.staticElements += countHost(c.el);
          fb += fbStatic(c.el);
          continue;
        }
        const inner = compile(c.el, st, idx, n);
        if (inner !== null) { fb += inner; continue; }
        stats.jsxElements++;
        if (hostName(c.el)) stats.hostElements++;
      }
      // a dynamic child: one slot
      flush(st);
      st.ops.push(3, st.holes.length, idx, n);
      fb += `{h[${st.holes.length}]}`;
      st.holes.push(c.el ? keep(c.el) : c.expr.type === "JSXFragment" || c.expr.type === "JSXElement" ? srcOf(c.expr) : srcOf(c.expr));
      st.text = null;
      stats.slots++;
    }
    if (pushed) { flush(st); st.ops.push(6); }
    st.buf += info.close;
    st.text = false;
    fb += "</" + tag + ">";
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
  // replacement expression for a JSX element, or null to leave it as JSX
  function tryElement(el) {
    if (!hostName(el)) return null;
    // the key stays on the element the page's own code sees
    const keyAttr = el.openingElement.attributes.find((a) => a.type === "JSXAttribute" && a.name.type === "JSXIdentifier" && a.name.name === "key");
    const keySrc = !keyAttr || !keyAttr.value ? null : keyAttr.value.type === "JSXExpressionContainer" ? srcOf(keyAttr.value.expression) : slice(keyAttr.value);
    const se = staticElement(el, false);
    if (se) {
      const html = renderStatic(se);
      if (html != null) {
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
    const id = uid++;
    if (compact) { hoisted.push(`const __t${id} = ${JSON.stringify(st.ops)};`); return `${TN}(__t${id}, [${st.holes.join(", ")}], ${fbRef(`(h) => ${fb}`)}${keySrc !== null ? ", " + keySrc : ""})`; }
    hoisted.push(`const __t${id} = ${JSON.stringify(st.ops)};`, `const __f${id} = ${fbRef(`(h) => ${fb}`)};`);
    stats.templateRoots++;
    return `__ssrT(${CE}__t${id}, [${st.holes.join(", ")}], __f${id}${keySrc !== null ? ", " + keySrc : ""})`;
  }
  // source of a node with the JSX inside it transformed
  function srcOf(node) {
    const edits = [];
    visit(node, edits, false);
    return apply(node.start, node.end, edits);
  }
  // an element we leave as JSX: its attributes and children are still visited
  function keep(el) {
    const edits = [];
    inside(el, edits);
    return apply(el.start, el.end, edits);
  }
  // Who can look at an element decides whether it may be compiled. A host element that is only rendered can be a
  // string: nothing reads it. One that a COMPONENT is given - as a child or in a prop, directly or through a
  // conditional, an array, a fragment or the result of a callback written there (a render prop) - can be read by
  // that component: Radix's Slot (`asChild`) clones its child with more props, a list reads `child.type`. Such an
  // element stays the element the page wrote (GIVEN). So does one a variable holds (HELD), which may be handed
  // to a component later. Below an element that stays, its own host children are only rendered again: nothing
  // merges props into a grandchild, so they are compiled.
  const HELD = 1, GIVEN = 2;
  function inside(node, edits, ctx = 0) {
    const t = node.type;
    let down = ctx;
    if (t === "JSXElement") down = hostName(node) ? 0 : GIVEN;
    // a function written in a variable is a component or a helper of its own: what it returns is not what the
    // variable holds. One written where a component reads it is a render prop, and what it returns is given
    else if (t === "ArrowFunctionExpression" || t === "FunctionExpression" || t === "FunctionDeclaration") down = ctx === GIVEN ? GIVEN : 0;
    for (const k in node) {
      if (k === "type" || k === "start" || k === "end") continue;
      const v = node[k];
      const jsxChild = (t === "JSXElement" || t === "JSXFragment") && k === "children";
      const c = down === 0 && ((t === "VariableDeclarator" && k === "init") || (t === "AssignmentExpression" && k === "right") || (t === "PropertyDefinition" && k === "value")) ? HELD : down;
      if (Array.isArray(v)) for (const n of v) visit(n, edits, jsxChild, c);
      else visit(v, edits, t === "JSXAttribute" && k === "value", c);
    }
  }
  function visit(node, edits, jsxChild, ctx = 0) {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "JSXElement") {
      const a0 = stats.staticElements + stats.templatedElements;
      const r = ctx !== 0 && hostName(node) ? null : tryElement(node);
      if (r !== null) {
        const absorbed = stats.staticElements + stats.templatedElements - a0; // the host elements folded into it
        stats.jsxElements += absorbed;
        stats.hostElements += absorbed;
        edits.push({ start: node.start, end: node.end, text: jsxChild ? `{${r}}` : r });
        return;
      }
      stats.jsxElements++;
      if (hostName(node)) stats.hostElements++;
    }
    inside(node, edits, ctx);
  }
  function apply(start, end, edits) {
    edits.sort((a, b) => a.start - b.start);
    let s = "", pos = start;
    for (const e of edits) { s += source.slice(pos, e.start) + e.text; pos = e.end; }
    return s + source.slice(pos, end);
  }
  const body = srcOf(ast);
  // the denominators come from a walk of their own, not from the decisions above
  stats.jsxElements = 0;
  stats.hostElements = 0;
  (function count(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) count(x); return; }
    if (n.type === "JSXElement") { stats.jsxElements++; if (hostName(n)) stats.hostElements++; }
    for (const k in n) if (k !== "type" && k !== "start" && k !== "end") count(n[k]);
  })(ast);
  if (hoisted.length === 0) return { code: source, changed: false, stats };
  if (compact) {
    // compact.globals: the two helpers are globals the framework installs before it imports the build (no import line
    // per module: with code splitting that line is ~45 B in every page module)
    const head = compact.globals ? "" : `import { __ssrS2 as __ssrS, __ssrT2 as __ssrT } from ${JSON.stringify(compact.runtime)};\n`;
    return { code: head + hoisted.join("\n") + "\n" + body, changed: true, stats, fallbacks: fbs };
  }
  if (lazy !== null) {
    const head = `import { createElement as __ssrCE } from "react";\nimport { __ssrS, __ssrT, __ssrF } from ${JSON.stringify(runtimePath)};\nconst __ssrFB = __ssrF(() => import(${JSON.stringify(lazy)}), __ssrCE);\n`;
    return { code: head + hoisted.join("\n") + "\n" + body, changed: true, stats, fallbackCode: "/** @jsxRuntime classic */\n/** @jsx __ce */\nexport const __ssrFallback = (__ce) => [\n" + fbs.join(",\n") + "\n];\n" };
  }
  const head = `import { createElement as __ssrCE } from "react";\nimport { __ssrS, __ssrT } from ${JSON.stringify(runtimePath)};\n`;
  return { code: head + hoisted.join("\n") + "\n" + body, changed: true, stats };
}

return transform;
}
