// borgo's own server renderer. It walks the elements of the app's react and writes the HTML that react-dom/server
// would write for them (hydrateRoot of the pinned react versions accepts it without a mismatch), and throws
// Unsupported for what it does not implement, so the caller can hand that page to react-dom/server.
// A factory over the APP's react and react-dom: borgo resolves both from the app.
// test/ssr-string compares it with react-dom/server byte for byte; a react version that is not listed in
// PINNED_REACT (pinned.js) leaves it off (index.ts).
import { RequestStore, drawnByReact } from "../request-store.ts";
import { bare, drawingOf, drawnAs, kept } from "./drawing.js";
import { attributesOf, bracketsIn, keyOf, LIMITS, namesScript, neverInAnAnswer, textOf, unescaped } from "./navigation-lines.js";
import { PINNED_REACT, pinReason } from "./pinned.js";
import { StaticHtml, Template } from "./static-runtime.js";
// React writes a host element's OWN props and a style object's own names (hasOwnProperty in every loop of
// ReactFizzConfigDOM), so a "__proto__" key of a JSON row, or a polluted Object.prototype, puts nothing in its
// HTML. Every enumeration of props, style and prop-like objects here asks the same question.
const hasOwn = Object.prototype.hasOwnProperty;
export function createEngine(React, ReactDOM, RC_FN, RX_FN) {
// String-building server renderer for React 19.3.1 client components.
// Output contract: accepted by an unmodified hydrateRoot with zero mismatches,
// byte-identical to Fizz (react-dom/server) wherever Fizz renders in place.
// Anything not implemented throws UNSUPPORTED and the caller falls back to Fizz.

const Internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
const DOMInternals = ReactDOM.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

const REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
const REACT_PORTAL_TYPE = Symbol.for("react.portal");
const REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
const REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode");
const REACT_PROFILER_TYPE = Symbol.for("react.profiler");
const REACT_CONSUMER_TYPE = Symbol.for("react.consumer");
const REACT_CONTEXT_TYPE = Symbol.for("react.context");
const REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");
const REACT_SUSPENSE_TYPE = Symbol.for("react.suspense");
const REACT_MEMO_TYPE = Symbol.for("react.memo");
const REACT_LAZY_TYPE = Symbol.for("react.lazy");
const REACT_ACTIVITY_TYPE = Symbol.for("react.activity");
const REACT_LEGACY_HIDDEN_TYPE = Symbol.for("react.legacy_hidden");
// the three symbols react-dom/server's renderElement knows and this walk does not render
const REACT_SUSPENSE_LIST_TYPE = Symbol.for("react.suspense_list");
const REACT_VIEW_TRANSITION_TYPE = Symbol.for("react.view_transition");
const REACT_SCOPE_TYPE = Symbol.for("react.scope");
const REACT_MEMO_CACHE_SENTINEL = Symbol.for("react.memo_cache_sentinel");

class Unsupported extends Error {
  constructor(reason) {
    super("ssr-string: unsupported: " + reason);
    this.reason = reason;
  }
}
function unsupported(reason) {
  throw new Unsupported(reason);
}
// An overflow of the stack is not an error of the page: react-dom/server walks with another recursion and may
// render the tree, or fail in its own way, and either is what the page does. So where the page can still be handed
// back, an overflow hands it back.
const isOverflow = (x) => x instanceof RangeError && /call stack|stack size|too much recursion/i.test(x.message);
const TOO_DEEP = "a tree deeper than the stack";

// ---------------------------------------------------------------- escaping
const ESC_RE = /["'&<>]/;
function escapeHtml(text) {
  const m = ESC_RE.exec(text);
  if (m === null) return text;
  let html = "";
  let last = 0;
  let i = m.index;
  const n = text.length;
  for (; i < n; i++) {
    let r;
    switch (text.charCodeAt(i)) {
      case 34: r = "&quot;"; break;
      case 38: r = "&amp;"; break;
      case 39: r = "&#x27;"; break;
      case 60: r = "&lt;"; break;
      case 62: r = "&gt;"; break;
      default: continue;
    }
    if (last !== i) html += text.slice(last, i);
    last = i + 1;
    html += r;
  }
  return last !== i ? html + text.slice(last, i) : html;
}
let esc = typeof Bun !== "undefined" && Bun.escapeHTML ? Bun.escapeHTML : escapeHtml;
// Bun.escapeHTML escapes the same five characters to the same entities
// (verified by the fuzz run); it is native and vectorised.
function useNativeEscape(on) {
  esc = on && typeof Bun !== "undefined" && Bun.escapeHTML ? Bun.escapeHTML : escapeHtml;
}
function escAny(v) {
  const t = typeof v;
  if (t === "string") return esc(v);
  if (t === "number" || t === "boolean" || t === "bigint") return "" + v;
  return esc("" + v);
}

const JS_PROTO =
  /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;
function sanitizeURL(url) {
  return JS_PROTO.test(url)
    ? "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')"
    : url;
}

// ---------------------------------------------------------------- attributes
const VALID_ATTRIBUTE_NAME_REGEX = RegExp(
  "^[:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD][:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$",
);
const unitless = new Set(
  "animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth MozAnimationIterationCount MozBoxFlex MozBoxFlexGroup MozLineClamp msAnimationIterationCount msFlex msZoom msFlexGrow msFlexNegative msFlexOrder msFlexPositive msFlexShrink msGridColumn msGridColumnSpan msGridRow msGridRowSpan WebkitAnimationIterationCount WebkitBoxFlex WebKitBoxFlexGroup WebkitBoxOrdinalGroup WebkitColumnCount WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink WebkitLineClamp".split(
    " ",
  ),
);
const aliasList =
  "acceptCharset:accept-charset htmlFor:for httpEquiv:http-equiv crossOrigin:crossorigin accentHeight:accent-height alignmentBaseline:alignment-baseline arabicForm:arabic-form baselineShift:baseline-shift capHeight:cap-height clipPath:clip-path clipRule:clip-rule colorInterpolation:color-interpolation colorInterpolationFilters:color-interpolation-filters colorProfile:color-profile colorRendering:color-rendering dominantBaseline:dominant-baseline enableBackground:enable-background fillOpacity:fill-opacity fillRule:fill-rule floodColor:flood-color floodOpacity:flood-opacity fontFamily:font-family fontSize:font-size fontSizeAdjust:font-size-adjust fontStretch:font-stretch fontStyle:font-style fontVariant:font-variant fontWeight:font-weight glyphName:glyph-name glyphOrientationHorizontal:glyph-orientation-horizontal glyphOrientationVertical:glyph-orientation-vertical horizAdvX:horiz-adv-x horizOriginX:horiz-origin-x imageRendering:image-rendering letterSpacing:letter-spacing lightingColor:lighting-color markerEnd:marker-end markerMid:marker-mid markerStart:marker-start maskType:mask-type overlinePosition:overline-position overlineThickness:overline-thickness paintOrder:paint-order panose-1:panose-1 pointerEvents:pointer-events renderingIntent:rendering-intent shapeRendering:shape-rendering stopColor:stop-color stopOpacity:stop-opacity strikethroughPosition:strikethrough-position strikethroughThickness:strikethrough-thickness strokeDasharray:stroke-dasharray strokeDashoffset:stroke-dashoffset strokeLinecap:stroke-linecap strokeLinejoin:stroke-linejoin strokeMiterlimit:stroke-miterlimit strokeOpacity:stroke-opacity strokeWidth:stroke-width textAnchor:text-anchor textDecoration:text-decoration textRendering:text-rendering transformOrigin:transform-origin underlinePosition:underline-position underlineThickness:underline-thickness unicodeBidi:unicode-bidi unicodeRange:unicode-range unitsPerEm:units-per-em vAlphabetic:v-alphabetic vHanging:v-hanging vIdeographic:v-ideographic vMathematical:v-mathematical vectorEffect:vector-effect vertAdvY:vert-adv-y vertOriginX:vert-origin-x vertOriginY:vert-origin-y wordSpacing:word-spacing writingMode:writing-mode xmlnsXlink:xmlns:xlink xHeight:x-height";
const aliases = new Map(
  aliasList.split(" ").map((p) => {
    const i = p.indexOf(":");
    return [p.slice(0, i), p.slice(i + 1)];
  }),
);

// attribute kinds
const A_SKIP = 0, A_STRING = 1, A_STYLE = 2, A_SRCHREF = 3, A_ACTION = 4, A_BOOL = 5, A_XLINKHREF = 6,
  A_STRINGISH = 7, A_OVERLOADED = 9, A_POSITIVE = 10, A_NUMERIC = 11, A_GENERIC = 13, A_GENERIC_BOOL = 14;
// The tables of names below (attributes, style properties, prop names of the layered mode) are filled as names are
// met, and each stops at 4,096. Names come from code and are short; a spread can carry names from a request, of any
// length, and the first 4,096 of those would stay for the life of the process. A name longer than this is worked
// out each time it is met, and not kept.
const NAME_KEPT = 64;
// name -> { k: kind, p: ' name="' prefix, b: ' name=""' }
const ATTR = new Map();
function defAttr(prop, kind, name = prop) {
  ATTR.set(prop, { k: kind, p: " " + name + '="', b: " " + name + '=""' });
}
defAttr("className", A_STRING, "class");
defAttr("tabIndex", A_STRING, "tabindex");
for (const n of ["dir", "role", "viewBox", "width", "height"]) defAttr(n, A_STRING);
defAttr("style", A_STYLE);
defAttr("src", A_SRCHREF);
defAttr("href", A_SRCHREF);
defAttr("action", A_ACTION);
defAttr("formAction", A_ACTION);
for (const n of ["defaultValue", "defaultChecked", "innerHTML", "suppressContentEditableWarning", "suppressHydrationWarning", "ref"])
  defAttr(n, A_SKIP);
for (const n of ["autoFocus", "multiple", "muted"]) defAttr(n, A_BOOL, n.toLowerCase());
defAttr("xlinkHref", A_XLINKHREF, "xlink:href");
for (const n of ["contentEditable", "spellCheck", "draggable", "value", "autoReverse", "externalResourcesRequired", "focusable", "preserveAlpha"])
  defAttr(n, A_STRINGISH);
for (const n of "inert allowFullScreen async autoPlay controls credentialless default defer disabled disablePictureInPicture disableRemotePlayback formNoValidate hidden loop noModule noValidate open playsInline readOnly required reversed scoped seamless itemScope".split(" "))
  defAttr(n, A_BOOL);
defAttr("capture", A_OVERLOADED);
defAttr("download", A_OVERLOADED);
for (const n of ["cols", "rows", "size", "span"]) defAttr(n, A_POSITIVE);
for (const n of ["rowSpan", "start"]) defAttr(n, A_NUMERIC);
for (const [p, n] of [["xlinkActuate", "xlink:actuate"], ["xlinkArcrole", "xlink:arcrole"], ["xlinkRole", "xlink:role"], ["xlinkShow", "xlink:show"], ["xlinkTitle", "xlink:title"], ["xlinkType", "xlink:type"], ["xmlBase", "xml:base"], ["xmlLang", "xml:lang"], ["xmlSpace", "xml:space"]])
  defAttr(p, A_STRING, n);

function resolveAttr(prop) {
  let e;
  if (prop.length > 2 && (prop[0] === "o" || prop[0] === "O") && (prop[1] === "n" || prop[1] === "N")) {
    e = { k: A_SKIP, p: "", b: "" };
  } else {
    const name = aliases.get(prop) || prop;
    if (!VALID_ATTRIBUTE_NAME_REGEX.test(name)) e = { k: A_SKIP, p: "", b: "" };
    else {
      const pre = name.toLowerCase().slice(0, 5);
      e = { k: pre === "data-" || pre === "aria-" ? A_GENERIC_BOOL : A_GENERIC, p: " " + name + '="', b: "" };
    }
  }
  // the cache is bounded: prop names come from code, but a spread of
  // user-controlled keys must not grow it without limit
  if (ATTR.size < 4096 && prop.length <= NAME_KEPT) ATTR.set(prop, e);
  return e;
}

let styleNames = new Map();
// (compileHelpers.bare: names met while nothing is escaped, never read by a render)
const bareNames = new Map();
const UPPER = /([A-Z])/g;
const MS = /^ms-/;
function styleAttr(style) {
  if (typeof style !== "object")
    throw Error(
      "The `style` prop expects a mapping from style properties to values, not a string. For example, style={{marginRight: spacing + 'em'}} when using JSX.",
    );
  let s = "";
  for (const name in style) {
    if (!hasOwn.call(style, name)) continue;
    const v = style[name];
    if (v == null || typeof v === "boolean" || v === "") continue;
    let n, val;
    if (name.charCodeAt(0) === 45 && name.charCodeAt(1) === 45) {
      n = esc(name);
      val = esc(("" + v).trim());
    } else {
      n = styleNames.get(name);
      if (n === undefined) {
        n = esc(name.replace(UPPER, "-$1").toLowerCase().replace(MS, "-ms-"));
        if (styleNames.size < 4096 && name.length <= NAME_KEPT) styleNames.set(name, n);
      }
      val = typeof v === "number" ? (v === 0 || unitless.has(name) ? "" + v : v + "px") : esc(("" + v).trim());
    }
    s += (s === "" ? ' style="' : ";") + n + ":" + val;
  }
  return s === "" ? "" : s + '"';
}

function attr(prop, v) {
  let e = ATTR.get(prop);
  if (e === undefined) e = resolveAttr(prop);
  const t = typeof v;
  switch (e.k) {
    case A_SKIP:
      return "";
    case A_STRING:
      if (t === "string") return e.p + esc(v) + '"';
      if (t === "function" || t === "symbol" || t === "boolean") return "";
      return e.p + escAny(v) + '"';
    case A_GENERIC:
      if (t === "string") return e.p + esc(v) + '"';
      if (t === "function" || t === "symbol" || t === "boolean") return "";
      return e.p + escAny(v) + '"';
    case A_GENERIC_BOOL:
      if (t === "string") return e.p + esc(v) + '"';
      if (t === "function" || t === "symbol") return "";
      return e.p + escAny(v) + '"';
    case A_STYLE:
      return styleAttr(v);
    case A_SRCHREF:
      if (v === "") return "";
    // fallthrough
    case A_ACTION:
      if (t === "function" || t === "symbol" || t === "boolean") return "";
      return e.p + esc(sanitizeURL("" + v)) + '"';
    case A_BOOL:
      return v && t !== "function" && t !== "symbol" ? e.b : "";
    case A_XLINKHREF:
      if (t === "function" || t === "symbol" || t === "boolean") return "";
      return e.p + esc(sanitizeURL("" + v)) + '"';
    case A_STRINGISH:
      if (t === "function" || t === "symbol") return "";
      return e.p + escAny(v) + '"';
    case A_OVERLOADED:
      if (v === true) return e.b;
      if (v === false || t === "function" || t === "symbol") return "";
      return e.p + escAny(v) + '"';
    case A_POSITIVE:
      if (t === "function" || t === "symbol" || isNaN(v) || !(v >= 1)) return "";
      return e.p + escAny(v) + '"';
    case A_NUMERIC:
      if (t === "function" || t === "symbol" || isNaN(v)) return "";
      return e.p + escAny(v) + '"';
  }
  return "";
}
function stringAttr(name, v) {
  const t = typeof v;
  if (t === "function" || t === "symbol" || t === "boolean") return "";
  return " " + name + '="' + escAny(v) + '"';
}
function customAttr(prop, v) {
  let name = prop;
  switch (prop) {
    case "style":
      return styleAttr(v);
    case "suppressContentEditableWarning":
    case "suppressHydrationWarning":
    case "ref":
      return "";
    case "className":
      name = "class";
  }
  const t = typeof v;
  if (!VALID_ATTRIBUTE_NAME_REGEX.test(prop) || t === "function" || t === "symbol" || v === false) return "";
  if (v === true) v = "";
  else if (t === "object") return "";
  return " " + name + '="' + escAny(v) + '"';
}

// ---------------------------------------------------------------- tags
const T_GENERIC = 0, T_VOID = 1, T_A = 2, T_SELECT = 3, T_OPTION = 4, T_TEXTAREA = 5, T_INPUT = 6, T_BUTTON = 7,
  T_FORM = 8, T_MENUITEM = 9, T_OBJECT = 10, T_TITLE = 11, T_LINK = 12, T_SCRIPT = 13, T_STYLE = 14, T_META = 15,
  T_PRE = 16, T_IMG = 17, T_DOC = 18, T_CUSTOM = 19;
// format-context kinds
const F_NONE = 0, F_NOSCRIPT = 1, F_SELECT = 2, F_SVG = 3, F_PICTURE = 4, F_MATH = 5, F_FOREIGN = 6, F_TABLE = 7,
  F_TBODY = 8, F_COLGROUP = 9, F_TR = 10;
const VALID_TAG_REGEX = /^[a-zA-Z][a-zA-Z:_\.\-\d]*$/;
const TAGS = new Map();
const SPECIAL = {
  a: T_A, select: T_SELECT, option: T_OPTION, textarea: T_TEXTAREA, input: T_INPUT, button: T_BUTTON, form: T_FORM,
  menuitem: T_MENUITEM, object: T_OBJECT, title: T_TITLE, link: T_LINK, script: T_SCRIPT, style: T_STYLE, meta: T_META,
  listing: T_PRE, pre: T_PRE, img: T_IMG, head: T_DOC, body: T_DOC, html: T_DOC,
  base: T_VOID, area: T_VOID, br: T_VOID, col: T_VOID, embed: T_VOID, hr: T_VOID, keygen: T_VOID, param: T_VOID,
  source: T_VOID, track: T_VOID, wbr: T_VOID,
};
const NOT_CUSTOM = new Set(["annotation-xml", "color-profile", "font-face", "font-face-src", "font-face-uri", "font-face-format", "font-face-name", "missing-glyph"]);
const FMT_KIND = { noscript: F_NOSCRIPT, select: F_SELECT, svg: F_SVG, picture: F_PICTURE, math: F_MATH, foreignObject: F_FOREIGN, table: F_TABLE, thead: F_TBODY, tbody: F_TBODY, tfoot: F_TBODY, colgroup: F_COLGROUP, tr: F_TR };
function tagInfo(tag) {
  if (!VALID_TAG_REGEX.test(tag)) throw Error("Invalid tag: " + tag);
  let kind = Object.prototype.hasOwnProperty.call(SPECIAL, tag) ? SPECIAL[tag] : T_GENERIC;
  if (kind === T_GENERIC && tag.indexOf("-") !== -1 && !NOT_CUSTOM.has(tag)) kind = T_CUSTOM;
  const info = {
    kind,
    open: "<" + tag,
    close: "</" + tag + ">",
    f: Object.prototype.hasOwnProperty.call(FMT_KIND, tag) ? FMT_KIND[tag] : F_NONE,
  };
  if (TAGS.size < 4096) TAGS.set(tag, info);
  return info;
}

// format contexts: { mode, sel, scope }. modes as in Fizz: 0 root, 2 html, 4 svg, 5 math, 6 table, 7 tbody, 8 tr, 9 colgroup
const fmtCache = new Map();
function fmtOf(mode, scope) {
  const key = mode * 256 + scope;
  let f = fmtCache.get(key);
  if (f === undefined) fmtCache.set(key, (f = { mode, sel: null, scope, un: null }));
  return f;
}
const ROOT_FMT = fmtOf(0, 0);
const FMT_HTML0 = fmtOf(2, 0);
// the same place with another scope
const scoped = (f, scope) => (f.sel === null && f.un === null ? fmtOf(f.mode, scope) : { mode: f.mode, sel: f.sel, scope, un: f.un });
// What a place is one of: HTML, SVG, MathML (drawing.js). `un`: the place is among server children nobody drew whose
// names may not say it - { kind: what they turned out to be, or "" until then }: see renderWait. An <svg>, a <math>, a <foreignObject> or a table
// in it is sure again
const drawnIn = (f) => (f.un !== null ? f.un.kind : f.mode === 4 ? "svg" : f.mode === 5 ? "math" : "html");
function childFmt(parent, f, props) {
  const sub = parent.scope & -25;
  switch (f) {
    // (none of these three makes what it holds HTML's, where a parser reads SVG: what is not sure stays so)
    case F_NOSCRIPT: return parent.un === null ? fmtOf(2, sub | 1) : { mode: 2, sel: null, scope: sub | 1, un: parent.un };
    case F_SELECT: return { mode: 2, sel: props.value != null ? props.value : props.defaultValue, scope: sub, un: parent.un };
    case F_SVG: return fmtOf(4, sub);
    case F_PICTURE: return parent.un === null ? fmtOf(2, sub | 2) : { mode: 2, sel: null, scope: sub | 2, un: parent.un };
    case F_MATH: return fmtOf(5, sub);
    case F_FOREIGN: return fmtOf(2, sub);
    case F_TABLE: return fmtOf(6, sub);
    case F_TBODY: return fmtOf(7, sub);
    case F_COLGROUP: return fmtOf(9, sub);
    case F_TR: return fmtOf(8, sub);
  }
  if (parent.mode >= 6 || parent.mode < 2) return sub === 0 ? FMT_HTML0 : fmtOf(2, sub);
  if (parent.scope !== sub) return scoped(parent, sub);
  return parent;
}

// ---------------------------------------------------------------- render state (synchronous, module level)
let req = null;
let seg = null; // current segment { chunks, lastText, embedded }
let out = ""; // tail of the current segment
let lastText = false;
let fmt = ROOT_FMT;
let ctxTop = null;
let treeId = 1;
let treeOverflow = "";
let curBoundary = null;
let curNode = null;
// React's development build says in a failed boundary what failed, and where in the tree (borgo dev --intarsio, whose
// pages are drawn against that build): the elements being drawn, each with the one around it. Not kept in production
const DEV = typeof React.captureOwnerStack === "function";
let path = null; // { up, type }
// (a task is taken up again from the element that suspended, which steps in once more)
const around1 = () => (path !== null && curNode !== null && curNode.type === path.type ? path.up : path);
// hooks state
// ---- layers (one engine for server components and client components)
// 0 = classic: everything is hydrated (rounds 1-2). 1 = server layer: never hydrated, no text separators
// (but among the server children of a client component, whose nodes the browser reads back one by one), document
// elements in place. 2 = client layer: inside a client boundary, hydration markers on.
let layer = 0;
// true while the walk is among the server children of a client boundary (a slot, drawn or not): layers.bound is told
let inSlot = false;
// Where the walk is in the ONE tree React has in the browser for a page whose client boundaries it hydrates as
// portals of one root (layers.bound; boundary-runtime.js): the tree id of the heap the next boundary is drawn in.
// The root's heap at the start; inside the server children of a client component, the heap its slot draws.
let holdId = 1;
let holdOv = "";
let idScope = null; // "<ordinal>-" inside a boundary that may call useId: ids are relative to the boundary
let localId = 0;
let thenIdx = 0;
let thenState = null;
let pendingThenState = null;
// the node a retried task is taken up from: the only one that may be given pendingThenState (renderFunction)
let pendingThenNode = null;
let rendering = false;
// THE OTHER SINK. A page is walked for its HTML or, for a navigation by data (docs/design/navigation-format.md), for the
// lines of an answer: `wire` is then the answer (createRequest), and null everywhere else. It is one walk - components,
// hooks, contexts, Suspense, what waits and is taken up again, errors, keys, attributes and URLs - and it parts where
// something is WRITTEN: a leaf and a host element (wireLeaf), a list (wireList), a template's holes (wireOps), a client
// component and its server children (wireComponent), and the flush (wireFlush). Everywhere a call of renderNode or
// renderDestructive writes exactly one node of the answer, `null` where nothing is drawn, as JSON, to the same `out`
let wire = null;
let level = 0; // the brackets open around what is being written, in its line
let keyed = null; // the element whose key is written already
let taking = false; // renderNode is asked by wireHost what an element holds, and draws nothing
let taken = null, takenFmt = null;
// a row of a list, asked for its template: 1 until something is written of it, then that template if it is one, whose
// name the row leaves out (wireList)
let row = 0;
let suspendedThenable = null;
const SUSPENSE_EX = Error("ssr-string suspense exception (implementation detail of use())");

function newSeg(last, embedded) {
  // (notes: the numbers of the boundaries and of the server children written here - "s" before these - which are in
  // the document if this segment is: see renderWaits)
  return { b: false, chunks: [], notes: [], lastText: last, embedded };
}
// ---- context, beside react-dom/server in one process.
// A context's value lives on the context object (_currentValue), which react-dom/server writes too - and it
// LEAVES its last task's providers written there between two slices of its work (ReactFizzServer performWork
// pops only when it is re-entered), remembering in a variable of its own what it left. So, with a page that
// react-dom/server is streaming in the same process:
//   - a context this walk has no provider for is not read from _currentValue, where another request's value may
//     be sitting, but from _currentValue2: the second field React keeps for renderers that are not the primary
//     one, which no renderer of a server writes and so still holds the default (the boot check asks);
//   - what this walk writes it takes back before it yields, to the value it FOUND at that moment, not to one it
//     saw in an earlier slice: react-dom/server finds what it left.
// CTX_DEPTH counts, on the context object and under a symbol nobody else has, the providers of this walk that are
// open for it.
const CTX_DEPTH = Symbol("borgo.ssr.providers");
// (a server component among the server children of a client component that was not rendered: what it reads may be that
// component's to give, so the client components are rendered after all - wireComponent)
// (bare: a render of a kept component is told of a context read with no provider of its own - keep-server.ts)
const readCtx = (c) => {
  if (wire !== null && wireGiven(c)) return wireAgain();
  if (c[CTX_DEPTH] > 0) return c._currentValue;
  if (req !== null && req.bare !== null) req.bare(c);
  return c._currentValue2;
};
// where the walk is now, for a component that is drawn apart from it and written here: the providers open around it
// (a list, never changed), what a tag is written as, whether markup made apart may stand here at all, and whether this
// is an answer to a navigation, where no markup may. Null while nothing is being rendered here
const around = () =>
  req === null ? null : { ctx: ctxTop, fmt, wire: req.wire !== null, plain: layer === 1 && inSlot === false && !waiting && !req.inHead && fmt.sel === null && fmt.un === null };
function switchTo(target) {
  while (ctxTop !== target) {
    const c = ctxTop.context;
    c._currentValue = ctxTop.parentValue;
    c[CTX_DEPTH]--;
    ctxTop = ctxTop.parent;
  }
}
// a task taken up again: its providers are opened from the outermost in, each over what is there NOW
function enterCtx(node) {
  if (node === null) return;
  enterCtx(node.parent);
  const c = node.context;
  node.parentValue = c._currentValue;
  c._currentValue = node.value;
  c[CTX_DEPTH] = (c[CTX_DEPTH] | 0) + 1;
}

// (texts side by side are written apart on every layer, as react-dom/server writes them: the browser reads each
// as the text it was. A client component inside a slot the browser builds - sl.b, boundaries.ts BUILT OR KEPT -
// stays where it stands; inside a kept slot it is drawn from the slot's heap)
function pushText(text) {
  if (text === "") return;
  out += lastText ? "<!-- -->" + esc(text) : esc(text);
  lastText = layer !== 1 || inSlot !== false;
}

// The browser draws the boundaries of one holder - the page, a slot, a StrictMode the server wrote - in the order
// of their numbers, each where its number says (boundary-runtime.js, put). So the place of boundary n in React's tree
// is known from n alone, whatever else the document holds and in whatever order its parts were written: a list of 64,
// whose first is the nodes of the slot itself, then the numbers up to 31; then, each a list of 32, the numbers up to
// 1,023; and last a list by how many digits of 32 a number has, whose lists are its digits. Few lists, for each is a
// level of React's tree, which React goes down by recursion. Sets treeId to that place
function intoHeap(n) {
  if (n < 1024) {
    setTree(holdId, holdOv, 64, n < 32 ? n : 31 + (n >> 5));
    if (n > 31) setTree(treeId, treeOverflow, 32, n & 31);
    return;
  }
  setTree(holdId, holdOv, 64, 63);
  let digits = 3, b = 1024;
  for (; b * 32 <= n; b *= 32) digits++;
  setTree(treeId, treeOverflow, 32, digits);
  for (; b >= 1; b /= 32) setTree(treeId, treeOverflow, 32, Math.floor(n / b) % 32);
}
function setTree(baseId, baseOverflow, total, index) {
  // pushTreeContext of ReactFizzTreeContext, without the object
  let baseLength = 31 - Math.clz32(baseId);
  let base = baseId & ~(1 << baseLength);
  const slot = index + 1;
  const length = 32 - Math.clz32(total) + baseLength;
  if (length > 30) {
    const overflowBits = baseLength - (baseLength % 5);
    const newOverflow = (base & ((1 << overflowBits) - 1)).toString(32);
    base >>= overflowBits;
    baseLength -= overflowBits;
    treeId = (1 << (32 - Math.clz32(total) + baseLength)) | (slot << baseLength) | base;
    treeOverflow = newOverflow + baseOverflow;
  } else {
    treeId = (1 << length) | (slot << baseLength) | base;
    treeOverflow = baseOverflow;
  }
}

// ---------------------------------------------------------------- hooks
function noop() {}
const RERENDER = Error("ssr-string: render-phase update (implementation detail)");
let tracked = null; // hook slots of the component being re-rendered for a render-phase update
let trackedIdx = 0;
let didSchedule = false;
function dispatchDuringRender() {
  // a state update while rendering (derived-state pattern): the component is
  // run again with tracked hooks, as Fizz's re-render loop does. The untracked
  // first pass allocates nothing per hook, so it cannot know which hook this is.
  if (rendering && tracked === null) throw RERENDER;
}
function trackedReducer(reducer, initialArg, init) {
  const i = trackedIdx++;
  let slot = tracked[i];
  if (slot === undefined) {
    const owner = tracked;
    slot = tracked[i] = { state: init !== undefined ? init(initialArg) : typeof initialArg === "function" && reducer === basicReducer ? initialArg() : initialArg, queue: [], dispatch: null };
    const sl = slot;
    slot.dispatch = (action) => {
      if (rendering && tracked === owner) {
        sl.queue.push(action);
        didSchedule = true;
      }
    };
  } else if (slot.queue.length > 0) {
    let st = slot.state;
    for (let k = 0; k < slot.queue.length; k++) st = reducer(st, slot.queue[k]);
    slot.queue.length = 0;
    slot.state = st;
  }
  return [slot.state, slot.dispatch];
}
const basicReducer = (state, action) => (typeof action === "function" ? action(state) : action);
function trackedMemo(create, deps) {
  const i = trackedIdx++;
  const slot = tracked[i];
  deps = deps === undefined ? null : deps;
  if (slot !== undefined && deps !== null && slot.deps !== null && deps.length === slot.deps.length) {
    let same = true;
    for (let k = 0; k < deps.length; k++) if (!Object.is(deps[k], slot.deps[k])) { same = false; break; }
    if (same) return slot.value;
  }
  const value = create();
  tracked[i] = { value, deps };
  return value;
}
function renderTracked(fn, props, ref) {
  const slots = [];
  let children;
  let n = 0;
  do {
    if (++n > 25) throw Error("Too many re-renders. React limits the number of renders to prevent an infinite loop.");
    tracked = slots;
    trackedIdx = 0;
    didSchedule = false;
    localId = 0;
    thenIdx = 0;
    rendering = true;
    try {
      children = fn(props, ref);
    } finally {
      tracked = null;
    }
  } while (didSchedule);
  return children;
}
function trackThenable(state, thenable, index) {
  const prev = state[index];
  if (prev === undefined) state.push(thenable);
  else if (prev !== thenable) {
    thenable.then(noop, noop);
    thenable = prev;
  }
  switch (thenable.status) {
    case "fulfilled":
      return thenable.value;
    case "rejected":
      throw thenable.reason;
    default:
      if (typeof thenable.status === "string") thenable.then(noop, noop);
      else {
        thenable.status = "pending";
        thenable.then(
          (v) => {
            if (thenable.status === "pending") {
              thenable.status = "fulfilled";
              thenable.value = v;
            }
          },
          (e) => {
            if (thenable.status === "pending") {
              thenable.status = "rejected";
              thenable.reason = e;
            }
          },
        );
      }
      switch (thenable.status) {
        case "fulfilled":
          return thenable.value;
        case "rejected":
          throw thenable.reason;
      }
      suspendedThenable = thenable;
      throw SUSPENSE_EX;
  }
}
function unwrapThenable(thenable) {
  const index = thenIdx++;
  if (thenState === null) thenState = [];
  return trackThenable(thenState, thenable, index);
}
const EMPTY_DEPS = [];
const NOT_PENDING = { pending: false, data: null, method: null, action: null };
function useStateImpl(initial) {
  if (tracked !== null) return trackedReducer(basicReducer, initial, undefined);
  return [typeof initial === "function" ? initial() : initial, dispatchDuringRender];
}
const Dispatcher = {
  readContext: readCtx,
  use(usable) {
    if (usable !== null && typeof usable === "object") {
      if (typeof usable.then === "function") return unwrapThenable(usable);
      if (usable.$$typeof === REACT_CONTEXT_TYPE) return readCtx(usable);
    }
    throw Error("An unsupported type was passed to use(): " + String(usable));
  },
  useContext: readCtx,
  useMemo: (create, deps) => (tracked !== null ? trackedMemo(create, deps) : create()),
  useReducer: (reducer, initialArg, init) => (tracked !== null ? trackedReducer(reducer, initialArg, init) : [init !== undefined ? init(initialArg) : initialArg, dispatchDuringRender]),
  useRef: (initialValue) => (tracked !== null ? trackedMemo(() => ({ current: initialValue }), EMPTY_DEPS) : { current: initialValue }),
  useState: useStateImpl,
  useInsertionEffect: noop,
  useLayoutEffect: noop,
  useCallback: (cb, deps) => (tracked !== null ? trackedMemo(() => cb, deps) : cb),
  useImperativeHandle: noop,
  useEffect: noop,
  useDebugValue: noop,
  useDeferredValue: (value, initialValue) => (initialValue !== undefined ? initialValue : value),
  useTransition: () => [false, unsupportedStartTransition],
  useId() {
    const id = treeId;
    const treePart = (id & ~(1 << (31 - Math.clz32(id)))).toString(32) + treeOverflow;
    const local = localId++;
    if (idScope !== null) return "_" + idScope + treePart + (local > 0 ? "H" + local.toString(32) : "") + "_";
    return "_" + req.idPrefix + "R_" + treePart + (local > 0 ? "H" + local.toString(32) : "") + "_";
  },
  useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
    if (getServerSnapshot === undefined)
      throw Error("Missing getServerSnapshot, which is required for server-rendered content. Will revert to client rendering.");
    return getServerSnapshot();
  },
  useOptimistic: (passthrough) => [passthrough, unsupportedSetOptimisticState],
  useActionState(action, initialState) {
    if (typeof action.$$FORM_ACTION === "function") unsupported("useActionState with a server action");
    const bound = action.bind(null, initialState);
    return [initialState, (payload) => { bound(payload); }, false];
  },
  useFormState(action, initialState) {
    return Dispatcher.useActionState(action, initialState);
  },
  useHostTransitionStatus: () => NOT_PENDING,
  useMemoCache(size) {
    const data = Array(size);
    for (let i = 0; i < size; i++) data[i] = REACT_MEMO_CACHE_SENTINEL;
    return data;
  },
  useCacheRefresh: () => unsupportedRefresh,
  useEffectEvent: () => throwOnUseEffectEventCall,
};
function unsupportedStartTransition() {
  throw Error("startTransition cannot be called during server rendering.");
}
function unsupportedSetOptimisticState() {
  throw Error("Cannot update optimistic state while rendering.");
}
function unsupportedRefresh() {
  throw Error("Cache cannot be refreshed during server rendering.");
}
function throwOnUseEffectEventCall() {
  throw Error("A function wrapped in useEffectEvent can't be called during rendering.");
}
// resource hints (preload, preinit, ...) change what Fizz writes in the head:
// a page that calls one goes to Fizz
const hint = () => unsupported("resource hint (react-dom preload/preinit/preconnect)");
function preloadHint(href, as, options) {
  // react-dom's preload(): images only (what an image component with priority calls); the rest goes to Fizz
  if (as !== "image" || !href) return hint();
  const r = req;
  let imageSrcSet, imageSizes, fetchPriority;
  if (options) {
    imageSrcSet = options.imageSrcSet;
    imageSizes = options.imageSizes;
    fetchPriority = options.fetchPriority;
  }
  const key = imageSrcSet ? imageSrcSet + "\n" + (imageSizes || "") : href;
  if (r.images.has(key)) return;
  r.images.add(key);
  const lp = Object.assign({ rel: "preload", href: imageSrcSet ? undefined : href, as }, options);
  let s = "<link";
  for (const k in lp) {
    if (!hasOwn.call(lp, k)) continue;
    const v = lp[k];
    if (v != null) s += attr(k, v);
  }
  const res = { s: s + "/>" };
  if (fetchPriority === "high") r.imgHigh.add(res);
  else {
    r.imgBulk.add(res);
    r.promotable.set(key, res);
  }
}
const HintDispatcher = { f: null, r: null, D: hint, C: hint, L: preloadHint, m: hint, X: hint, S: hint, M: hint };

// ---------------------------------------------------------------- tree walk
function renderNode(node) {
  // the suspension point: host elements and text cannot suspend themselves
  // (their children have their own renderNode), so they skip the try
  if (wire !== null && wireNode(node)) return;
  const t = typeof node;
  if (t === "string") {
    if (node !== "") {
      out += lastText ? "<!-- -->" + esc(node) : esc(node);
      lastText = layer !== 1 || inSlot !== false;
    }
    return;
  }
  if (t === "object" && node !== null && node.$$typeof === REACT_ELEMENT_TYPE && typeof node.type === "string") {
    if (DEV) path = { up: path, type: node.type };
    renderHost(node.type, node.props);
    if (DEV) path = path.up;
    return;
  }
  if (node == null || t === "boolean") return;
  let mark;
  if (t === "object" && node.$$typeof === REACT_ELEMENT_TYPE && typeof node.type === "function" && (mark = markOf(node.type)) !== 0 && mark !== 6) {
    // static segments cannot suspend themselves (their slots have their own renderNode)
    if (mark === 1) { out += node.props.html; lastText = false; }
    else if (mark === 2) runTemplate(node.props.t, node.props.h);
    else if (mark === 3) renderSlot(node.props.s);
    else if (mark === 4) renderRegion(node.props.c);
    else renderClient(node.props);
    return;
  }
  const pFmt = fmt, pCtx = ctxTop, pId = treeId, pOv = treeOverflow, pOut = out, pLen = seg.chunks.length, pNotes = seg.notes.length, pLast = lastText, pLevel = level, pPath = path;
  try {
    renderDestructive(node);
    return;
  } catch (x) {
    let thrown = x;
    let ts = null;
    if (x === SUSPENSE_EX) {
      thrown = suspendedThenable;
      suspendedThenable = null;
      ts = thenState;
    }
    thenState = null;
    pendingThenState = null;
    rendering = false;
    out = pOut;
    seg.chunks.length = pLen;
    seg.notes.length = pNotes;
    lastText = pLast;
    if (wire !== null) level = pLevel;
    if (thrown !== null && typeof thrown === "object" && typeof thrown.then === "function" && !(thrown instanceof Unsupported)) {
      spawn(thrown, ts);
      path = pPath;
      fmt = pFmt; treeId = pId; treeOverflow = pOv;
      switchTo(pCtx);
      return;
    }
    fmt = pFmt; treeId = pId; treeOverflow = pOv;
    switchTo(pCtx);
    throw thrown;
  }
}

function spawn(thenable, ts) {
  const child = newSeg(lastText, true);
  seg.chunks.push(out, child);
  out = "";
  lastText = false;
  // (nest: the elements open around it now, for a development server's layers.nest - see renderHost)
  const task = { node: curNode, seg: child, boundary: curBoundary, fmt, ctx: ctxTop, treeId, treeOverflow, ts, req, layer, idScope, inSlot, waiting, deep, holdId, holdOv, nest: req.nest === null ? null : req.nest.open(), wire, level, path: DEV ? around1() : null };
  if (curBoundary !== null) curBoundary.pending++;
  else req.pendingRoot++;
  req.pendingAll++;
  const r = req;
  const ping = () => pingTask(r, task);
  thenable.then(ping, ping);
}

function renderDestructive(node) {
  if (wire !== null && wireLeaf(node)) return;
  if (node == null) return;
  switch (typeof node) {
    case "string":
      pushText(node);
      return;
    case "number":
    case "bigint":
      pushText("" + node);
      return;
    case "object":
      break;
    default:
      return;
  }
  // what a suspended task is taken up from: the node being rendered when something threw, whatever kind it is
  // (React stashes task.node at every renderNodeDestructive). Set here and not only where a component is called:
  // a Consumer's function, an iterator or a lazy node can throw a promise too, and the task must not be retried
  // from a component that had already finished.
  curNode = node;
  const tt = node.$$typeof;
  if (tt === REACT_ELEMENT_TYPE) {
    const type = node.type;
    if (DEV) path = { up: path, type };
    if (typeof type === "string") renderHost(type, node.props);
    else renderComponent(node, type, node.props);
    if (DEV) path = path.up;
    return;
  }
  // React's own error, in react-dom/server's words: it throws on a portal too, so there is no page to hand back,
  // and a refusal would be remembered for the route
  if (tt === REACT_PORTAL_TYPE)
    throw Error("Portals are not currently supported by the server renderer. Render them conditionally so that they only appear on the client render.");
  if (tt === REACT_LAZY_TYPE) {
    curNode = node;
    renderDestructive(node._init(node._payload));
    return;
  }
  if (Array.isArray(node)) {
    renderArray(node);
    return;
  }
  const iter = node[Symbol.iterator];
  if (typeof iter === "function") {
    const it = iter.call(node);
    if (it) {
      const list = [];
      for (let step = it.next(); !step.done; step = it.next()) list.push(step.value);
      if (list.length > 0) renderArray(list);
      else if (wire !== null) wirePut("null");
      return;
    }
  }
  if (typeof node.then === "function") {
    curNode = node;
    // React: "clear any previous thenable state that was created by the parent component" (task.thenableState =
    // null). Both of them: the state of the component being rendered, and the state a retried task carries for
    // its first component - which, when the task is this promise, is not a component at all. Left in place it
    // was consumed by the first function component of the resolved value, whose use(p) then returned the value
    // of THIS promise.
    thenIdx = 0;
    thenState = null;
    pendingThenState = null;
    renderDestructive(unwrapThenable(node));
    return;
  }
  if (tt === REACT_CONTEXT_TYPE) {
    renderDestructive(readCtx(node));
    return;
  }
  // React's own error, in react-dom/server's words: it throws here too, so there is no page to hand back. As a
  // refusal, a visitor who sends an object where a page renders text (?q[x]=1) would take the route from the
  // renderer.
  const found = Object.prototype.toString.call(node);
  throw Error(
    "Objects are not valid as a React child (found: " +
      (found === "[object Object]" ? "object with keys {" + Object.keys(node).join(", ") + "}" : found) +
      "). If you meant to render a collection of children, use an array instead.",
  );
}

function renderArray(children) {
  if (wire !== null) return wireList(children);
  const pId = treeId, pOv = treeOverflow, n = children.length;
  for (let i = 0; i < n; i++) {
    setTree(pId, pOv, n, i);
    renderNode(children[i]);
  }
  treeId = pId;
  treeOverflow = pOv;
}

function renderFunction(node, fn, props, ref) {
  curNode = node;
  // What a retried task remembers of the promises its component had read is that component's: the node the task
  // is taken up from. When that node is not a function component - use() called in a Consumer's function or a
  // class's render suspended it - the first function component rendered after it is another one, and given that
  // state its use(p2) returned the value of the promise its parent had read.
  thenState = node === pendingThenNode ? pendingThenState : null;
  pendingThenState = null;
  pendingThenNode = null;
  localId = 0;
  thenIdx = 0;
  rendering = true;
  let children;
  try {
    children = fn(props, ref);
  } catch (x) {
    if (x !== RERENDER) throw x;
    children = renderTracked(fn, props, ref);
  }
  rendering = false;
  thenState = null;
  if (localId !== 0) {
    const pId = treeId, pOv = treeOverflow;
    setTree(pId, pOv, 1, 0);
    renderNode(children);
    treeId = pId;
    treeOverflow = pOv;
  } else renderDestructive(children);
}

const emptyContextObject = {};
const classUpdater = {
  isMounted: () => false,
  enqueueSetState() { if (rendering) unsupported("setState before mount"); },
  enqueueReplaceState() { if (rendering) unsupported("replaceState before mount"); },
  enqueueForceUpdate() {},
};
function renderClass(node, type, props) {
  curNode = node;
  let newProps = props;
  if ("ref" in props) {
    newProps = {};
    for (const k in props) if (k !== "ref") newProps[k] = props[k];
  }
  const defaults = type.defaultProps;
  if (defaults) {
    if (newProps === props) newProps = Object.assign({}, newProps, props);
    for (const k in defaults) if (newProps[k] === undefined) newProps[k] = defaults[k];
  }
  const contextType = type.contextType;
  const context = typeof contextType === "object" && contextType !== null ? readCtx(contextType) : emptyContextObject;
  rendering = true;
  const inst = new type(newProps, context);
  const initialState = inst.state !== undefined ? inst.state : null;
  inst.updater = classUpdater;
  inst.props = newProps;
  inst.state = initialState;
  inst.context = context;
  const gdsfp = type.getDerivedStateFromProps;
  if (typeof gdsfp === "function") {
    const partial = gdsfp(newProps, initialState);
    inst.state = partial == null ? initialState : Object.assign({}, initialState, partial);
  } else if (typeof inst.getSnapshotBeforeUpdate !== "function") {
    if (typeof inst.componentWillMount === "function" || typeof inst.UNSAFE_componentWillMount === "function") {
      const old = inst.state;
      if (typeof inst.componentWillMount === "function") inst.componentWillMount();
      if (typeof inst.UNSAFE_componentWillMount === "function") inst.UNSAFE_componentWillMount();
      if (old !== inst.state) unsupported("state assigned in componentWillMount");
    }
  }
  const children = inst.render();
  rendering = false;
  renderDestructive(children);
}

// ---- static segments (written by the build transform, src/transform.js) ----
// The marker components are ordinary function components for Fizz (they hand
// back the equivalent JSX), so a page that falls back still renders.
/** Build-time helpers for the transform: exactly the bytes this renderer writes. */
const compileHelpers = {
  tag(tag) { let i = TAGS.get(tag); if (i === undefined) i = tagInfo(tag); return i; },
  attr: (name, value) => attr(name, value),
  esc: (text) => escapeHtml(text),
  // the name an attribute is written under, "" when it is never written
  name(prop) {
    const e = ATTR.get(prop) ?? resolveAttr(prop);
    return e.k === A_SKIP ? "" : e.p.slice(1, -2);
  },
  // An attribute as a name and a text, for a template that is not HTML (navigation-templates.js): what `write` - a call
  // of attr - says by the same rules, with nothing escaped. One name with one value, or null where nothing is written.
  // The names of styles are kept escaped for the renders: these, which are not, go to a table of their own
  bare(write) {
    const escape = esc, names = styleNames;
    esc = String;
    styleNames = bareNames;
    let s;
    try { s = write(); } finally { esc = escape; styleNames = names; }
    const at = s.indexOf('="');
    return at === -1 ? null : [s.slice(1, at), s.slice(at + 2, -1)];
  },
};
const tStack = []; // format/tree saves of open template elements; a throw unwinds through renderNode's own restore
let tTop = 0;
function runTemplate(ops, h) {
  const base = tTop;
  try { if (wire === null) runOps(ops, h); else wireOps(ops, h); } finally { tTop = base; }
}
function runOps(ops, h) {
  for (let i = 0; i < ops.length; ) {
    switch (ops[i]) {
      case 0: out += ops[i + 1]; lastText = false; i += 2; break;
      case 1: out += ops[i + 1]; lastText = layer !== 1 || inSlot !== false; i += 2; break;
      case 2: out += lastText ? "<!-- -->" + ops[i + 1] : ops[i + 1]; lastText = layer !== 1 || inSlot !== false; i += 2; break;
      case 3: {
        const v = h[ops[i + 1]];
        const tv = typeof v;
        if (tv === "string" || tv === "number") {
          // a text hole: no tree context, no call
          if (v !== "") { out += lastText ? "<!-- -->" + esc("" + v) : esc("" + v); lastText = layer !== 1 || inSlot !== false; }
          i += 4;
          break;
        }
        if (v == null || tv === "boolean") { i += 4; break; }
        const b = treeId, o = treeOverflow, ci = ops[i + 2];
        if (ci >= 0) setTree(b, o, ops[i + 3], ci);
        renderNode(v);
        treeId = b; treeOverflow = o;
        i += 4;
        break;
      }
      case 4: { const v = h[ops[i + 2]]; if (v != null) out += attr(ops[i + 1], v); i += 3; break; }
      case 5: {
        tStack[tTop] = fmt; tStack[tTop + 1] = treeId; tStack[tTop + 2] = treeOverflow; tTop += 3;
        const f = ops[i + 1], ci = ops[i + 2];
        if (ci >= 0) setTree(treeId, treeOverflow, ops[i + 3], ci);
        const pFmt = fmt;
        fmt = f === F_NONE && pFmt.mode === 2 && (pFmt.scope & 24) === 0 ? pFmt : childFmt(pFmt, f, EMPTY_PROPS);
        i += 4;
        break;
      }
      case 7: { const v = h[ops[i + 2]]; if (v != null) out += v === "" ? ' href=""' : attr("href", v); i += 3; break; }
      case 6: tTop -= 3; fmt = tStack[tTop]; treeId = tStack[tTop + 1]; treeOverflow = tStack[tTop + 2]; tStack[tTop] = null; i += 1; break;
      default: throw Error("ssr-string: bad template op");
    }
  }
}
// ---- client boundaries (the document conventions of rsc-zero's browser runtime, b-core.ts / b-slots.tsx):
//   <!--~b<module>[.<export>][#<ordinal>][:<props>]--> client HTML [<!--~p<k>:<json>-->|<!--~e<k>-->]* <!--~/-->
//   a server node passed as a prop is "$s<k>" in the props and <!--~s<k>-->…<!--~/--> where the client component
//   put it; one it did not render follows the boundary as <!--~l<k>--><template>…</template>
// props: JSON, the characters that could end a comment or an attribute as \uXXXX, then " as `
const P_ESC = { "`": "\\u0060", "&": "\\u0026", "'": "\\u0027", "<": "\\u003c", ">": "\\u003e", "--": "-\\u002d", "\u2028": "\\u2028", "\u2029": "\\u2029" };
const P_NEEDS = /[`&'<>\u2028\u2029]|--/;
const P_ALL = /[`&'<>\u2028\u2029]|--/g;
const encJson = (json) => (P_NEEDS.test(json) ? json.replace(P_ALL, (c) => P_ESC[c]) : json).replaceAll('"', "`");
const P_SIMPLE = /^[\w .,:;\/@#()+=-]*$/;
const P_KEY = /^[\w-]+$/;
// the wire form of a prop name, kept: names come from the app's source, but a spread can carry names from data, so
// the table stops growing at P_KEYS (a name past it is written each time)
const pKey1 = new Map(), pKey2 = new Map();
const P_KEYS = 4096;
function quickProps(p) {
  // finite numbers, booleans, strings: the wire form without JSON.stringify; null = not that simple
  let s = "";
  for (const k in p) {
    if (!hasOwn.call(p, k)) continue;
    const v = p[k];
    let w;
    switch (typeof v) {
      case "number": if (!Number.isFinite(v)) return null; w = "" + v; break;
      case "boolean": w = v ? "true" : "false"; break;
      case "string": if (v.charCodeAt(0) === 36) return null; w = P_SIMPLE.test(v) && !v.includes("--") ? "`" + v + "`" : encJson(JSON.stringify(v)); break;
      default: return null;
    }
    let pre = (s === "" ? pKey1 : pKey2).get(k);
    if (pre === undefined) {
      if (!P_KEY.test(k) || k.includes("--")) return null;
      if (pKey1.size < P_KEYS && k.length <= NAME_KEPT) { pKey1.set(k, "`" + k + "`:"); pKey2.set(k, ",`" + k + "`:"); }
      pre = (s === "" ? "`" : ",`") + k + "`:";
    }
    s += pre + w;
  }
  return s;
}
function pureValue(v) {
  switch (typeof v) {
    case "string": return v.charCodeAt(0) !== 36;
    case "number": return Number.isFinite(v);
    case "boolean": return true;
    case "object": break;
    default: return false;
  }
  if (v === null) return true;
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) if (!pureValue(v[i])) return false; return true; }
  const pr = Object.getPrototypeOf(v);
  if (pr !== Object.prototype && pr !== null) return false;
  for (const k in v) if (hasOwn.call(v, k) && !pureValue(v[k])) return false;
  return true;
}
const isEl = (v) => v !== null && typeof v === "object" && v.$$typeof === REACT_ELEMENT_TYPE;
function plainTree(n) {
  if (n == null || typeof n !== "object") return typeof n !== "function";
  if (Array.isArray(n)) { for (let i = 0; i < n.length; i++) if (!plainTree(n[i])) return false; return true; }
  if (n.$$typeof !== REACT_ELEMENT_TYPE) return false;
  if (typeof n.type !== "string" && n.type !== REACT_FRAGMENT_TYPE) {
    // compiled host JSX is as plain as its child holes
    const mark = markOf(n.type);
    if (mark === 1) return true;
    if (mark !== 2) return false;
    const ops = n.props.t, h = n.props.h;
    for (let i = 0; i < ops.length; ) {
      const op = ops[i];
      if (op === 3) { if (!plainTree(h[ops[i + 1]])) return false; i += 4; }
      else i += op === 6 ? 1 : op === 5 ? 4 : op === 4 || op === 7 ? 3 : 2;
    }
    return true;
  }
  return plainTree(n.props.children);
}
// React.cache for the server layer: one result per request and arguments. (The normal `react` build exports a
// pass-through; the framework's server build points `cache` here, as rsc-zero does.) The request is the one being
// rendered; after an await it comes from AsyncLocalStorage, which is created only if cache() is ever used.
// Keys, as React's cache(): an argument that is an object or a function is its IDENTITY (a WeakMap), any other
// its value as a Map compares it (SameValueZero: NaN is NaN, 0 and -0 are one, undefined and null are two, 1 and
// "1" are two); f() and f(undefined) are two keys; a throw is remembered and thrown again. Nothing is serialised:
// two objects are never one key because they print alike (two users with private fields did, as JSON).
// Unlike React's: `this` is passed on, and is the first part of the key (React calls with null); and the store is
// one page render of this renderer - where react-dom/server renders, cache() calls through.
// A request that has ended (or was abandoned) holds no store: what a timer or a promise it left behind calls later
// is called afresh, and reads nothing of that request.
let als = null;
const hooks = typeof process !== "undefined" && process.getBuiltinModule ? process.getBuiltinModule("node:async_hooks") : null;
const inPlace = (fn, r) => fn(r);
const isRef = (v) => (typeof v === "object" && v !== null) || typeof v === "function";
function cacheStep(node, v) {
  let next;
  if (isRef(v)) {
    if (node.o === null) node.o = new WeakMap();
    next = node.o.get(v);
    if (next === undefined) node.o.set(v, (next = { s: 0, v: undefined, o: null, p: null }));
  } else {
    if (node.p === null) node.p = new Map();
    next = node.p.get(v);
    if (next === undefined) node.p.set(v, (next = { s: 0, v: undefined, o: null, p: null }));
  }
  return next;
}
function cache(fn) {
  if (als === null) {
    als = hooks ? new RequestStore() : false;
    // (a part of a page of react-dom's that goes on from this renderer's work is not of the request drawn here)
    drawnByReact.follow?.();
  }
  return function () {
    const rq = req !== null ? req : als ? als.here() : undefined;
    if (!rq || rq.dead) return fn.apply(this, arguments);
    let node = (rq.cache ??= new Map()).get(fn);
    if (node === undefined) rq.cache.set(fn, (node = { s: 0, v: undefined, o: null, p: null }));
    node = cacheStep(node, this);
    for (let i = 0; i < arguments.length; i++) node = cacheStep(node, arguments[i]);
    if (node.s === 1) return node.v;
    if (node.s === 2) throw node.v;
    try {
      const v = fn.apply(this, arguments);
      node.s = 1;
      node.v = v;
      return v;
    } catch (x) {
      node.s = 2;
      node.v = x;
      throw x;
    }
  };
}
// ---- for a server layer that is NOT this walk (rsc-zero's string JSX runtime writes server markup as strings and
// its own markers): the page arrives as finished HTML pieces (RawHtml) with client components between them.
//   ClientBound { t, p, u }  the component `t` with props `p` rendered in the client layer; `u` = its useId ordinal
//   ServerRegion { c }       server content inside a client component (a slot): back to the server layer
function RawHtml() { return null; }
function ServerRegion() { return null; }
function ClientBound() { return null; }
//   Placed { fmt, node }     what is drawn anew between two pieces of finished HTML, written as the elements those
//                            left open ask (keep-server.ts): `fmt` is what layers.hole was told where it stood
function Placed() { return null; }
// Which of the renderer's own element types a function is: 1 finished HTML (written RAW from props.html), 2 a
// template, 3 a slot, 4 a server region, 5 a client root; 0 for every other function. By IDENTITY, with the two
// functions of static-runtime.js that transformed modules create elements of, and never by a property of the
// function: a property can be inherited, and a polluted Object.prototype must not turn an app's component into
// something whose props.html is written unescaped.
function markOf(type) {
  return type === StaticHtml || type === RawHtml ? 1 : type === Template ? 2 : type === SlotOut ? 3 : type === ServerRegion ? 4 : type === ClientBound ? 5 : type === Placed ? 6 : 0;
}
function renderRegion(c) {
  const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow;
  lastText = false;
  layer = 1; idScope = null;
  try {
    renderNode(c);
  } finally {
    layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv;
  }
  lastText = false;
}
function renderClient(props) {
  const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow;
  lastText = false;
  layer = 2;
  if (props.u !== undefined) {
    idScope = props.u + "-";
    setTree(1, "", 1, 0);
  }
  try {
    renderNode(React.createElement(props.t, props.p));
  } finally {
    layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv;
  }
  lastText = false;
}
function SlotOut() { return null; }
// returns the wire form; o.v = what the client component receives on the server
function convProp(v, it, o) {
  switch (typeof v) {
    case "string": o.v = v; return v.charCodeAt(0) === 36 ? "$" + v : v;
    case "number": o.v = v; return Number.isFinite(v) ? v : "$N" + v;
    case "boolean": o.v = v; return v;
    case "undefined": o.v = v; return "$u";
    case "bigint": o.v = v; return "$n" + v;
    case "function": throw Error("A function cannot be passed from a server component to a client component");
    case "object": break;
    default: throw Error("Unsupported prop type " + typeof v);
  }
  if (v === null) { o.v = v; return v; }
  if (isEl(v) || (Array.isArray(v) && v.some(isEl))) {
    if (it === null) throw Error("An element inside a value that came from a promise is not supported");
    const sl = { k: req.n++, node: v, r: false };
    (it.slots ??= []).push(sl);
    o.v = React.createElement(SlotOut, { s: sl });
    return "$s" + sl.k;
  }
  if (typeof v.then === "function") {
    if (it === null) throw Error("A promise inside a promise value is not supported");
    const k = req.n++;
    (it.proms ??= []).push({ k, p: v });
    o.v = v;
    return "$p" + k;
  }
  if (v instanceof Date) { o.v = v; return "$D" + v.toISOString(); }
  if (Array.isArray(v)) {
    const w = new Array(v.length), l = new Array(v.length), x = { v: undefined };
    for (let i = 0; i < v.length; i++) { w[i] = convProp(v[i], it, x); l[i] = x.v; }
    o.v = l;
    return w;
  }
  const w = {}, l = {}, x = { v: undefined };
  for (const key in v) { if (!hasOwn.call(v, key)) continue; const y = v[key]; if (y === undefined) { l[key] = y; continue; } w[key] = convProp(y, it, x); l[key] = x.v; }
  o.v = l;
  return w;
}
const encValue = (v) => encJson(JSON.stringify(pureValue(v) ? v : convProp(v, null, { v: 0 })));
async function PromMarkers({ ps }) {
  let html = "";
  for (const { k, p } of ps) {
    try { html += "<!--~p" + k + ":" + encValue(await p) + "-->"; } catch { html += "<!--~e" + k + "-->"; }
  }
  return React.createElement(RawHtml, { html });
}
function renderBoundary(type, props, id) {
  if (req.plain) {
    // the framework writes its own marker around the component (borgo 1.x: <div data-borgo-island>) and hydrates that
    // element as a root: hydration markers on, and useId counted from the root as that hydrateRoot will count it
    const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow;
    // props.prefix: the identifierPrefix that root will be hydrated with (React's format: "_" + prefix + "R_" + tree + "_")
    layer = 2; idScope = typeof props.prefix === "string" && props.prefix !== "" ? props.prefix + "R_" : null; treeId = 1; treeOverflow = ""; lastText = false;
    try {
      renderNode(React.createElement(type, props));
    } finally {
      layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv;
    }
    lastText = false;
    return;
  }
  let it = null, json, local = props;
  const q = quickProps(props);
  if (q !== null) json = q === "" ? "" : ":{" + q + "}";
  else {
    it = { slots: null, proms: null };
    if (pureValue(props)) json = encJson(JSON.stringify(props));
    else {
      const w = {}, x = { v: undefined };
      local = {};
      for (const k in props) {
        if (!hasOwn.call(props, k)) continue;
        const v = props[k];
        if (v === undefined) { local[k] = v; continue; }
        if (pureValue(v)) w[k] = local[k] = v;
        else { w[k] = convProp(v, it, x); local[k] = x.v; }
      }
      json = encJson(JSON.stringify(w));
    }
    json = json === "{}" ? "" : ":" + json;
    // every server child is plain markup (host elements and text) and nothing else needs a reviver: the browser can take
    // its small path. (rsc-zero decides after rendering the children; we render them where the client component puts
    // them, so the decision is made on the element tree: a server COMPONENT among the children keeps "$s".)
    if (it.slots !== null && it.proms === null && !req.nav && !/`\$[^s]/.test(json) && it.slots.every((sl) => plainTree(sl.node))) json = json.replaceAll("`$s", "`$t");
  }
  // a boundary whose module may call useId gets an ordinal: both sides name its ids "_<ordinal>-<path inside>_"
  let u;
  if (req.usesId !== null && !req.nav && req.usesId(id)) u = req.n++;
  out += u === undefined ? "<!--~b" + id + json + "-->" : "<!--~b" + id + "#" + u + json + "-->";
  lastText = false;
  if (req.nav) {
    // navigation: the browser has the component's code; only marker, props and its server children travel
    if (it !== null && it.proms !== null) renderNode(React.createElement(PromMarkers, { ps: it.proms }));
    out += "<!--~/" + req.tk + "-->";
    if (it !== null && it.slots !== null)
      for (const sl of it.slots) { out += "<!--~l" + sl.k + "--><template>"; lastText = false; renderNode(sl.node); out += "</template>"; }
    lastText = false;
    return;
  }
  const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow;
  layer = 2;
  if (u !== undefined) {
    // the browser renders the boundary under a wrapper that called useId once (rsc-zero rt/ids.ts `Z`): one fork
    idScope = u + "-";
    setTree(1, "", 1, 0);
  }
  try {
    renderNode(React.createElement(type, local));
  } finally {
    layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv;
  }
  lastText = false;
  if (it !== null && it.proms !== null) renderNode(React.createElement(PromMarkers, { ps: it.proms }));
  out += "<!--~/" + req.tk + "-->";
  if (it !== null && it.slots !== null)
    for (const sl of it.slots)
      if (!sl.r) { sl.r = true; out += "<!--~l" + sl.k + "--><template>"; lastText = false; renderNode(sl.node); out += "</template>"; }
  lastText = false;
}
// the one child of the host element being written, where it has one child and no more
let allOf = null;
// EVERY COMMENT SAYS WHAT IT IS: its kind, its number and the render's token, the one that closes too. No number
// is left out for the browser to count on from the slot before, and no slot ends where its element does: a
// parser that ends the element early would end the slot with it, and every slot after it would be another's
// (security review, note 53, F-1; boundary-runtime.js, scan)
function renderSlot(sl) {
  if (req.wire !== null) return wireDrawn(sl);
  // server content inside a client component: back to the server layer; context provided by client ancestors stays
  // (r: it was drawn once, which a component that looks into it is told by - boundaries.ts. Whether it is in the
  // finished document is another question, and the notes of its segment answer it: renderWaits)
  sl.r = true;
  seg.notes.push("s" + sl.k);
  const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow, pIn = inSlot, pHold = holdId, pHoldOv = holdOv, pAll = allOf, pDeep = deep;
  deep = sl.in;
  allOf = null;
  out += "<!--~s" + sl.k + (sl.t || "") + "-->";
  lastText = false;
  // (layers.bound: a boundary inside these children is a child of this one in the browser's one tree, drawn by
  // the slot after the children themselves, in a heap of its own)
  holdId = pId; holdOv = pOv;
  // (inSlot 2: among children the browser builds as elements - the framework said so of this slot, `b`. 1: in a slot
  // that is kept, markup React places and never reads, a boundary is drawn by the slot from its heap, as ever)
  layer = 1; idScope = null; inSlot = sl.b === true ? 2 : 1;
  try {
    renderNode(sl.node);
  } finally {
    layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv; inSlot = pIn; holdId = pHold; holdOv = pHoldOv; allOf = pAll; deep = pDeep;
  }
  out += "<!--~/s" + sl.k + req.tk + "-->";
  lastText = false;
}
// A client boundary, hydrated in the browser where it stands (layers.bound; server.ts, BORGO_ENGINE=2). The
// framework is asked what crosses: it records the boundary and its props for the document's script, and answers
// with the ordinal it recorded them under and the props the component is given here - the same values the
// browser will read back, each server child a slot. Written: <!--~b<n>--> the component, in the client layer
// <!--~/-->; and at the end of the document each server child the component did not draw, <!--~l<k>--><template>
// (renderWaits). No props in a comment. In the browser every boundary of the page is a part of ONE React tree, a portal of one root hydrated
// under identifierPrefix "b" where its number puts it (intoHeap): useId counts from there on both sides,
// "_bR_<tree>_".
let boundSlots = null;
// whether a component's own function (or a class's render) is running: what reads an element then is the component
const inComponent = () => rendering;
const boundSlot = (node, guarded) => {
  // in: how many client components stand around it. g: sent only where the component draws it (the framework's <OnlyIfDrawn>). gone: the framework needs it no more
  const sl = { k: req.n++, node, r: false, gone: false, t: req.tk, g: guarded === true, d: "", in: deep };
  (boundSlots ??= []).push(sl);
  return [sl.k, React.createElement(SlotOut, { s: sl })];
};
function renderBound(type, r, slots) {
  out += "<!--~b" + r.n + req.tk + "-->";
  seg.notes.push(r.n);
  if (slots !== null) req.bounds.push({ n: r.n, type, slots, at: here(fmt) });
  // Among what waits it is not rendered: nothing of its markup would be seen - the browser draws a client component
  // that is shown later anew, always - and its own server children wait as it does
  if (waiting) {
    out += "<!--~/e" + r.n + req.tk + "-->";
    lastText = false;
    return;
  }
  // (where what it writes begins: see below)
  const from = out.length, into = seg, parts = seg.chunks.length;
  const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow;
  layer = 2; idScope = "bR_"; lastText = false;
  // (among the server children of another client component it is drawn where it stands, a child of the elements
  // around it: its place is the one it has here, as in one React tree)
  if (inSlot !== 2) intoHeap(r.n);
  try {
    const drawn = React.createElement(type, r.props);
    // HOW DEEP client components stand in one another is data's to say - a thread of replies - and this goes down by
    // recursion. So after every twenty the next is a task of its own, from the bottom of the stack (boundaries-react.ts, bound)
    if (++deep - base >= 20) {
      curNode = drawn;
      spawn(Promise.resolve(), null);
    } else renderNode(drawn);
  } finally {
    deep--;
    layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv;
  }
  // A COMPONENT THAT WROTE NOTHING OF ITS OWN SAYS SO (e for b in the comment that closes): no element and no
  // text, only comments of this render at most. In a table a browser's parser moves the elements between two
  // comments out and leaves the comments, and the runtime hydrates a pair it finds bare there only where this
  // says the server wrote it bare (boundary-runtime.js, scan). Not said where it cannot be read off in one piece
  const bare = seg === into && seg.chunks.length === parts && out.length - from < 4096 && out.slice(from).replace(/<!--~.*?-->/g, "").trim() === "";
  out += "<!--~/" + (bare ? "e" : "b") + r.n + req.tk + "-->";
  lastText = false;
}
// WHAT WAITS: what is rendered only for the browser to show later. Of two kinds - a server child its client component
// did not draw (~l), the fallback of a Suspense of the server's that is not shown (~f) - and rendered in ONE place,
// here, when the rest of the document is finished; written at its end, each in a template of its own. Three things
// are decided here and nowhere else (security review, note 54):
//   WHAT IS DRAWN IS WHAT THE FINISHED DOCUMENT HOLDS (R4-4). Every segment has the numbers of what it wrote (notes),
//   and the segments that are in the document say them: not what was rendered on the way and thrown away with a
//   Suspense that failed, an attempt that was abandoned, a fallback that was replaced. A record whose number is not
//   among them is not sent (layers.written);
//   A GUARD IN IT WRITES NOTHING (R4-3): `waiting` is true for all that is rendered here, a part taken up again too,
//   and nothing else sets it. <OnlyIfDrawn> asks it, and is neither rendered nor sent;
//   ITS ERROR IS ITS OWN (R4-5): it is a Suspense of its own to the renderer, and one that throws is told to the
//   page's onError and sent as a template that says it failed - the component that shows it gets an error then.
let waiting = false;
// how many client components stand around what is rendered now, and how many did where its task began
let deep = 0, base = 0;
// the place in the page a part rendered later is rendered in
const here = (f) => ({ fmt: f, ctx: ctxTop, treeId, treeOverflow, layer, idScope, inSlot, deep, holdId, holdOv, wire: null, level: 1, nest: req.nest === null ? null : [...req.nest.open(), "template"] });
function renderWait(r, says, node, at, inSlot, d, deep = at.deep) {
  // WHAT THEY ARE ELEMENTS OF (drawing.js): what their names say; where only components stand there, what those
  // drew; or else what the described elements around them are (`d`), or the place
  const guess = d || drawnIn(at.fmt);
  const named = drawingOf(node, guess);
  const is = named || guess, was = at.fmt.mode;
  const content = newSeg(false, false);
  const b = { b: true, status: B_PENDING, pending: 1, content, fallback: null, flushed: false, blocking: false, up: null, bn: false, rn: 0, nav: false, digest: undefined };
  const un = { kind: named };
  const wait = { b, says: says + r.tk, un, guess, text: "" };
  r.waits.push(wait);
  r.unread.push({ seg: content, wait });
  r.pendingAll++;
  runTask(r, { ...at, node, seg: content, boundary: b, fmt: { mode: is === "svg" ? 4 : is === "math" ? 5 : was === 4 || was === 5 ? 2 : was, sel: null, scope: at.fmt.scope, un }, ts: null, req: r, inSlot, deep, waiting: true });
}
// the numbers of what a segment holds, and the Suspenses in it whose fallback waits
function read(s, drawn, held) {
  for (const n of s.notes) drawn.add(n);
  for (const c of s.chunks) {
    if (typeof c === "string") continue;
    if (!c.b) read(c, drawn, held);
    else if (c.status === B_COMPLETED) {
      if (c.bn && c.at !== null && c.waits != null) held.push(c);
      read(c.content, drawn, held);
    } else read(c.fallback, drawn, held);
  }
}
// (called when nothing is pending; what it renders may be, and it is called again then)
function renderWaits(r) {
  if (r.wire !== null) return wireWaits(r);
  if (r.bound === null) return;
  if (r.waits.length === 0 && r.unread.length === 0) r.unread.push({ seg: r.root, wait: null });
  while (r.unread.length > 0 && r.pendingAll === 0 && r.fatal === null) {
    const unread = r.unread, bounds = r.bounds, held = [];
    r.unread = [];
    r.bounds = [];
    for (const { seg: s, wait } of unread) {
      if (wait !== null) {
        if (wait.b.status === B_ERRORED) continue;
        wait.text = flushSeg(s);
        wait.un.kind ||= drawnAs(wait.text, wait.guess) || wait.guess;
      }
      read(s, r.drawn, held);
    }
    for (const b of held) renderWait(r, "~f" + b.rn, b.waits, b.at, b.at.inSlot, "");
    for (const b of bounds) {
      if (!r.drawn.has(b.n)) continue;
      let sent = false;
      for (const sl of b.slots) {
        // (g: sent only where it is drawn)
        if (sl.gone || sl.g || r.drawn.has("s" + sl.k)) continue;
        sent = true;
        renderWait(r, "~l" + sl.k, sl.node, b.at, sl.b === true ? 2 : 1, sl.d, sl.in);
      }
      if (sent && r.undrawn !== null) r.undrawn(b.type);
    }
  }
}
function flushWaits(r) {
  if (r.written !== null) r.written((n) => r.drawn.has(n));
  let s = "";
  for (const { b, says, un, text } of r.waits) {
    const failed = b.status === B_ERRORED;
    // (a fallback that draws nothing is none; children that draw nothing are said all the same)
    if (text === "" && !failed && says[1] === "f") continue;
    const [open, close] = kept(says, failed ? "!" : un.kind);
    s += open + text + close;
  }
  return s;
}
const EMPTY_PROPS = {};
function renderComponent(node, type, props) {
  if (wire !== null && wireComponent(node, type, props)) return;
  if (inSlot && req.guard !== null && req.guard(type)) {
    if (!waiting) renderNode(props.children);
    return;
  }
  if (layer === 1 && req.hole !== null) {
    const mark = req.hole(type, props, fmt, curBoundary !== null, fmt.sel === null && fmt.un === null && !req.inHead);
    if (mark != null) {
      out += mark;
      lastText = false;
      return;
    }
  }
  if (layer === 1 && req.page !== null) {
    // (the page between its layouts: a holder in the browser's tree, as a StrictMode of the server is)
    const pn = req.page(type);
    if (pn !== undefined) {
      renderStrict(props, pn, "p");
      return;
    }
  }
  if (layer === 1 && req.bound !== null) {
    boundSlots = null;
    const r = req.bound(type, props, boundSlot, inSlot, inComponent, deep + 1);
    if (r != null) {
      // (r.own: a server child of this boundary may be registered later, while its component renders - when it
      // looks inside a child, boundaries.ts - and is then this boundary's, whatever is being collected by then)
      if (r.own !== undefined) {
        const mine = (boundSlots ??= []);
        r.own((node, guarded) => {
          const sl = { k: req.n++, node, r: false, gone: false, t: req.tk, g: guarded === true, d: "", in: deep };
          mine.push(sl);
          return [sl.k, React.createElement(SlotOut, { s: sl })];
        });
      }
      // (each Suspense around it holds one: it is in the browser's tree, and its fallback is sent)
      for (let b = curBoundary; b !== null && !b.bn; b = b.up) b.bn = true;
      renderBound(type, r, boundSlots);
      return;
    }
  }
  if (layer === 1 && req.ref !== null) {
    const id = req.ref(type);
    if (id !== undefined) {
      renderBoundary(type, props, id);
      return;
    }
  }
  if (typeof type === "function") {
    const mark = markOf(type);
    if (wire !== null && mark !== 0 && mark !== 3) {
      // (compiled JSX no template is known of: the JSX it was made from, which is what the function draws)
      if (mark > 2 || type === RawHtml) unsupported("raw");
      renderFunction(node, type, props, undefined);
      return;
    }
    if (mark === 1) {
      out += props.html;
      lastText = false;
      return;
    }
    if (mark === 2) {
      runTemplate(props.t, props.h);
      return;
    }
    if (mark === 3) {
      renderSlot(props.s);
      return;
    }
    if (mark === 4) {
      renderRegion(props.c);
      return;
    }
    if (mark === 5) {
      renderClient(props);
      return;
    }
    if (mark === 6) {
      const pFmt = fmt;
      fmt = props.fmt;
      try {
        renderNode(props.node);
      } finally {
        fmt = pFmt;
      }
      lastText = false;
      return;
    }
    if (type.prototype && type.prototype.isReactComponent) renderClass(node, type, props);
    else renderFunction(node, type, props, undefined);
    return;
  }
  switch (type) {
    case REACT_STRICT_MODE_TYPE:
      if (layer === 1 && req.place !== null) {
        renderStrict(props);
        return;
      }
    // falls through
    case REACT_FRAGMENT_TYPE:
    case REACT_PROFILER_TYPE:
    case REACT_LEGACY_HIDDEN_TYPE:
      renderDestructive(props.children);
      return;
    case REACT_SUSPENSE_TYPE:
      renderSuspense(props);
      return;
    case REACT_ACTIVITY_TYPE:
      if (wire !== null) renderNode(props.mode !== "hidden" ? props.children : null);
      else if (props.mode !== "hidden") {
        out += "<!--&-->";
        lastText = false;
        renderNode(props.children);
        out += "<!--/&-->";
        lastText = false;
      }
      return;
  }
  if (typeof type === "object" && type !== null) {
    switch (type.$$typeof) {
      case REACT_FORWARD_REF_TYPE: {
        let p = props;
        if ("ref" in props) {
          p = {};
          for (const k in props) if (k !== "ref") p[k] = props[k];
        }
        const ref = props.ref;
        renderFunction(node, type.render, p, ref !== undefined ? ref : null);
        return;
      }
      case REACT_MEMO_TYPE:
        renderComponent(node, type.type, props);
        return;
      case REACT_CONTEXT_TYPE: {
        const prev = type._currentValue;
        const value = props.value;
        type._currentValue = value;
        type[CTX_DEPTH] = (type[CTX_DEPTH] | 0) + 1;
        ctxTop = { parent: ctxTop, context: type, parentValue: prev, value };
        renderDestructive(props.children);
        // (a throw leaves through switchTo, in the catch of the renderNode around this element)
        type._currentValue = prev;
        type[CTX_DEPTH]--;
        ctxTop = ctxTop.parent;
        return;
      }
      case REACT_CONSUMER_TYPE:
        renderDestructive(props.children(readCtx(type._context)));
        return;
      case REACT_LAZY_TYPE: {
        curNode = node;
        const C = type._init(type._payload);
        if (typeof C === "string") renderHost(C, props);
        else renderComponent(node, C, props);
        return;
      }
    }
  }
  if (typeof type === "string") {
    renderHost(type, props);
    return;
  }
  // What is left is one of two things. A type react-dom/server renders and this walk does not (the rest of the
  // symbols of its renderElement): handed back. Or no component at all - undefined, null, a number, a boolean, an
  // object or a symbol React does not know, which data reaches through components[row.kind]: react-dom/server
  // throws on it, so it is React's error here too, in its words, and never a refusal a route would remember.
  if (type === REACT_SUSPENSE_LIST_TYPE || type === REACT_VIEW_TRANSITION_TYPE) unsupported("element type " + String(type));
  if (type === REACT_SCOPE_TYPE) throw Error("ReactDOMServer does not yet support scope components.");
  throw Error(
    "Element type is invalid: expected a string (for built-in components) or a class/function (for composite components) but got: " +
      ((type == null ? type : typeof type) + "."),
  );
}

// A StrictMode a server component wrote, on a page whose boundaries are one tree in the browser (layers.place):
// it is in that tree too, around the boundaries that stand in it - what React's development build does twice, it
// does twice there. It takes a number among the boundaries, which says where the browser draws it, and its two
// comments say what it holds: <!--~m<n>--> ... <!--~/-->
// (or the page's holder - boundaries.ts, PageHolder - by the number the layers gave it: <!--~p<n>-->)
function renderStrict(props, n = req.place(), x = "m") {
  const pId = treeId, pOv = treeOverflow, pHold = holdId, pHoldOv = holdOv;
  intoHeap(n);
  holdId = treeId; holdOv = treeOverflow;
  treeId = pId; treeOverflow = pOv;
  out += "<!--~" + x + n + req.tk + "-->";
  seg.notes.push(n);
  lastText = false;
  try {
    renderDestructive(props.children);
  } finally {
    holdId = pHold; holdOv = pHoldOv;
  }
  out += "<!--~/" + x + n + req.tk + "-->";
  lastText = false;
}

const B_PENDING = 0, B_COMPLETED = 1, B_ERRORED = 4;
function logError(error) {
  const d = req.onError(error, { componentStack: "" });
  return d != null && typeof d === "string" ? d : undefined;
}
// ...and what React's development build writes with it: the message, and the two stacks, of the error and of the
// components. A component's place in its file is said where the error's own stack passed through it, which is the one
// that threw. React finds the others' by calling each of them once more, outside a render: not done here
function frame(type, stack) {
  if (typeof type === "object" && type !== null) type = type.$$typeof === REACT_MEMO_TYPE ? type.type : type.$$typeof === REACT_FORWARD_REF_TYPE ? type.render : type.$$typeof === REACT_LAZY_TYPE ? "Lazy" : "";
  const name = typeof type === "string" ? type : typeof type === "function" ? type.displayName || type.name : type === REACT_SUSPENSE_TYPE ? "Suspense" : "";
  if (!name) return "";
  const line = typeof type === "function" && typeof stack === "string" ? stack.split("\n").find((one) => one.startsWith("    at " + name + " (")) : undefined;
  return "\n" + (line || "    at " + name + " (<anonymous>)");
}
const SWITCHED = "Switched to client rendering because the server rendering errored:\n\n";
function blame(error, at) {
  const real = error instanceof Error;
  let message, components = "";
  try {
    message = real ? String(error.message) : typeof error === "object" && error !== null ? (Array.isArray(error) ? "[...]" : "{" + Object.keys(error).join(", ") + "}") : String(error);
    for (; at !== null; at = at.up) components += frame(at.type, real ? error.stack : null);
  } catch { message ??= "an error that cannot be read"; }
  return { msg: SWITCHED + message, stck: real ? SWITCHED + String(error.stack) : "", cstck: components };
}
function renderSuspense(props) {
  const pPath = path, pSeg = seg, pFmt = fmt, pCtx = ctxTop, pId = treeId, pOv = treeOverflow, pBoundary = curBoundary, pHold = holdId, pHoldOv = holdOv, pLevel = level;
  // A Suspense a server component wrote, on a page whose boundaries are one tree in the browser (layers.place):
  // it is in that tree too when a boundary stands in it, so that a client component under it that waits later
  // shows this fallback and hides this content, as React does - and when it stands among nodes React is told of
  // (the server children of a client component, `within`; what another such Suspense holds), where React would
  // take its comments for a Suspense of its own. It takes a number among the boundaries (rn), and what it holds
  // is a slot of that tree (sk). What says so in the document is written when the Suspense is, once it is known
  // whether a boundary stands in it (flushBoundary): any other is written as it always was
  const rn = layer === 1 && req.place !== null && !req.nav ? req.place() : 0;
  const b = { b: true, status: B_PENDING, pending: 0, content: null, fallback: null, id: -1, digest: undefined, mode: pFmt.mode, flushed: false, blocking: false, req: null, nav: req.nav, up: pBoundary, bn: false, rn, sk: 0, rt: req.tk, mk: false, within: inSlot, waits: props.fallback, why: null, at: null, among: (pFmt.scope & 4) !== 0 };
  if (wire !== null) { wireOpen(1); row = 0; }
  if (rn !== 0) b.at = here(scoped(pFmt, pFmt.scope | 12));
  const content = newSeg(false, false);
  pSeg.chunks.push(out, b);
  seg = content;
  out = "";
  if (rn !== 0) {
    // the place of that slot in the browser's tree: item rn of the heap around
    intoHeap(rn);
    holdId = treeId; holdOv = treeOverflow;
    treeId = pId; treeOverflow = pOv;
    b.sk = req.n++;
  }
  lastText = false;
  curBoundary = b;
  fmt = scoped(pFmt, pFmt.scope | 16);
  let errored = false;
  try {
    renderNode(props.children);
    content.chunks.push(out);
  } catch (x) {
    const at = path;
    path = pPath;
    seg = pSeg; curBoundary = pBoundary; fmt = pFmt; treeId = pId; treeOverflow = pOv; holdId = pHold; holdOv = pHoldOv;
    switchTo(pCtx);
    thenState = null; pendingThenState = null; rendering = false;
    if (wire !== null) level = pLevel + 1;
    if (x instanceof Unsupported) throw x;
    if (isOverflow(x)) unsupported(TOO_DEEP); // the first walk: the page can still be handed back
    b.status = B_ERRORED;
    out = "";
    b.digest = logError(x);
    if (DEV) b.why = blame(x, at);
    errored = true;
  }
  b.content = content;
  seg = pSeg; curBoundary = pBoundary; fmt = pFmt; treeId = pId; treeOverflow = pOv; holdId = pHold; holdOv = pHoldOv;
  out = "";
  lastText = false;
  if (!errored && b.pending === 0) {
    // (the fallback of one that holds a boundary is sent all the same, for the browser to show later: renderWaits)
    b.status = B_COMPLETED;
    if (wire !== null) level = pLevel;
    return;
  }
  // a pending boundary outside every host element could still render the
  // document preamble: Fizz holds the shell until it settles, so do we
  // (a navigation fragment waits for everything and carries no boundary markers: the browser creates, it does not hydrate)
  // (and in an answer what stands in for one thing does not wait for another: section 3)
  if (!errored && (pFmt.mode < 2 || req.nav || (wire !== null && b.among))) {
    b.blocking = true;
    req.blockers++;
  }
  const fb = newSeg(false, false);
  seg = fb;
  fmt = scoped(pFmt, pFmt.scope | 12);
  if (DEV) path = { up: pPath, type: "Suspense Fallback" };
  renderNode(props.fallback);
  path = pPath;
  fb.chunks.push(out);
  b.fallback = fb;
  if (wire !== null) level = pLevel;
  seg = pSeg; fmt = pFmt;
  out = "";
  lastText = false;
}

// A part of an answer that somebody else draws, and sends later (keep-server.ts, live): what stands in for it is written
// here as a Suspense's is, and `told` hears its number, or 0 where nothing can come after it
function Left() { return null; }
function renderLeft(props) {
  const pSeg = seg, pFmt = fmt, pLevel = level, stands = newSeg(false, false);
  wireOpen(1);
  pSeg.chunks.push(out, { b: true, status: B_PENDING, content: null, fallback: stands, told: props.told, among: (pFmt.scope & 4) !== 0 });
  seg = stands; fmt = scoped(pFmt, pFmt.scope | 12); out = ""; lastText = false; row = 0;
  renderNode(props.fallback);
  stands.chunks.push(out);
  seg = pSeg; fmt = pFmt; out = ""; lastText = false; level = pLevel;
  return true;
}

// ---------------------------------------------------------------- host elements
function innerHTMLOf(inner, children) {
  if (children != null) throw Error("Can only set one of `children` or `props.dangerouslySetInnerHTML`.");
  if (typeof inner !== "object" || !("__html" in inner))
    throw Error(
      "`props.dangerouslySetInnerHTML` must be in the form `{__html: ...}`. Please visit https://react.dev/link/dangerously-set-inner-html for more information.",
    );
  const html = inner.__html;
  return html !== null && html !== undefined ? "" + html : "";
}
function flattenOptionChildren(children) {
  let content = "";
  React.Children.forEach(children, (child) => {
    if (child != null) content += child;
  });
  return content;
}
const SCRIPT_RE = /(<\/|<)(s)(cript)/gi;
const scriptReplacer = (m, prefix, s, suffix) => "" + prefix + (s === "s" ? "\\u0073" : "\\u0053") + suffix;
const STYLE_RE = /(<\/|<)(s)(tyle)/gi;
const styleReplacer = (m, prefix, s, suffix) => "" + prefix + (s === "s" ? "\\73 " : "\\53 ") + suffix;

function imgPreload(props) {
  if (req.layered && !req.plain) return; // layered documents with their own conventions: the server layer writes its own head
  const src = props.src, srcSet = props.srcSet;
  if (
    props.loading === "lazy" || (!src && !srcSet) || (typeof src !== "string" && src != null) ||
    (typeof srcSet !== "string" && srcSet != null) || props.fetchPriority === "low" || fmt.scope & 3
  )
    return;
  const isData = (s) => typeof s === "string" && s[4] === ":" && (s[0] === "d" || s[0] === "D") && (s[1] === "a" || s[1] === "A") && (s[2] === "t" || s[2] === "T") && (s[3] === "a" || s[3] === "A");
  if (isData(src) || isData(srcSet)) return;
  const sizes = typeof props.sizes === "string" ? props.sizes : undefined;
  const key = srcSet ? srcSet + "\n" + (sizes || "") : src;
  const r = req;
  const existing = r.promotable.get(key);
  if (existing) {
    if (props.fetchPriority === "high" || r.imgHigh.size < 10) {
      r.promotable.delete(key);
      r.imgHigh.add(existing);
    }
    return;
  }
  if (r.images.has(key)) return;
  r.images.add(key);
  const input = props.crossOrigin;
  const crossOrigin = typeof input === "string" ? (input === "use-credentials" ? input : "") : undefined;
  const lp = { rel: "preload", as: "image", href: srcSet ? undefined : src, imageSrcSet: srcSet, imageSizes: sizes, crossOrigin, integrity: props.integrity, type: props.type, fetchPriority: props.fetchPriority, referrerPolicy: props.referrerPolicy };
  let s = "<link";
  for (const k in lp) {
    if (!hasOwn.call(lp, k)) continue;
    const v = lp[k];
    if (v != null) s += attr(k, v);
  }
  const res = { s: s + "/>" };
  if (props.fetchPriority === "high" || r.imgHigh.size < 10) r.imgHigh.add(res);
  else {
    r.imgBulk.add(res);
    r.promotable.set(key, res);
  }
}

// (layers.nest, a development server's: told of every element as it opens and when what it holds is written -
// nesting.ts. A production render has none, and comes here for nothing but the one comparison)
function renderHost(type, props) {
  if (req.nest === null) return writeHost(type, props);
  req.nest(type, props, true);
  try {
    writeHost(type, props);
  } finally {
    req.nest(type, props, false);
  }
}
function writeHost(type, props) {
  if (waiting) {
    const as = bare(type, props);
    // MARKUP THE APP WROTE IS IN NO TEMPLATE (R4-7): the browser is given the element and what it says, and React makes
    // it where it is shown - parsed there, as anywhere React makes one (drawing.js, bare)
    if (as === 1) {
      for (let b = curBoundary; b !== null && !b.bn; b = b.up) b.bn = true;
      return renderBound(type, { n: req.raw(type, props) }, null);
    }
    props = as;
  }
  let info = TAGS.get(type);
  if (info === undefined) info = tagInfo(type);
  if (info.kind !== T_GENERIC) {
    renderSpecial(info, type, props);
    return;
  }
  // the hot path, kept small so the JIT's top tier takes it
  let children = null;
  let inner = null;
  let s = info.open;
  for (const key in props) {
    if (!hasOwn.call(props, key)) continue;
    const v = props[key];
    if (v == null) continue;
    if (key === "children") children = v;
    else if (key === "className") {
      if (typeof v === "string") s += ' class="' + esc(v) + '"';
      else s += attr(key, v);
    } else if (key === "dangerouslySetInnerHTML") inner = v;
    else s += attr(key, v);
  }
  if (inner !== null) s += ">" + innerHTMLOf(inner, children);
  else if (typeof children === "string") {
    out += s + ">" + esc(children) + info.close;
    lastText = false;
    return;
  } else s += ">";
  out += s;
  if (children !== null) {
    lastText = false;
    const pFmt = fmt;
    const f = info.f;
    fmt = f === F_NONE && pFmt.mode === 2 && (pFmt.scope & 24) === 0 ? pFmt : childFmt(pFmt, f, props);
    // (what the element holds, all of it)
    const pAll = allOf;
    allOf = children;
    renderNode(children);
    allOf = pAll;
    fmt = pFmt;
  }
  out += info.close;
  lastText = false;
}
function renderSpecial(info, type, props) {
  let children = null;
  let inner = null;
  let s = info.open;
  switch (info.kind) {
    case T_GENERIC:
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else s += attr(key, v);
      }
      s += ">";
      break;
    case T_VOID:
    case T_IMG:
      if (info.kind === T_IMG) imgPreload(props);
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children" || key === "dangerouslySetInnerHTML")
          throw Error(type + " is a self-closing tag and must neither have `children` nor use `dangerouslySetInnerHTML`.");
        s += attr(key, v);
      }
      out += s + "/>";
      lastText = false;
      return;
    case T_A:
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else if (key === "href" && v === "") s += ' href=""';
        else s += attr(key, v);
      }
      s += ">";
      break;
    case T_SELECT:
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else if (key !== "defaultValue" && key !== "value") s += attr(key, v);
      }
      s += ">";
      if (inner !== null) s += innerHTMLOf(inner, children);
      out += s;
      lastText = false;
      if (children !== null) {
        const pFmt = fmt;
        fmt = childFmt(pFmt, F_SELECT, props);
        renderNode(children);
        fmt = pFmt;
      }
      out += "</select>";
      lastText = false;
      return;
    case T_OPTION: {
      let value = null, selected = null;
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "selected") selected = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else {
          if (key === "value") value = v;
          s += attr(key, v);
        }
      }
      const sel = fmt.sel;
      if (sel != null) {
        const str = value !== null ? "" + value : flattenOptionChildren(children);
        if (Array.isArray(sel)) {
          for (let i = 0; i < sel.length; i++)
            if ("" + sel[i] === str) {
              s += ' selected=""';
              break;
            }
        } else if ("" + sel === str) s += ' selected=""';
      } else if (selected) s += ' selected=""';
      s += ">";
      if (inner !== null) s += innerHTMLOf(inner, children);
      out += s;
      lastText = false;
      if (children !== null) {
        const pFmt = fmt;
        fmt = childFmt(pFmt, F_NONE, props);
        renderNode(children);
        fmt = pFmt;
      }
      out += "</option>";
      lastText = false;
      return;
    }
    case T_TEXTAREA: {
      let value = null, defaultValue = null;
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "value") value = v;
        else if (key === "defaultValue") defaultValue = v;
        else if (key === "dangerouslySetInnerHTML") throw Error("`dangerouslySetInnerHTML` does not make sense on <textarea>.");
        else s += attr(key, v);
      }
      if (value === null && defaultValue !== null) value = defaultValue;
      s += ">";
      if (children != null) {
        if (value != null) throw Error("If you supply `defaultValue` on a <textarea>, do not pass children.");
        if (Array.isArray(children) && children.length > 1) throw Error("<textarea> can only have at most one child.");
        value = "" + children;
      }
      if (typeof value === "string" && value[0] === "\n") s += "\n";
      if (value !== null) s += esc("" + value);
      out += s + "</textarea>";
      lastText = false;
      return;
    }
    case T_INPUT: {
      let name = null, formAction = null, formEncType = null, formMethod = null, formTarget = null, value = null,
        defaultValue = null, checked = null, defaultChecked = null;
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        switch (key) {
          case "children":
          case "dangerouslySetInnerHTML":
            throw Error("input is a self-closing tag and must neither have `children` nor use `dangerouslySetInnerHTML`.");
          case "name": name = v; break;
          case "formAction": formAction = v; break;
          case "formEncType": formEncType = v; break;
          case "formMethod": formMethod = v; break;
          case "formTarget": formTarget = v; break;
          case "defaultChecked": defaultChecked = v; break;
          case "defaultValue": defaultValue = v; break;
          case "checked": checked = v; break;
          case "value": value = v; break;
          default: s += attr(key, v);
        }
      }
      if (typeof formAction === "function") unsupported("function formAction");
      if (name != null) s += attr("name", name);
      if (formAction != null) s += attr("formAction", formAction);
      if (formEncType != null) s += attr("formEncType", formEncType);
      if (formMethod != null) s += attr("formMethod", formMethod);
      if (formTarget != null) s += attr("formTarget", formTarget);
      if (checked !== null) {
        if (checked && typeof checked !== "function" && typeof checked !== "symbol") s += ' checked=""';
      } else if (defaultChecked !== null) {
        if (defaultChecked && typeof defaultChecked !== "function" && typeof defaultChecked !== "symbol") s += ' checked=""';
      }
      if (value !== null) s += attr("value", value);
      else if (defaultValue !== null) s += attr("value", defaultValue);
      out += s + "/>";
      lastText = false;
      return;
    }
    case T_BUTTON: {
      let name = null, formAction = null, formEncType = null, formMethod = null, formTarget = null;
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        switch (key) {
          case "children": children = v; break;
          case "dangerouslySetInnerHTML": inner = v; break;
          case "name": name = v; break;
          case "formAction": formAction = v; break;
          case "formEncType": formEncType = v; break;
          case "formMethod": formMethod = v; break;
          case "formTarget": formTarget = v; break;
          default: s += attr(key, v);
        }
      }
      if (typeof formAction === "function") unsupported("function formAction");
      if (name != null) s += attr("name", name);
      if (formAction != null) s += attr("formAction", formAction);
      if (formEncType != null) s += attr("formEncType", formEncType);
      if (formMethod != null) s += attr("formMethod", formMethod);
      if (formTarget != null) s += attr("formTarget", formTarget);
      s += ">";
      break;
    }
    case T_FORM: {
      let action = null, encType = null, method = null, target = null;
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        switch (key) {
          case "children": children = v; break;
          case "dangerouslySetInnerHTML": inner = v; break;
          case "action": action = v; break;
          case "encType": encType = v; break;
          case "method": method = v; break;
          case "target": target = v; break;
          default: s += attr(key, v);
        }
      }
      if (typeof action === "function") unsupported("function form action");
      if (action != null) s += attr("action", action);
      if (encType != null) s += attr("encType", encType);
      if (method != null) s += attr("method", method);
      if (target != null) s += attr("target", target);
      s += ">";
      break;
    }
    case T_MENUITEM:
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children" || key === "dangerouslySetInnerHTML")
          throw Error("menuitems cannot have `children` nor `dangerouslySetInnerHTML`.");
        s += attr(key, v);
      }
      out += s + "></menuitem>";
      lastText = false;
      return;
    case T_OBJECT:
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else if (key === "data") {
          const u = sanitizeURL("" + v);
          if (u !== "") s += ' data="' + esc(u) + '"';
        } else s += attr(key, v);
      }
      s += ">";
      break;
    case T_TITLE: {
      if ((layer !== 1 || inSlot === 2) && !req.inHead && !(fmt.mode === 4 || fmt.scope & 1 || props.itemProp != null)) unsupported("hoisted <title>");
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else s += attr(key, v);
      }
      s += ">";
      const child = Array.isArray(children) ? (children.length < 2 ? children[0] : null) : children;
      if (typeof child !== "function" && typeof child !== "symbol" && child !== null && child !== undefined) s += esc("" + child);
      if (inner !== null) s += innerHTMLOf(inner, children);
      out += s + "</title>";
      lastText = false;
      return;
    }
    case T_LINK: {
      const rel = props.rel, href = props.href;
      if ((layer !== 1 || inSlot === 2) && !req.inHead && !(fmt.mode === 4 || fmt.scope & 1 || props.itemProp != null || typeof rel !== "string" || typeof href !== "string" || href === ""))
        unsupported("hoistable <link>");
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children" || key === "dangerouslySetInnerHTML")
          throw Error("link is a self-closing tag and must neither have `children` nor use `dangerouslySetInnerHTML`.");
        s += attr(key, v);
      }
      out += s + "/>";
      lastText = false;
      return;
    }
    case T_SCRIPT: {
      const a = props.async;
 if ((layer !== 1 || inSlot === 2) && !req.inHead && !(typeof props.src !== "string" || !props.src || !a || typeof a === "function" || typeof a === "symbol" || props.onLoad || props.onError || fmt.mode === 4 || fmt.scope & 1 || props.itemProp != null))
        unsupported("hoistable async <script>");
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else s += attr(key, v);
      }
      s += ">";
      if (inner !== null) s += innerHTMLOf(inner, children);
      // (a text no parser of SVG takes for one: as raw HTML is)
      if (typeof children === "string") s += children.replace(SCRIPT_RE, scriptReplacer);
      out += s + "</script>";
      lastText = false;
      return;
    }
    case T_STYLE: {
      const precedence = props.precedence, href = props.href;
      if ((layer !== 1 || inSlot === 2) && !req.inHead && !(fmt.mode === 4 || fmt.scope & 1 || props.itemProp != null || typeof precedence !== "string" || typeof href !== "string" || href === ""))
        unsupported("hoistable <style>");
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else s += attr(key, v);
      }
      s += ">";
      const child = Array.isArray(children) ? (children.length < 2 ? children[0] : null) : children;
      if (typeof child !== "function" && typeof child !== "symbol" && child !== null && child !== undefined)
        s += ("" + child).replace(STYLE_RE, styleReplacer);
      if (inner !== null) s += innerHTMLOf(inner, children);
      out += s + "</style>";
      lastText = false;
      return;
    }
    case T_META:
      if ((layer !== 1 || inSlot === 2) && !req.inHead && !(fmt.mode === 4 || fmt.scope & 1 || props.itemProp != null)) unsupported("hoisted <meta>");
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children" || key === "dangerouslySetInnerHTML")
          throw Error("meta is a self-closing tag and must neither have `children` nor use `dangerouslySetInnerHTML`.");
        s += attr(key, v);
      }
      out += s + "/>";
      lastText = false;
      return;
    case T_PRE:
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else s += attr(key, v);
      }
      s += ">";
      if (inner !== null) {
        const html = innerHTMLOf(inner, children);
        if (typeof inner.__html === "string" && html.length > 0 && html[0] === "\n") s += "\n";
        s += html;
        inner = null;
      }
      if (typeof children === "string" && children[0] === "\n") s += "\n";
      break;
    case T_DOC:
      // the server layer writes the document itself; a client component cannot (React would hoist and reorder)
      // a classic (all-client) document is accepted on request: head content stays in place, nothing may hoist later
      if (layer !== 1) {
        if (!req.doc) unsupported("<" + type + "> document element");
        req.inHead = type === "head";
      }
      if (type === "html") s = "<!DOCTYPE html>" + s;
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else s += attr(key, v);
      }
      s += ">";
      break;
    case T_CUSTOM:
      for (const key in props) {
        if (!hasOwn.call(props, key)) continue;
        const v = props[key];
        if (v == null) continue;
        if (key === "children") children = v;
        else if (key === "dangerouslySetInnerHTML") inner = v;
        else s += customAttr(key, v);
      }
      s += ">";
      if (inner !== null) s += innerHTMLOf(inner, children);
      out += s;
      lastText = false;
      if (children !== null) {
        const pFmt = fmt;
        fmt = childFmt(pFmt, F_NONE, props);
        renderNode(children);
        fmt = pFmt;
      }
      out += info.close;
      lastText = false;
      return;
  }
  // shared tail of the elements that take children
  if (inner !== null) s += innerHTMLOf(inner, children);
  if (typeof children === "string") {
    out += s + esc(children) + info.close;
    lastText = false;
    return;
  }
  out += s;
  if (children !== null) {
    lastText = false;
    const pFmt = fmt;
    const f = info.f;
    fmt = f === F_NONE && pFmt.mode === 2 && (pFmt.scope & 24) === 0 ? pFmt : childFmt(pFmt, f, props);
    // (what the element holds, all of it)
    const pAll = allOf;
    allOf = children;
    renderNode(children);
    allOf = pAll;
    fmt = pFmt;
  }
  out += info.close;
  lastText = false;
}

// ---------------------------------------------------------------- the lines of a navigation by data (`wire`, above)
// (section numbers are those of docs/design/navigation-format.md)
// options.wire: { token, build, route, header, find, file, bound, guard, segment, own, rendered, facts }
//   find(html | ops)   the template a compiled element is an instance of (navigation-writer.ts), or undefined
//   file               the ids in the file of the route: any other template travels, before the line that draws it
//   bound              boundaries.ts, navigationLayers: what crosses to a client component, or null for any other
//   guard, segment     <OnlyIfDrawn>; the component that says where a layout or the page begins
//   own                the contexts of borgo's own, which no component of an app provides
//   needed()           told that they must be
//   rendered           the client components are rendered here too: see wireComponent
//   facts              told of what the caller must know: { csrf }
//   complete           the answer is one text, and holds nothing that is still to come: a part of a kept one
//   rows(line)         where the app has islands: what is said of them before the line that draws them, a line for each
function wireAnswer(o) {
  return { ...o, stop: noop, again: false, nodes: 0, waits: 0, lines: 0, sent: new Set(), failed: [] };
}
// (kept too: a component may catch what a hook throws)
function wireAgain() {
  wire.again = true;
  wire.needed();
  unsupported("rendered");
}
function wireRetire(w) {
  w.sent.clear();
  w.failed.length = 0;
}
// (a parser drops a NUL from a text, and puts U+FFFD for it in a drawing, a formula, a <textarea>)
const nulIn = (mode) => (mode === 4 || mode === 5 ? "\uFFFD" : "");
const wireGiven = (c) => inSlot && !wire.rendered && !waiting && !wire.own.has(c);
// (at the head of renderNode)
function wireNode(node) {
  if (!taking) return wireLeaf(node);
  taking = false; taken = node; takenFmt = fmt;
  return true;
}
function wirePut(text) {
  row = 0;
  if (++wire.nodes > LIMITS.nodes) unsupported("limit");
  out += text;
}
// (counted on the way down, and so before anything goes deeper: section 3)
function wireOpen(n) {
  if ((level += n) > LIMITS.depth) unsupported("limit");
}
// What is written at once and holds no component of its own to call. False: an element the walk goes into, or what
// only the walk can say
function wireLeaf(node) {
  switch (typeof node) {
    case "string": wirePut(node === "" ? "null" : textOf(node, nulIn(fmt.mode))); return true;
    case "number": wirePut(Number.isSafeInteger(node) ? "" + (node + 0) : '"' + node + '"'); return true;
    case "bigint": wirePut('"' + node + '"'); return true;
    case "object": break;
    default: wirePut("null"); return true;
  }
  if (node === null) { wirePut("null"); return true; }
  if (node.$$typeof !== REACT_ELEMENT_TYPE) return false;
  const type = node.type;
  // a key outside a list: an element under another key is another one (a client component says its own)
  if (node.key != null && node !== keyed && !(layer === 1 && wire.bound.has(type))) {
    wireOpen(2);
    wirePut('["k",[' + keyOf(node.key) + ",");
    keyed = node;
    renderNode(node);
    // (this once: the same element elsewhere says its key again)
    keyed = null;
    out += "]]";
    level -= 2;
    return true;
  }
  if (typeof type === "string") { wireHost(type, node.props); return true; }
  if (type === StaticHtml || type === Template) {
    const props = node.props, found = wire.find(type === StaticHtml ? props.html : props.t);
    if (found === undefined) return false;
    seg.notes.push(found);
    wireOpen(1);
    const mine = row === 1;
    wirePut(mine ? "" : found.open);
    if (type === Template) runTemplate(props.t, props.h);
    out += "]";
    level--;
    if (mine) row = found;
    return true;
  }
  return false;
}
// the values of a template, in the order of its holes: the places are the operations' (runOps), so that useId and what
// an element is among are the document's
function wireOps(ops, h) {
  for (let i = 0; i < ops.length; ) {
    switch (ops[i]) {
      case 3: {
        const b = treeId, o = treeOverflow, ci = ops[i + 2];
        if (ci >= 0) setTree(b, o, ops[i + 3], ci);
        out += ",";
        renderNode(h[ops[i + 1]]);
        treeId = b; treeOverflow = o;
        i += 4;
        break;
      }
      case 4: case 7: {
        const v = h[ops[i + 2]];
        out += "," + (v == null ? "null" : ops[i] === 7 && v === "" ? '""' : wireValue(attr(ops[i + 1], v)));
        i += 3;
        break;
      }
      case 5: {
        tStack[tTop] = fmt; tStack[tTop + 1] = treeId; tStack[tTop + 2] = treeOverflow; tTop += 3;
        const f = ops[i + 1], ci = ops[i + 2];
        if (ci >= 0) setTree(treeId, treeOverflow, ops[i + 3], ci);
        const pFmt = fmt;
        fmt = f === F_NONE && pFmt.mode === 2 && (pFmt.scope & 24) === 0 ? pFmt : childFmt(pFmt, f, EMPTY_PROPS);
        i += 4;
        break;
      }
      case 6: tTop -= 3; fmt = tStack[tTop]; treeId = tStack[tTop + 1]; treeOverflow = tStack[tTop + 2]; tStack[tTop] = null; i += 1; break;
      default: i += 2; // a literal: the template has it
    }
  }
}
// ' name="value"' as the document's own rules wrote it (attr), or "": the value
const wireValue = (s) => (s === "" ? "null" : textOf(unescaped(s.slice(s.indexOf('="') + 2, -1)), "\uFFFD"));

// An element the build has no template for. Its tag is written by the document's own functions (renderHost) - every rule
// of an <input>, a <select>, an attribute or an address is there, once - and read back: `taking`, renderNode hands over
// what the element holds in place of drawing it
function wireHost(type, props) {
  if (neverInAnAnswer(type, fmt.mode === 4)) unsupported("element");
  const pOut = out, pFmt = fmt;
  out = ""; taking = true; taken = null;
  // (raw HTML is not written to be thrown away)
  const raw = props.dangerouslySetInnerHTML != null;
  let s;
  try { renderHost(type, raw ? { ...props, dangerouslySetInnerHTML: undefined } : props); s = out; } finally { taking = false; out = pOut; fmt = pFmt; }
  lastText = false;
  const holds = taken, holdsFmt = takenFmt;
  taken = null;
  // (an attribute's value holds no ">": it is escaped)
  const end = s.indexOf(">"), empty = s.charCodeAt(end - 1) === 47;
  const attrs = attributesOf(type, s.slice(1 + type.length, empty ? end - 1 : end), wire.facts, sanitizeURL);
  if (attrs === null) unsupported("element");
  wireOpen(2);
  if (raw) {
    const html = innerHTMLOf(props.dangerouslySetInnerHTML, props.children);
    // (and where React has an error to say, the document says it)
    if (namesScript(html) || empty || type === "option" || type === "title" || type === "textarea" || type === "select") unsupported("raw");
    wirePut('["r",' + JSON.stringify(type) + "," + attrs + "," + JSON.stringify(html) + "]");
    level -= 2;
    return;
  }
  wirePut('["h",' + JSON.stringify(type) + "," + attrs);
  level--;
  if (holds !== null && type === "option") {
    // (a text and nothing else, as a parser leaves it)
    let text = "";
    React.Children.forEach(holds, (c) => {
      if (c === null || c === undefined) return;
      if (typeof c === "object") unsupported("element");
      text += c;
    });
    if (text !== "") { out += ","; wirePut(textOf(text, "")); }
  } else if (holds !== null) {
    fmt = holdsFmt;
    if (Array.isArray(holds) && holds.length > 0 && !holds.some(hasKey)) {
      const pId = treeId, pOv = treeOverflow;
      for (let i = 0; i < holds.length; i++) {
        setTree(pId, pOv, holds.length, i);
        out += ",";
        renderNode(holds[i]);
      }
      treeId = pId; treeOverflow = pOv;
    } else {
      out += ",";
      renderNode(holds);
    }
    fmt = pFmt;
  } else if (!empty) {
    // a text the tag's writer wrote itself. (after <textarea> a parser drops one line end: it was written twice)
    let text = typeof props.children === "string" && type !== "textarea" ? props.children : unescaped(s.slice(end + 1, s.lastIndexOf("</")));
    if (type === "textarea" && text[0] === "\n") text = text.slice(1);
    if (text !== "") { out += ","; wirePut(textOf(text, type === "textarea" ? "\uFFFD" : nulIn(type === "svg" ? 4 : type === "math" ? 5 : type === "foreignObject" ? 2 : fmt.mode))); }
  }
  out += "]";
  level--;
}
const hasKey = (c) => c !== null && typeof c === "object" && c.key != null && c.$$typeof === REACT_ELEMENT_TYPE;

// What an array draws: its rows with their keys, as rows of one template where every row is one
function wireList(children) {
  const pId = treeId, pOv = treeOverflow, n = children.length;
  if (n === 0) return wirePut("null");
  if (!children.some(hasKey)) {
    wireOpen(1);
    wirePut('["f"');
    for (let i = 0; i < n; i++) {
      setTree(pId, pOv, n, i);
      out += ",";
      renderNode(children[i]);
    }
    out += "]";
    level--;
    treeId = pId; treeOverflow = pOv;
    return;
  }
  const before = out, rows = [], of = [], keys = [], seen = new Set(), chunks = seg.chunks;
  let same = null; // the template of every row so far; 0 where there is none
  wireOpen(3);
  if (++wire.nodes > LIMITS.nodes) unsupported("limit");
  for (let i = 0; i < n; i++) {
    const child = children[i], from = chunks.length;
    setTree(pId, pOv, n, i);
    let key = "null";
    if (hasKey(child)) {
      key = keyOf(child.key);
      // (a key that comes twice is the first row's)
      const own = key.charCodeAt(0) === 34 ? key : '"' + key + '"';
      if (seen.has(own)) key = "null";
      else seen.add(own);
      keyed = child;
    }
    keys.push(key);
    out = "";
    row = 1;
    renderNode(child);
    keyed = null;
    const found = row === 1 ? 0 : row;
    row = 0;
    of.push(found);
    if (chunks.length === from) {
      rows.push(out);
      same = same === null || same === found ? found : 0;
    } else {
      // (a part of it waits, or is a Suspense: its pieces are kept, in their order)
      rows.push([...chunks.splice(from), out]);
      same = 0;
    }
  }
  level -= 3;
  treeId = pId; treeOverflow = pOv;
  out = before;
  if (same) {
    out += '["l","' + same.id + '"';
    for (let i = 0; i < n; i++) out += ",[" + keys[i] + rows[i];
  } else {
    out += '["k"';
    for (let i = 0; i < n; i++) {
      out += ",[" + keys[i] + "," + (of[i] === 0 ? "" : of[i].open);
      const parts = rows[i];
      if (typeof parts === "string") out += parts;
      else for (const piece of parts) {
        if (typeof piece === "string") out += piece;
        else { chunks.push(out, piece); out = ""; }
      }
      out += "]";
    }
  }
  out += "]";
}

// CLIENT COMPONENTS are not rendered for a navigation: the browser has their code. What crosses to one is what crosses in
// a document (boundaries.ts), and its server children are drawn here, where it stands. Two things only a render can say:
// whether a component draws what stands in <OnlyIfDrawn>, which is otherwise not sent; and what a server component
// among its children reads of a context, which the component may provide. The first time an answer meets either it is
// given up ("rendered") and made again with `rendered`: then each is rendered beside its node, its markup thrown
// away, and a server child is drawn when the component draws it, in the contexts around it there (wireDrawn). What it
// did not draw is drawn at the end, guards left out (wireWaits), and nothing is sent before that is known
function wireComponent(node, type, props) {
  if (type === Left) return renderLeft(props);
  if (type === wire.segment) {
    wireOpen(1);
    wirePut('["g",' + JSON.stringify(props.name) + "," + JSON.stringify(props.address) + ",");
    renderNode(props.children);
    // (the page, between its layouts: what is shown in its stead where a client component of it fails)
    if (props.fallback !== undefined) out += "," + wire.bound.number(props.fallback);
    out += "]";
    level--;
    return true;
  }
  if (inSlot && wire.guard(type)) {
    if (!wire.rendered && !waiting) wireAgain();
    renderNode(waiting ? null : props.children);
    return true;
  }
  if (type === SlotOut) unsupported("a server child outside its client component");
  if (layer !== 1) return false;
  boundSlots = null;
  const r = wire.bound.bound(type, props, boundSlot, undefined, undefined, deep + 1);
  if (r === null) return false;
  if (deep >= LIMITS.clients) unsupported("limit");
  const { ref, crossed, inner } = r, slots = boundSlots ?? [];
  const aside = wire.rendered && !waiting;
  wireOpen(1);
  const json = crossed.wire === undefined ? "{}" : JSON.stringify(crossed.wire);
  // (128 levels at the most: counted only where that could be too many)
  if (level + 131 > LIMITS.depth && level + bracketsIn(json) > LIMITS.depth) unsupported("limit");
  wirePut('["c",' + ref + "," + (node.key == null || node === keyed ? "null" : keyOf(node.key)) + "," + json + ",");
  wireSlots(crossed, crossed.local, slots, inner, aside);
  out += "]";
  level--;
  if (!aside) return true;
  // the component, rendered for what it draws of its children
  const draw = newSeg(false, false), into = seg;
  seg.chunks.push(out, { b: false, chunks: [], notes: [], bound: { draw, slots } });
  const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow, pIn = inSlot, pWire = wire, pLevel = level;
  seg = draw; out = ""; wire = null; layer = 2; idScope = "bR_"; inSlot = false; lastText = false;
  try {
    const drawn = React.createElement(type, crossed.local);
    if (++deep - base >= 20) {
      curNode = drawn;
      spawn(Promise.resolve(), null);
    } else renderNode(drawn);
    draw.chunks.push(out);
  } finally {
    deep--;
    seg = into; out = ""; wire = pWire; layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv; inSlot = pIn; level = pLevel; lastText = false;
  }
  return true;
}
// [[number, path, built, node], ...]: section 2.4
function wireSlots(crossed, local, slots, inner, aside) {
  wireOpen(2);
  out += "[";
  let comma = "";
  for (const [k, ...path] of crossed.slots) {
    out += comma + "[" + k + "," + JSON.stringify(path) + ",0,";
    comma = ",";
    wireSlot(slots.find((sl) => sl.k === k), aside);
    out += "]";
  }
  for (const [, ...path] of crossed.els) {
    out += comma + "[" + req.n++ + "," + JSON.stringify(path) + ",1,";
    comma = ",";
    wireElements(path.reduce((at, key) => at[key], local), slots, inner, aside);
    out += "]";
  }
  out += "]";
  level -= 2;
}
// what a client component reads of its children: elements by their React props. A value here is the page's and not a
// component's answer, so nothing is called
function wireElements(v, slots, inner, aside) {
  if (typeof v === "boolean") return wirePut("" + v);
  if (typeof v === "number") return wirePut(Number.isFinite(v) && !Object.is(v, -0) ? "" + v : '"' + (Object.is(v, -0) ? "-0" : v) + '"');
  if (v === "") return wirePut('""');
  if (v === null || typeof v !== "object") return wireLeaf(v);
  if (Array.isArray(v)) {
    wireOpen(1);
    wirePut('["a"');
    for (const one of v) {
      out += ",";
      wireElements(one, slots, inner, aside);
    }
    out += "]";
    level--;
    return;
  }
  // (a Set, a Map, what can be gone through once: this format has a list and nothing else)
  if (v.$$typeof !== REACT_ELEMENT_TYPE) unsupported("element");
  const key = v.key == null ? "null" : keyOf(v.key);
  if (v.type === SlotOut) {
    wireOpen(1);
    wirePut('["s",' + v.props.s.k + ",");
    wireSlot(v.props.s, aside);
    out += key === "null" ? "]" : "," + key + "]";
    level--;
    return;
  }
  const client = inner.get(v);
  if (client !== undefined) {
    wireOpen(1);
    const json = client.crossed.wire === undefined ? "{}" : JSON.stringify(client.crossed.wire);
    if (level + bracketsIn(json) > LIMITS.depth) unsupported("limit");
    wirePut('["c",' + client.ref + "," + key + "," + json + ",");
    wireSlots(client.crossed, v.props, slots, inner, aside);
    out += "]";
    level--;
    return;
  }
  const { children, ...rest } = v.props;
  if (v.type === REACT_FRAGMENT_TYPE) out += "";
  else if (typeof v.type !== "string" || neverInAnAnswer(v.type, false)) unsupported("element");
  const json = JSON.stringify(rest);
  wireOpen(1);
  if (level + bracketsIn(json) > LIMITS.depth) unsupported("limit");
  wirePut('["e",' + (v.type === REACT_FRAGMENT_TYPE ? '""' : JSON.stringify(v.type)) + "," + key + "," + json);
  if ("children" in v.props) {
    out += ",";
    wireElements(children, slots, inner, aside);
  }
  out += "]";
  level--;
}
// a server child of a client component, where it stands in the answer. `aside`: it is drawn when the component, rendered
// after this, draws it
function wireSlot(sl, aside) {
  sl.in = Math.max(sl.in, deep + 1);
  if (aside) {
    sl.seg = newSeg(false, false);
    sl.at = here(fmt);
    sl.level = level;
    seg.chunks.push(out, sl.seg);
    out = "";
    return;
  }
  if (sl.g) {
    if (!waiting) wireAgain();
    return wirePut("null");
  }
  wireInto(sl);
}
function wireInto(sl) {
  const pLayer = layer, pScope = idScope, pId = treeId, pOv = treeOverflow, pIn = inSlot, pDeep = deep;
  // (its ids are its own number's)
  layer = 1; idScope = req.idPrefix + "s" + sl.k + "R_"; treeId = 1; treeOverflow = ""; inSlot = 1; deep = sl.in;
  try {
    if (deep - base >= 20) {
      curNode = sl.node;
      spawn(Promise.resolve(), null);
    } else renderNode(sl.node);
  } finally {
    layer = pLayer; idScope = pScope; treeId = pId; treeOverflow = pOv; inSlot = pIn; deep = pDeep;
  }
}
// (renderSlot) a client component rendered beside its node draws a server child of an answer: into its place there, once
function wireDrawn(sl) {
  sl.r = true;
  seg.notes.push("s" + sl.k);
  if (sl.by !== undefined && (sl.by === null || sl.by.status !== B_ERRORED)) return;
  sl.by = curBoundary;
  sl.seg.chunks.length = sl.seg.notes.length = 0;
  const into = seg, pOut = out, pWire = wire, pLevel = level;
  seg = sl.seg; out = ""; wire = req.wire; level = sl.level;
  try {
    wireInto(sl);
    seg.chunks.push(out);
  } finally {
    seg = into; out = pOut; wire = pWire; level = pLevel;
  }
}
// (renderWaits) nothing is pending: of what the answer holds, the server children no component drew. A guarded one is
// nothing; any other is drawn now, and its error is its own
function wireWaits(r) {
  if (!r.wire.rendered || r.root === null) return;
  let again = [];
  const look = (s) => {
    if (s.bound !== undefined) {
      const drawn = new Set();
      read(s.bound.draw, drawn, []);
      for (const sl of s.bound.slots) {
        if (sl.seg === undefined || sl.late) { if (sl.seg !== undefined) look(sl.seg); continue; }
        if (drawn.has("s" + sl.k)) { look(sl.seg); continue; }
        sl.late = true;
        sl.seg.notes.length = 0;
        if (sl.g) sl.seg.chunks = ["null"];
        else again.push(sl);
      }
      return;
    }
    for (const c of s.chunks) if (typeof c !== "string") {
      if (!c.b) look(c);
      else look(c.status === B_COMPLETED ? c.content : c.fallback);
    }
  };
  look(r.root);
  for (const sl of again) {
    const content = newSeg(false, false), nothing = newSeg(false, false);
    nothing.chunks.push("null");
    const b = { b: true, status: B_PENDING, pending: 1, content, fallback: nothing, flushed: false, blocking: false, up: null, bn: false, rn: 0, nav: false, digest: undefined, among: false };
    sl.seg.chunks = [b];
    r.pendingAll++;
    runTask(r, { ...sl.at, node: sl.node, seg: content, boundary: b, ts: null, req: r, layer: 1, idScope: r.idPrefix + "s" + sl.k + "R_", treeId: 1, treeOverflow: "", inSlot: 1, deep: sl.in, waiting: true, wire: r.wire, level: sl.level + 1 });
  }
}

// What a segment holds, as text, and the templates it is made of (its notes: what was thrown away with a Suspense that
// failed left none)
function wireFlush(r, s, used) {
  for (const n of s.notes) if (typeof n === "object") used.add(n);
  let text = "";
  for (const c of s.chunks) {
    if (typeof c === "string") text += c;
    else if (!c.b) text += wireFlush(r, c, used);
    else if (c.status === B_COMPLETED) text += '["w",0,' + wireFlush(r, c.content, used) + "]";
    else if (c.among || (r.wire.complete && c.status === B_ERRORED)) {
      c.told?.(0);
      text += '["w",0,' + wireFlush(r, c.fallback, used) + "]";
    }
    else {
      if (++r.wire.waits > LIMITS.waits) unsupported("limit");
      c.id = r.wire.waits;
      if (c.told !== undefined) c.told(c.id);
      else if (c.status === B_ERRORED) r.wire.failed.push(c);
      else { c.flushed = true; r.flushedPending++; }
      text += '["w",' + c.id + "," + wireFlush(r, c.fallback, used) + "]";
    }
  }
  return text;
}
function wireLine(r, text) {
  if (text.length * 3 > LIMITS.line && Buffer.byteLength(text) > LIMITS.line) unsupported("limit");
  r.wire.lines++;
  return text + "\n";
}
const wireFailed = (r, b) => wireLine(r, '["x","' + r.wire.token + '",' + b.id + "," + JSON.stringify(typeof b.digest === "string" && /^[\w-]{0,64}$/.test(b.digest) ? b.digest : "") + "]");
// the templates a line needs, the line, and what is known already of the parts it waits for
function wireLines(r, says, s) {
  const w = r.wire, used = new Set();
  if (w.again) unsupported("rendered");
  const line = '["' + says + '","' + w.token + '",' + wireFlushed(r, s, used) + "]";
  let text = "";
  for (const { id, template } of used) {
    if (w.file.has(id) || w.sent.has(id)) continue;
    w.sent.add(id);
    text += wireLine(r, '["d","' + w.token + '","' + id + '",' + template + "]");
  }
  for (const rows of w.rows?.(line) ?? []) text += wireLine(r, '["i","' + w.token + '",' + rows + "]");
  text += wireLine(r, line);
  for (const b of w.failed) text += wireFailed(r, b);
  w.failed.length = 0;
  return text;
}
const wireFlushed = (r, s, used) => (typeof s === "string" ? s : Array.isArray(s) ? s[0] + "," + wireFlush(r, s[1], used) : wireFlush(r, s, used));
function wireShell(r) {
  const w = r.wire;
  const text = wireLine(r, JSON.stringify(["borgo", 1, w.token, w.build, w.route, w.header])) + wireLines(r, "n", r.root);
  r.shellSent = true;
  return text;
}
const wireEnd = (r) => '["z","' + r.wire.token + '",' + r.wire.lines + "]\n";
// what completed or failed since the last lines. An answer that cannot be finished ends with the word that has the
// document loaded, whatever was sent of it
function wireLate(r) {
  let text = "";
  try {
    if (r.fatal === null) {
      for (const b of r.erroredQueue) text += wireFailed(r, b);
      for (const b of r.completedQueue) text += wireLines(r, "w", [b.id, b.content]);
      r.erroredQueue.length = r.completedQueue.length = 0;
      if (r.pendingAll === 0) text += wireEnd(r);
      return text;
    }
  } catch (x) {
    r.fatal = { error: x };
  }
  return '["load","' + r.wire.token + '",' + JSON.stringify(wireWord(r.fatal.error)) + "]\n";
}
// what an answer that is given up says (section 6)
const wireWord = (x) => (x instanceof Unsupported && (x.reason === "element" || x.reason === "raw" || x.reason === "limit") ? x.reason : x instanceof Unsupported && x.reason === TOO_DEEP ? "limit" : "error");
// ---------------------------------------------------------------- flushing
function flushSeg(s) {
  const chunks = s.chunks;
  if (chunks.length === 1) return chunks[0];
  let r = "";
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    r += typeof c === "string" ? c : c.b ? flushBoundary(c) : flushSeg(c);
  }
  return r;
}
// whether what is being written is what a marked Suspense holds (flushBoundary)
let held = false;
function flushHeld(b, part) {
  const was = held;
  held = true;
  const text = "<!--~s" + b.sk + b.rt + "-->" + flushSeg(part) + "<!--~/s" + b.sk + b.rt + "-->";
  held = was;
  return text;
}
// A Suspense of the server layer that the browser's one tree holds too (renderSuspense): <!--~r<n>--> before it and
// <!--~/--> after it; what it holds - or, where it failed, its fallback, which is all there is to show - a slot of
// that tree, <!--~s<k>--> ... <!--~/--> inside React's own two comments. The fallback of one that did not fail is
// at the end of the document, with everything that waits (renderWaits)
function flushBoundary(b) {
  const among = b.rn !== 0 && !b.nav && (b.within || held);
  if (b.status === B_ERRORED) {
    let said = b.digest != null ? ' data-dgst="' + esc(b.digest) + '"' : "";
    if (b.why !== null) for (const k in b.why) if (b.why[k]) said += " data-" + k + '="' + esc(b.why[k]) + '"';
    const failed = "<!--$!--><template" + said + "></template>";
    if (among) return "<!--~r" + b.rn + b.rt + "-->" + failed + flushHeld(b, b.fallback) + "<!--/$--><!--~/r" + b.rn + b.rt + "-->";
    return failed + (b.nav ? "" : flushSeg(b.fallback)) + "<!--/$-->";
  }
  if (b.status === B_COMPLETED) {
    if (b.nav) return flushSeg(b.content);
    if (!among && (b.rn === 0 || !b.bn)) return "<!--$-->" + flushSeg(b.content) + "<!--/$-->";
    return "<!--~r" + b.rn + b.rt + "--><!--$-->" + flushHeld(b, b.content) + "<!--/$--><!--~/r" + b.rn + b.rt + "-->";
  }
  const r = b.req;
  b.id = r.nextId++;
  b.flushed = true;
  r.flushedPending++;
  const pending = '<!--$?--><template id="' + r.idPrefix + "B:" + b.id.toString(16) + '"></template>';
  if (b.rn === 0) return pending + flushSeg(b.fallback) + "<!--/$-->";
  // (still waiting when it is written: whether a boundary will stand in it is not known yet, so it is marked. Its
  // fallback is the slot until what it waits for takes its place, flushLate - or for good, where that fails)
  b.mk = true;
  return "<!--~r" + b.rn + b.rt + "-->" + pending + "<!--~s" + b.sk + b.rt + "-->" + flushSeg(b.fallback) + "<!--~/s" + b.sk + b.rt + "--><!--/$--><!--~/r" + b.rn + b.rt + "-->";
}
function flushPreloads(r) {
  let s = "";
  if (r.imgHigh.size > 0) {
    for (const res of r.imgHigh) { s += res.s; res.s = ""; }
    r.imgHigh.clear();
  }
  if (r.imgBulk.size > 0) {
    for (const res of r.imgBulk) { s += res.s; res.s = ""; }
    r.imgBulk.clear();
  }
  return s;
}
function segOpen(mode, id) {
  switch (mode) {
    case 4: return '<svg aria-hidden="true" style="display:none" id="' + id + '">';
    case 5: return '<math aria-hidden="true" style="display:none" id="' + id + '">';
    case 6: return '<table hidden id="' + id + '">';
    case 7: return '<table hidden><tbody id="' + id + '">';
    case 8: return '<table hidden><tr id="' + id + '">';
    case 9: return '<table hidden><colgroup id="' + id + '">';
  }
  return '<div hidden id="' + id + '">';
}
function segClose(mode) {
  switch (mode) {
    case 4: return "</svg>";
    case 5: return "</math>";
    case 6: return "</table>";
    case 7: return "</tbody></table>";
    case 8: return "</tr></table>";
    case 9: return "</colgroup></table>";
  }
  return "</div>";
}
function jsString(input) {
  return JSON.stringify(input).replace(/[<\u2028\u2029]/g, (m) => (m === "<" ? "\\u003c" : m === "\u2028" ? "\\u2028" : "\\u2029"));
}
function flushLate(r) {
  if (r.wire !== null) return wireLate(r);
  // one flush of everything that completed since the last one, in Fizz's order
  let body = "";
  for (const b of r.erroredQueue) {
    body += r.script + ">" + (r.sentRX ? '$RX("' : RX_FN) + r.idPrefix + "B:" + b.id.toString(16) + '"' + (b.digest != null ? "," + jsString(b.digest) : b.why !== null ? ",null" : "") + (b.why !== null ? [b.why.msg, b.why.stck || null, b.why.cstck || null].map((one) => "," + jsString(one)).join("").replace(/(,null)+$/, "") : "") + ")</script>";
    r.sentRX = true;
  }
  r.erroredQueue.length = 0;
  for (const b of r.completedQueue) {
    const id = b.id.toString(16);
    const content = b.mk ? flushHeld(b, b.content) : flushSeg(b.content);
    body += segOpen(b.mode, r.idPrefix + "S:" + id) + content + segClose(b.mode);
    body += r.script + ">" + (r.sentRC ? '$RC("' : RC_FN) + r.idPrefix + "B:" + id + '","' + r.idPrefix + "S:" + id + '")</script>';
    r.sentRC = true;
  }
  r.completedQueue.length = 0;
  return flushPreloads(r) + body;
}

// true while this walk is in the server layer of a request whose client roots are hydrated one by one
// (layers.plain): the framework's island marker asks, to know whether the island gets an id scope of its own.
// Not inside such a root: an island drawn by an island is a part of that one's tree in the browser, and must be
// one here - no scope of its own, and no useId of the marker's, which would move the ids React counts after it
// (An answer to a navigation says the scope too: the browser makes the island's root under it, and the ids of a root of
// another bundle's React start where these do)
function scoping() { return req !== null && (req.plain || req.wire !== null) && layer === 1; }
// whether what is being rendered is a client component's, or an island's, which the browser draws too (api-context.ts)
function inClient() { return req !== null && layer === 2; }
function withState(r, fn) {
  if (als && als.ambient() !== r) return als.run(r, withState, r, fn);
  // enter the renderer: save what the outer world had, install ours
  const prevH = Internals.H, prevD = DOMInternals.d;
  const sReq = req, sSeg = seg, sOut = out, sLast = lastText, sFmt = fmt, sCtx = ctxTop, sId = treeId, sOv = treeOverflow, sB = curBoundary, sNode = curNode, sLayer = layer, sScope = idScope, sIn = inSlot, sUn = waiting, sDeep = deep, sBase = base, sHold = holdId, sHoldOv = holdOv, sWire = wire, sLevel = level, sKeyed = keyed, sTaking = taking, sPath = path;
  if (r.wire !== null || wire !== null) { wire = r.wire; level = 1; keyed = null; taking = false; row = 0; }
  Internals.H = Dispatcher;
  HintDispatcher.f = prevD.f;
  HintDispatcher.r = prevD.r;
  DOMInternals.d = HintDispatcher;
  req = r;
  try {
    return fn();
  } finally {
    switchTo(null);
    Internals.H = prevH;
    DOMInternals.d = prevD;
    rendering = false; tracked = null; thenState = null; pendingThenState = null;
    path = sPath;
    allOf = null; req = sReq; seg = sSeg; out = sOut; lastText = sLast; fmt = sFmt; ctxTop = sCtx; treeId = sId; treeOverflow = sOv; curBoundary = sB; curNode = sNode; layer = sLayer; idScope = sScope; inSlot = sIn; waiting = sUn; deep = sDeep; base = sBase; holdId = sHold; holdOv = sHoldOv; if (r.wire !== null || sWire !== null) { wire = sWire; level = sLevel; keyed = sKeyed; taking = sTaking; }
  }
}

function pingTask(r, task) {
  if (r.dead) return;
  r.pinged.push(task);
  // called by whoever settled what the task waited for, which may be another request: a thenable that is no promise
  // of the platform's calls back from where it is. What waited is drawn in the context its own render began in, or
  // everything an app keeps in an AsyncLocalStorage would be the other visitor's
  if (r.pinged.length === 1) queueMicrotask(() => { if (!r.dead) r.home(performWork, r); });
}
function failBoundary(r, b, error, at) {
  if (b.status !== B_PENDING) return;
  b.status = B_ERRORED;
  if (b.blocking) { b.blocking = false; r.blockers--; }
  b.digest = logError(error);
  if (DEV) b.why = blame(error, at);
  if (b.flushed) {
    r.flushedPending--;
    r.erroredQueue.push(b);
  }
}
function runTask(r, task) {
  const b = task.boundary;
  r.pendingAll--;
  if (b !== null && b.status === B_ERRORED) return; // its boundary is client-rendered already
  seg = task.seg;
  seg.chunks.length = 0;
  seg.notes.length = 0;
  out = "";
  lastText = seg.lastText;
  fmt = task.fmt;
  ctxTop = null;
  enterCtx(task.ctx);
  ctxTop = task.ctx;
  treeId = task.treeId;
  treeOverflow = task.treeOverflow;
  layer = task.layer;
  idScope = task.idScope;
  inSlot = task.inSlot || false; allOf = null;
  // (kept with what waits: a guard among children nobody drew must hold after the wait too)
  waiting = task.waiting || false;
  deep = base = task.deep;
  holdId = task.holdId; holdOv = task.holdOv;
  curBoundary = b;
  pendingThenState = task.ts;
  pendingThenNode = task.node;
  curNode = task.node;
  path = task.path;
  if (r.wire !== null) { wire = task.wire; level = task.level; keyed = task.node; taking = false; row = 0; }
  if (task.nest) r.nest.resume(task.nest);
  try {
    renderDestructive(task.node);
    if (lastText && seg.embedded) out += "<!-- -->";
    seg.chunks.push(out);
    switchTo(null);
    if (b !== null) {
      if (--b.pending === 0 && b.status === B_PENDING) {
        b.status = B_COMPLETED;
        if (b.blocking) { b.blocking = false; r.blockers--; }
        if (b.flushed) {
          r.flushedPending--;
          r.completedQueue.push(b);
        }
      }
    } else r.pendingRoot--;
  } catch (x) {
    const at = path;
    let thrown = x;
    let ts = null;
    if (x === SUSPENSE_EX) {
      thrown = suspendedThenable;
      suspendedThenable = null;
      ts = thenState;
    }
    thenState = null; pendingThenState = null; rendering = false;
    const again = thrown !== null && typeof thrown === "object" && typeof thrown.then === "function" && !(thrown instanceof Unsupported);
    if (again) {
      // Suspended again: the same task and segment, taken up next time from where it stopped NOW - the node that
      // threw and what surrounded it - as React does, whose task carries the last node it entered. The node it
      // was first suspended on may be several steps back (a promise that resolved to <A />, an async A that
      // returned a promise of its own): retried from there, A would be called again at every ping, for ever.
      task.node = curNode; task.fmt = fmt; task.ctx = ctxTop; task.treeId = treeId; task.treeOverflow = treeOverflow; task.layer = layer; task.idScope = idScope; task.inSlot = inSlot; task.waiting = waiting; task.deep = deep; task.holdId = holdId; task.holdOv = holdOv; task.wire = wire; task.level = level; task.path = DEV ? around1() : null;
    }
    switchTo(null);
    if (again) {
      task.ts = ts;
      r.pendingAll++;
      const ping = () => pingTask(r, task);
      thrown.then(ping, ping);
      return;
    }
    // before the shell an overflow hands the page back, like anything else the renderer does not take
    if (!r.shellSent && isOverflow(thrown)) thrown = new Unsupported(TOO_DEEP);
    if (thrown instanceof Unsupported) {
      r.unsupported = thrown;
      // (an answer can still say, at any line, that the document is to be loaded: wireLate)
      if (r.wire !== null) return void (r.fatal = { error: thrown });
      // what the page's onError is told, with the code docs/errors.md explains it under
      if (r.shellSent) {
        thrown.message = "the page renderer met " + thrown.reason + " after the first bytes were sent: the browser renders that part [BORGO_E4203]";
        // said now, not when the response ends: the caller stops sending the route here while this one is open
        if (r.onRefused !== null) try { r.onRefused(thrown.reason); } catch {}
      }
    }
    // A refusal after the shell: the page cannot be handed back any more. Its boundary is left to the client, which
    // renders it (the caller is told through onRefused and sends the route's next requests to react-dom/server). A page
    // with no client code never gets here: it is not streamed at all (noClient, in renderToHtml).
    if (b !== null && (r.shellSent || !(thrown instanceof Unsupported))) failBoundary(r, b, thrown, at);
    else r.fatal = { error: thrown };
  }
}
function performWork(r) {
  if (r.dead) return;
  if (r.owner !== null) r.owner.resumed();
  withState(r, () => {
    const tasks = r.pinged;
    r.pinged = [];
    for (let i = 0; i < tasks.length; i++) {
      runTask(r, tasks[i]);
      if (r.fatal !== null || r.dead) break;
    }
  });
  r.onProgress();
}

function createRequest(options) {
  const nonce = options && options.nonce;
  const r = {
    idPrefix: (options && options.identifierPrefix) || "",
    onError: (options && options.onError) || defaultOnError,
    onRefused: (options && options.onRefused) || null,
    script: nonce === undefined || nonce === null || nonce === "" ? "<script" : '<script nonce="' + escapeHtml("" + nonce) + '"',
    pendingRoot: 0,
    blockers: 0,
    pendingAll: 0,
    // renderWaits: the boundaries that were given server children; what is still to be read of what was written; the
    // numbers it holds; what waits, in the order it is sent
    bounds: [],
    unread: [],
    drawn: new Set(),
    waits: [],
    nextId: 0,
    flushedPending: 0,
    images: new Set(),
    promotable: new Map(),
    imgHigh: new Set(),
    imgBulk: new Set(),
    completedQueue: [],
    erroredQueue: [],
    pinged: [],
    sentRC: false,
    sentRX: false,
    shellSent: false,
    fatal: null,
    unsupported: null,
    dead: false,
    onProgress: noop,
    root: null,
    // layers: { ref(type) -> client module id | undefined, usesId(id) -> boolean, nav: boolean }
    // layers.bound(type, props, slot, inside) -> null | { n, props }: a client boundary, hydrated where it stands
    // (renderBound). inside: it stands among the server children of another
    bound: (options && options.layers && options.layers.bound) || null,
    // layers.hole(type, props, fmt, within a Suspense, whether markup made apart may stand here) -> what is written in
    // the place of a component of the server layer that is not drawn now (keep-server.ts), or null
    hole: (options && options.layers && options.layers.hole) || null,
    // layers.place() -> a number among the boundaries for what is no boundary and is in the browser's tree all the
    // same: a Suspense or a StrictMode of the server layer (renderSuspense, renderStrict)
    place: (options && options.layers && options.layers.bound && options.layers.place) || null,
    // layers.written(has): the document is finished, and has(n) says whether what has the number n is in it
    // layers.page(type) -> the number of the page's holder where type is one (renderStrict), or undefined
    page: (options && options.layers && options.layers.bound && options.layers.page) || null,
    written: (options && options.layers && options.layers.bound && options.layers.written) || null,
    // layers.undrawn(type): a boundary of that component left server children undrawn, and they were sent hidden
    undrawn: (options && options.layers && options.layers.undrawn) || null,
    // (the comment that closes carries it too, <!--~/.<token>-->: a closing comment in the app's own HTML, which a
    // parser may move beside a marker, closes nothing - security review, note 51, B-1)
    // layers.token: what this document's markers carry after their number, so that a comment the app's own HTML
    // holds is not one of them
    tk: options && options.layers && typeof options.layers.token === "string" && options.layers.token ? "." + options.layers.token : "",
    ref: (options && options.layers && options.layers.ref) || null,
    usesId: (options && options.layers && options.layers.usesId) || null,
    nav: !!(options && options.layers && options.layers.nav),
    plain: !!(options && options.layers && options.layers.plain),
    nest: (options && options.layers && options.layers.nest) || null,
    guard: (options && options.layers && options.layers.guard) || null,
    raw: (options && options.layers && options.layers.raw) || null,
    wire: (options && options.wire && wireAnswer(options.wire)) || null,
    layered: !!(options && options.layers),
    bare: (options && options.bare) || null,
    // whose render this is, for who must not take the async context's word for it (keep-server.ts): given back by
    // drawing(), and told when a part that waited is taken up
    owner: (options && options.owner) || null,
    // written into the middle of a page (at): a preload there comes no sooner than its image
    part: !!(options && options.at),
    doc: !!(options && options.document),
    cache: null,
    // taken before anything of the app's runs, so that nothing it calls can have changed it; let go in retire()
    home: hooks ? hooks.AsyncLocalStorage.snapshot() : inPlace,
    inHead: false,
    n: options && options.wire ? 1 : 0, // (0 is no number of an answer)
  };
  return r;
}
function defaultOnError(error) {
  console.error(error);
  return null;
}
function markBoundaries(s, r) {
  const chunks = s.chunks;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (typeof c === "string") continue;
    if (c.b) {
      c.req = r;
      if (c.content) markBoundaries(c.content, r);
      if (c.fallback) markBoundaries(c.fallback, r);
    } else markBoundaries(c, r);
  }
}
function flushShell(r) {
  if (r.wire !== null) return wireShell(r);
  const root = r.root;
  let body;
  if (root.chunks.length === 1) body = root.chunks[0];
  else {
    markBoundaries(root, r);
    body = flushSeg(root);
  }
  let s = r.part ? body : flushPreloads(r) + body;
  if (r.flushedPending > 0) s += r.script + ">requestAnimationFrame(function(){$RT=performance.now()});</script>";
  r.shellSent = true;
  return s;
}

/**
 * Render to HTML. Returns a string when nothing suspended (no promise, no
 * stream), otherwise a Promise of { shell, rest } where `rest` is an async
 * iterator of the late chunks (completed Suspense boundaries, in completion
 * order). Throws/rejects Unsupported for what must go to Fizz.
 */
// a request that will render nothing more: finished, abandoned or cancelled. Its waiting parts do not run
// (pingTask, performWork), and its cache() store is let go - see cache().
// So is what it rendered. With cache() in use the request is the AsyncLocalStorage store of its walk, and a timer
// a component never clears, or a promise that never settles, holds it for as long as it lives: the request must
// not hold the page in turn - its segments, its image preloads, the parts that completed, the caller's stream.
// Every caller has written what it had to write by now. The collections are emptied, not dropped: should a walk
// still on the stack reach one (a component that cancels its own response), it finds it empty and writes nothing.
function retire(r) {
  r.dead = true;
  r.cache = null;
  r.home = inPlace;
  r.pinged.length = 0;
  r.root = null;
  r.images.clear();
  r.promotable.clear();
  r.imgHigh.clear();
  r.imgBulk.clear();
  r.completedQueue.length = 0;
  r.erroredQueue.length = 0;
  if (r.wire !== null) wireRetire(r.wire);
  r.onProgress = noop;
}
function renderToHtml(element, options) {
  const r = createRequest(options);
  // (an answer can be given up before its first line, by who asked for it)
  if (r.wire !== null) options.wire.cancel = () => { retire(r); r.wire.stop(new Error("the answer was given up")); };
  const root = newSeg(false, false);
  r.root = root;
  try {
   withState(r, () => {
    seg = root;
    out = "";
    lastText = false;
    fmt = options && options.at ? options.at : options && options.fragment ? FMT_HTML0 : ROOT_FMT; // fragment: the caller wrote <html>/<body> itself; at: where around() was
    ctxTop = null;
    treeId = 1;
    treeOverflow = "";
    layer = options && (options.layers || options.wire) ? 1 : 0;
    idScope = null;
    inSlot = false; waiting = false; deep = base = 0; allOf = null;
    holdId = 1;
    holdOv = "";
    curBoundary = null;
    curNode = null;
    path = null;
    renderNode(element);
    root.chunks.push(out);
    if (r.pendingAll === 0) renderWaits(r);
   });
   if (r.fatal !== null) throw r.fatal.error;
   if (r.pendingAll === 0 && r.blockers === 0) {
     const waits = flushWaits(r);
     const html = flushShell(r) + waits + (r.wire === null ? "" : wireEnd(r));
     retire(r);
     return html;
   }
   // A page with no client code, and a part of it still waiting: were that part refused after the shell, nobody
   // could render it, and the visitor would keep its fallback. Such a page is react-dom/server's from the start
   // (when everything is there by the end of the first walk, as above, it is the engine's; complete: the caller sends
   // nothing before it is all there, so nothing is refused after bytes that left).
   if (options && options.noClient && !options.complete && r.blockers === 0 && r.pendingRoot === 0 && r.waits.length === 0) unsupported("a streamed part on a page without client code");
  } catch (x) {
    // The walk is abandoned: the caller renders the page again with react-dom/server, or answers with an error.
    // Parts of it that wait on a promise must not run when it settles - they would run the app's components, its
    // onError and its cache() for a request that is somebody else's now.
    retire(r);
    if (isOverflow(x)) unsupported(TOO_DEEP);
    throw x;
  }
  return new Promise((resolve, reject) => {
    if (r.wire !== null) r.wire.stop = reject;
    let waiter = null; // resolver of a pending rest.next()
    const queue = [];
    let done = false;
    const pushChunk = (c) => {
      if (waiter) {
        const w = waiter;
        waiter = null;
        w({ value: c, done: false });
      } else queue.push(c);
    };
    const finish = () => {
      done = true;
      retire(r);
      if (waiter) {
        const w = waiter;
        waiter = null;
        w({ value: undefined, done: true });
      }
    };
    const rest = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
        if (done) return Promise.resolve({ value: undefined, done: true });
        return new Promise((res) => (waiter = res));
      },
      // what the renderer refused after the shell, if anything: the reason, for the caller's bookkeeping
      get refused() {
        return r.unsupported ? r.unsupported.reason : undefined;
      },
      return() {
        retire(r);
        queue.length = 0; // what was rendered and not read yet: nobody will read it
        finish();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
    // (what waits is rendered when nothing else is pending, and may be waited for itself: true when it is all there.
    // Where nothing in the browser could do without it - noClient - the first bytes wait for it too)
    const whole = () => {
      if (r.pendingAll === 0 && r.fatal === null) withState(r, () => renderWaits(r));
      return r.pendingAll === 0;
    };
    r.onProgress = () => {
      if (!r.shellSent) {
        if (r.fatal === null && r.pendingRoot === 0 && r.blockers === 0) whole();
        if (r.fatal !== null) {
          retire(r);
          reject(r.fatal.error);
          return;
        }
        if (r.pendingRoot > 0 || r.blockers > 0) return;
        if (r.wire !== null) {
          // (whether a client component draws what it was given is known when all of it was rendered, not before)
          if ((r.wire.rendered || r.wire.complete) && r.pendingAll > 0) return;
          let first;
          try {
            first = withState(r, () => flushShell(r));
            if (r.pendingAll === 0 && r.completedQueue.length === 0 && r.erroredQueue.length === 0) first += wireEnd(r);
          } catch (x) {
            retire(r);
            reject(x);
            return;
          }
          if (r.pendingAll === 0 && r.completedQueue.length === 0 && r.erroredQueue.length === 0) { done = true; retire(r); }
          resolve({ shell: first, rest });
          return;
        }
        if (r.pendingAll > 0 && options && options.noClient) {
          if (r.waits.length > 0 || options.complete) return;
          retire(r);
          reject(new Unsupported("a streamed part on a page without client code"));
          return;
        }
        const waits = r.pendingAll === 0 ? flushWaits(r) : "";
        const shell = withState(r, () => flushShell(r)) + waits;
        if (r.pendingAll === 0 && r.completedQueue.length === 0 && r.erroredQueue.length === 0) { done = true; retire(r); }
        resolve({ shell, rest });
        return;
      }
      if (r.wire !== null) {
        // (a Suspense in another's fallback is waited for with it, whatever completed meanwhile)
        if (r.fatal === null && r.blockers > 0) return;
        const text = flushLate(r);
        if (text) pushChunk(text);
        if (r.fatal !== null || r.pendingAll === 0) finish();
        return;
      }
      if (r.completedQueue.length > 0 || r.erroredQueue.length > 0) {
        for (const b of r.completedQueue) markBoundaries(b.content, r);
        pushChunk(flushLate(r));
      }
      if (whole()) {
        const waits = flushWaits(r);
        const text = flushPreloads(r) + waits;
        if (text) pushChunk(text);
        finish();
      }
    };
    r.onProgress();
  });
}

// ---------------------------------------------------------------- boot self-check (fail closed)
function internalsShapeOk() {
  const unpinned = pinReason(React.version);
  if (unpinned) return unpinned;
  if (!Internals || typeof Internals !== "object" || !("H" in Internals)) return "client internals without H";
  if (!DOMInternals || typeof DOMInternals !== "object" || !("d" in DOMInternals)) return "dom internals without d";
  const el = React.createElement("i", null);
  if (el.$$typeof !== REACT_ELEMENT_TYPE || !("props" in el) || !("type" in el)) return "element shape changed";
  const ctx = React.createContext(1);
  if (ctx.$$typeof !== REACT_CONTEXT_TYPE || !("_currentValue" in ctx) || ctx.Provider !== ctx) return "context shape changed";
  // the default, where no server renderer writes it; and a counter of this walk's own can be kept on the object
  if (ctx._currentValue2 !== 1 || !Object.isExtensible(ctx)) return "context without a second value";
  if (ctx.Consumer.$$typeof !== REACT_CONSUMER_TYPE || ctx.Consumer._context !== ctx) return "consumer shape changed";
  const memo = React.memo(() => null);
  if (memo.$$typeof !== REACT_MEMO_TYPE || typeof memo.type !== "function") return "memo shape changed";
  const fr = React.forwardRef(() => null);
  if (fr.$$typeof !== REACT_FORWARD_REF_TYPE || typeof fr.render !== "function") return "forwardRef shape changed";
  const lz = React.lazy(() => new Promise(() => {}));
  if (lz.$$typeof !== REACT_LAZY_TYPE || typeof lz._init !== "function" || !("_payload" in lz)) return "lazy shape changed";
  if (React.Suspense !== REACT_SUSPENSE_TYPE || React.Fragment !== REACT_FRAGMENT_TYPE) return "built-in type symbols changed";
  return null;
}

// what the renderer keeps between requests, for the tests that hold it bounded
const sizes = () => ({ propNames: pKey1.size, attrNames: ATTR.size, styleNames: styleNames.size });
return { PINNED_REACT, Unsupported, escapeHtml, useNativeEscape, compileHelpers, cache, RawHtml, Left, ServerRegion, ClientBound, Placed, scoping, inClient, renderToHtml, wireWord, around, drawing: () => (req === null ? null : req.owner), internalsShapeOk, sizes };
}
