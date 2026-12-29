// The templates of a navigation by data (docs/design/navigation-format.md, 2.5), as the static-segment transform makes
// them beside its own output: [number of holes, ...parts], a part a text, the number of a hole, or
// [name, {attribute: text | hole}, ...parts]. No HTML, and nothing here reads any but to compare: sameAsHtml.

// what a parser leaves of a text: one line end, whole characters, no NUL (U+FFFD in an attribute)
export const asParsed = (text, nul) => text.replace(/\r\n?/g, "\n").replaceAll("\0", nul).toWellFormed();

// a template with its texts as a document would have them
export function finished([holes, ...parts]) {
  const part = (p) => {
    if (typeof p === "string") return asParsed(p, "");
    if (typeof p === "number") return p;
    const attrs = {};
    // (in the order of the source, as in the document: an <img> is asked for with what was set before its src)
    for (const name of Object.keys(p[1])) attrs[name] = typeof p[1][name] === "string" ? asParsed(p[1][name], "\uFFFD") : p[1][name];
    return [p[0], attrs, ...p.slice(2).map(part).filter((kid) => kid !== "")];
  };
  return [holes, ...parts.map(part)];
}

// Whether `html`, which the renderer wrote, is this node and nothing else. Followed character by character, never
// parsed: any rule an element has of its own - the value of a <textarea>, the line end after <pre>, an order - is a no
export function sameAsHtml(node, html, { tag, attr, esc }) {
  let at = 0;
  const next = (s) => html.startsWith(s, at) && ((at += s.length), true);
  const one = ([name, attrs, ...kids]) => {
    const info = tag(name);
    if (!next(info.open)) return false;
    for (const a of Object.keys(attrs)) if (!next(` ${a}="${esc(attrs[a])}"`)) return false;
    if (!kids.length && next("/>")) return true;
    if (!next(">")) return false;
    let text = false;
    for (const kid of kids) {
      if (typeof kid === "string") {
        if (!next((text ? "<!-- -->" : "") + esc(kid))) return false;
        text = true;
      } else {
        if (!one(kid)) return false;
        text = false;
      }
    }
    return next(info.close);
  };
  return one(node) && at === html.length;
}

// WHAT IS DRAWN WHATEVER THE DATA IS. The literal text of a template in a route's public file is read by whoever is
// given the name of that file, which is everybody who was drawn the page (2.5). So a template is there only when the
// source shows that nobody is drawn the page without it. Everything else travels with the answers that draw it: to be
// wrong that way costs bytes. Only this is taken as shown:
//
//   - the function is a component of this module, as the transform knows one (transform.js, `components`);
//   - it has ONE return, a statement of its body itself: not in an if, a loop, a switch, a try, a label or a block.
//     That it can throw before that is no matter where the throw takes the whole page with it, and then no answer names
//     the file; where it would not - under a <Suspense>, in a slot of a layout - nothing is taken at all;
//   - from what it returns, through host elements, fragments, arrays, React's own wrappers but <Suspense>, and what is
//     written in parentheses or with a type. Not through ?:, &&, ||, ??, a call, a function, a prop or a variable;
//   - a component it draws there, by a name that is bound once in the module, is looked at in turn, and what stands
//     among ITS children only if it draws `children` in such a place itself (build side: navigation-build.ts).
//
// Returns { components: Map name -> { templates, children, tags }, exports, imports }.
const DOCUMENT = new Set(["html", "body"]);
const NOT_DRAWN = new Set(["title", "meta", "link", "script", "style", "head", "base", "noscript", "template", "slot"]);

