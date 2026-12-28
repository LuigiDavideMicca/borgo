// What the server children of a client component are elements OF - HTML, SVG or MathML - where they are written apart
// from the place they are for: in the <template> of children the component did not draw, or of a Suspense's
// fallback. A parser reads a template's content as HTML whatever is around it: a <circle> written there bare is an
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

/** What an element of this name is, where it is for a place of `at`: <svg> itself is HTML's anywhere but in SVG.
 * @param {string} name @param {Drawing} at @returns {Drawing} */
const kindOf = (name, at) => (name === "svg" || name === "math" ? (at === name ? name : "html") : (KIND.get(name) ?? "html"));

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

// IN SVG AND IN MATHML THERE IS NO HTML <template>: the parser makes an element of the drawing of it, whose content
// stands in the page, where a <div> ends the drawing. So there the template stands in the one element of each in which
// a parser reads HTML - <desc>, <mtext> - and is a template like any other, whose content is not in the page; the
// browser takes that element away before React sees it
/** @type {Record<Drawing, [string, string]>} */
const HOLDS = { html: ["", ""], svg: ["<desc>", "</desc>"], math: ["<mtext>", "</mtext>"], "": ["", ""] };
// EVERY MARKER IN A TEMPLATE SAYS WHICH TEMPLATE, after the token (`within`): a parser that spills one into the page, or
// swallows one of the page's into a template, moves a comment that says so (boundary-runtime.js, scan). Written on
// what was just rendered, by the token, which nothing the app renders can hold; what stands in a template of its
// own in there says that one already
/** @param {string} html @param {string} says @returns {string} */
export function within(html, says) {
  const dot = says.indexOf(".");
  return html.replaceAll(says.slice(dot) + "-->", says.slice(dot) + says.slice(1, dot) + "-->");
}

/** What is written before and after content that waits: `says`, the kind, the number and the token; `at`, what the
 * template is parsed in; `kind`, what its content is. The + in the template's own tag: the content is in one wrapper.
 * @param {string} says @param {Drawing} at @param {Drawing} kind @returns {[string, string]} */
export function kept(says, at, kind) {
  const [open, close] = HOLDS[at];
  const wrapped = kind === "svg" || kind === "math";
  return [`<!--${says}-->${open}<template data-b=${says}${wrapped ? `+><${kind}>` : ">"}`, `${wrapped ? `</${kind}>` : ""}</template>${close}`];
}
