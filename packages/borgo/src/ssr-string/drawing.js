// What the server children of a client component are elements OF - HTML, SVG or MathML - where they are written apart
// from the place they are for: in the <template> of children the component did not draw, or of a Suspense's
// fallback, at the end of the document. A parser reads a template's content as HTML whatever is around it: a <circle> written there bare is an
// unknown element of HTML, and is never seen once it is shown. So such content is written inside one <svg> or one
// <math>, and the template's own tag says so (kept, below; boundary-runtime.js, scan).
//
// Read from the element's NAMES, by the server, while it renders: never from a text, an attribute or raw HTML,
// which can be a visitor's. A name SVG and HTML share (a, title, style, script) says nothing: what it holds may,
// and where nothing says it, the place does ("" below: not known).
/** @typedef {"" | "html" | "svg" | "math"} Drawing */
/** @type {Map<string, Drawing>} */
const KIND = new Map();
for (const name of ("animate animateMotion animateTransform circle clipPath cursor defs desc discard ellipse filter font-face foreignObject g glyph hatch hatchpath image line linearGradient marker mask mesh meshgradient meshpatch meshrow metadata mpath path pattern polygon polyline radialGradient rect set solidcolor stop switch symbol text textPath tref tspan use view " +
  "feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence").split(" ")) KIND.set(name, "svg");
for (const name of "annotation annotation-xml maction maligngroup malignmark menclose merror mfenced mfrac mglyph mi mlabeledtr mlongdiv mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mscarries mscarry msgroup msline mspace msqrt msrow mstack mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics".split(" ")) KIND.set(name, "math");
for (const name of ["a", "title", "style", "script", "template"]) KIND.set(name, "");

/** What an element of this name is, where it is for a place of `at`: <svg> and <math> begin where HTML is, and in either
 * of the two are elements of that one, by React's rule.
 * @param {string} name @param {Drawing} at @returns {Drawing} */
const kindOf = (name, at) => (name === "svg" || name === "math" ? (at || "html") : (KIND.get(name) ?? "html"));

/** What the children of an element are, where the element stands in `at`.
 * @param {string} name @param {Drawing} at @returns {Drawing} */
export const inside = (name, at) => (name === "svg" || name === "math" ? name : name === "foreignObject" ? "html" : KIND.get(name) ?? "html") || at;

const ELEMENT = Symbol.for("react.transitional.element");
/** What server children are, by the elements the app wrote: the first whose name says. A component says nothing here.
 * @param {unknown} node @param {Drawing} at @returns {Drawing} */
export function drawingOf(node, at) {
  if (node === null || typeof node !== "object") return "";
  if (Array.isArray(node)) {
    for (const one of node) {
      const kind = drawingOf(one, at);
      if (kind) return kind;
    }
    return "";
  }
  const el = /** @type {{ $$typeof?: unknown, type: unknown, props: { children?: unknown } }} */ (node);
  if (el.$$typeof !== ELEMENT) return "";
  if (typeof el.type === "string") {
    const kind = kindOf(el.type, at);
    if (kind) return kind;
  } else if (typeof el.type !== "symbol") return "";
  return drawingOf(el.props.children, at);
}

/** ...and, where only components stand there, by what they drew: the name of the first element at the top of what was
 * just written. Not what stands in it, which may be raw HTML.
 * null: there is none.
 * @param {string} html @param {Drawing} at @returns {Drawing | null} */
export function drawnAs(html, at) {
  for (let i = html.indexOf("<"); i >= 0; i = html.indexOf("<", i)) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    const name = /^[a-zA-Z][\w:.-]*/.exec(html.slice(i + 1, i + 65))?.[0];
    if (!name) return null;
    // (what react-dom/server puts before what it renders: the preload of an image)
    if (name !== "link" && name !== "meta") return kindOf(name, at);
    i++;
  }
  return null;
}

/** What is written before and after content that waits, at the end of the document: `says`, the kind, the number and
 * the token; `kind`, what its content is, or "!" for one that failed and is not there. Both stand in the template's own
 * tag: + for content in one wrapper of its kind, ! for none.
 * @param {string} says @param {Drawing | "!"} kind @returns {[string, string]} */
export function kept(says, kind) {
  const wrapped = kind === "svg" || kind === "math";
  return [`<!--${says}--><template data-b=${says}${wrapped ? `+><${kind}>` : kind === "!" ? "!>" : ">"}`, `${wrapped ? `</${kind}>` : ""}</template>`];
}

// MARKUP THE APP WROTE - raw HTML, or the text of a <style> or a <script>, which is written as it is - IS IN NO TEMPLATE
// (security review, note 54, R4-7). One string is several documents: by the rules of HTML, of SVG or of MathML, of a
// template or of a page with scripts. What a sanitiser read as the text of a <style> is an element with a handler where
// a parser reads SVG, and from a template it is moved into the page as it is. And a string that ends a template would
// spill the rest of it. So such an element is a record (boundaries.ts, raw), and React makes it, where and when it is
// shown, as it makes any: the string goes through the parser once, in the element it is for.
// 1: it is one. Otherwise the props it is written with: a <noscript> holds nothing, as where React makes one
/** @param {string} type @param {{ children?: unknown, dangerouslySetInnerHTML?: unknown }} props @returns {1 | Record<string, unknown>} */
export const bare = (type, props) =>
  props.dangerouslySetInnerHTML != null || ((type === "style" || type === "script") && props.children != null) ? 1 : type === "noscript" ? { ...props, children: null } : props;