export function drawnIn(ast, { made, components, candidates, once, hostName, transparent, reactNames, reactNs, isFn, unwrapFn, bind }) {
  const wrapped = (n) => n.type === "ParenthesizedExpression" || n.type === "TSAsExpression" || n.type === "TSSatisfiesExpression" || n.type === "TSNonNullExpression";
  // every node of a function's own, the functions in it left out unless `deep`
  const each = (n, see, deep, top = true) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) each(x, see, deep, false); return; }
    if (typeof n.type !== "string") return;
    if (!top) see(n);
    if (!top && !deep && isFn(n)) return;
    for (const k of Object.keys(n)) if (k !== "type" && k !== "start" && k !== "end") each(n[k], see, deep, false);
  };
  // what a function calls its children: a name of its own that is bound once in it and never given another value, or
  // `props.children` of such a name
  const childrenOf = (fn) => {
    const first = fn.params[0];
    if (!first) return () => false;
    const bound = new Map();
    const given = new Set();
    for (const p of fn.params) bind(bound, p);
    each(fn, (n) => {
      if (isFn(n)) { bind(bound, n.id); for (const p of n.params) bind(bound, p); }
      else if (n.type === "VariableDeclarator" || n.type === "ClassDeclaration" || n.type === "ClassExpression") bind(bound, n.id);
      else if (n.type === "CatchClause") bind(bound, n.param);
      else if (n.type === "AssignmentExpression" || n.type === "UpdateExpression" || n.type === "ForInStatement" || n.type === "ForOfStatement") {
        const target = n.left ?? n.argument;
        const names = (x) => { if (x && x.type === "Identifier") given.add(x.name); };
        names(target);
        each(target, names, true);
      }
    }, true);
    const own = (name) => bound.get(name) === 1 && !given.has(name);
    if (first.type === "ObjectPattern") {
      const p = first.properties.find((p) => p.type === "Property" && !p.computed && p.key.type === "Identifier" && p.key.name === "children");
      return p && p.value.type === "Identifier" && own(p.value.name) ? (n) => n.type === "Identifier" && n.name === p.value.name : () => false;
    }
    if (first.type !== "Identifier" || !own(first.name)) return () => false;
    // (handed on whole, the object may come back changed)
    let used = 0, read = 0;
    each(fn.body, (n) => {
      if (n.type === "Identifier" && n.name === first.name) used++;
      if (n.type === "MemberExpression" && n.object.type === "Identifier" && n.object.name === first.name) read++;
    }, true);
    if (fn.body.type === "MemberExpression" && fn.body.object.type === "Identifier" && fn.body.object.name === first.name) read++;
    if (used !== read) return () => false;
    return (n) => n.type === "MemberExpression" && !n.computed && !n.optional && n.object.type === "Identifier" && n.object.name === first.name && n.property.name === "children";
  };
  const suspense = (el) => {
    const n = el.openingElement.name;
    return n.type === "JSXIdentifier" ? reactNames.get(n.name) === "Suspense" : n.type === "JSXMemberExpression" && n.object.type === "JSXIdentifier" && reactNs.has(n.object.name) && n.property.name === "Suspense";
  };
  const collect = (n, out, isChildren) => {
    if (!n) return;
    if (wrapped(n) || n.type === "JSXExpressionContainer") return collect(n.expression, out, isChildren);
    if (n.type === "SequenceExpression") return collect(n.expressions[n.expressions.length - 1], out, isChildren);
    if (n.type === "JSXFragment") { for (const c of n.children) collect(c, out, isChildren); return; }
    if (n.type === "ArrayExpression") { for (const e of n.elements) if (e && e.type !== "SpreadElement") collect(e, out, isChildren); return; }
    if (isChildren(n)) { out.children = true; return; }
    if (n.type !== "JSXElement") return;
    const host = hostName(n);
    if (host !== null) {
      // (a page that draws one of these outside its document's head is answered with a document)
      if (NOT_DRAWN.has(host)) return;
      const template = made.get(n);
      if (template && !DOCUMENT.has(host)) out.templates.push(template);
      for (const c of n.children) collect(c, out, isChildren);
      return;
    }
    if (transparent(n)) {
      if (!suspense(n)) for (const c of n.children) collect(c, out, isChildren);
      return;
    }
    const name = n.openingElement.name;
    if (name.type !== "JSXIdentifier" || !once(name.name)) return;
    const inner = { templates: [], children: false, tags: [] };
    for (const c of n.children) collect(c, inner, isChildren);
    out.tags.push({ name: name.name, inner });
  };
  const drawn = (fn) => {
    const out = { templates: [], children: false, tags: [] };
    let node = null;
    if (!fn.body || fn.generator) return out;
    if (fn.body.type !== "BlockStatement") node = fn.body;
    else {
      let returns = 0;
      each(fn, (n) => { if (n.type === "ReturnStatement") returns++; }, false);
      const last = fn.body.body.filter((s) => s.type === "ReturnStatement");
      if (returns === 1 && last.length === 1) node = last[0].argument;
    }
    collect(node, out, childrenOf(fn));
    return out;
  };
  const found = new Map();
  for (const [name, fn] of candidates) if (components.has(fn)) found.set(name ?? "", drawn(fn));

  // which component each export is, and what each name that was imported is
  const imports = new Map(), exports = new Map(), stars = [];
  const named = (n) => n.name ?? n.value;
  for (const st of ast.body) {
    if (st.type === "ImportDeclaration" && st.importKind !== "type") {
      for (const sp of st.specifiers) if (sp.type !== "ImportNamespaceSpecifier" && sp.importKind !== "type") imports.set(sp.local.name, { from: st.source.value, name: sp.type === "ImportSpecifier" ? named(sp.imported) : "default" });
    } else if (st.type === "ExportAllDeclaration" && !st.exported) stars.push(st.source.value);
    else if (st.type === "ExportDefaultDeclaration") {
      const d = st.declaration;
      // (memo and forwardRef looked through, as for the components; any other call is not)
      const fn = unwrapFn(d);
      if (d.type === "Identifier") exports.set("default", { local: d.name });
      else if (fn) exports.set("default", { local: fn.id ? fn.id.name : "" });
    } else if (st.type === "ExportNamedDeclaration") {
      const d = st.declaration;
      if (d && d.type === "FunctionDeclaration" && d.id) exports.set(d.id.name, { local: d.id.name });
      else if (d && d.type === "VariableDeclaration") { for (const v of d.declarations) if (v.id.type === "Identifier") exports.set(v.id.name, { local: v.id.name }); }
      for (const sp of st.specifiers ?? []) exports.set(named(sp.exported), st.source ? { from: st.source.value, name: named(sp.local) } : { local: named(sp.local) });
    }
  }
  return { components: found, imports, exports, stars };
}
