// MARKUP A PARSER DOES NOT LEAVE AS IT WAS WRITTEN, on a server page with "use client" boundaries (BORGO_ENGINE=2).
//
// A <div> in a <p>, a <div> or a text directly in a <table>, a <tr> without its <tbody>, an <a> in an <a>, a
// <form> in a <form>: a browser's parser moves or drops them. Plain React finds its tree is not the document's,
// gives the page up and draws it anew from its components. A server page has no server component in the browser
// to draw from, and the markers its boundaries are found by were moved with the rest: children were lost.
//
// So what leaves the server is read once here, as it is written (survivor): the tags and what opens and closes,
// against the same closed table React's development build checks (validateDOMNesting, react-dom 19.3.1). A part
// of the page that holds no such nesting - every healthy page - goes out as it is. One that does goes out
// followed by a script that puts it back as it was written, by the DOM's own calls, which nest whatever they are
// told to: before any module of the page runs, the document is the one the server meant, and it hydrates as a
// page hydrated whole by React ends up after its redraw. The markup is sent twice for that part, and only for it;
// the page's entry holds none of this.
//
// RAW HTML (dangerouslySetInnerHTML) is the app's own and is no tree of the server's: what it holds is put back by
// innerHTML, as React does it. Where it is not whole - an end tag too many, an element or a comment left open - it
// would close or swallow what follows in the document, so it is not written into the markup at all (raw, below:
// it crosses in an attribute, which is inert) and is set by innerHTML before the page runs. That is what React
// ends with after its redraw; without scripts the element is empty, which a development server says.
import { scriptJson } from "./util";

export type Offence = { tag: string; in: string; child: boolean };

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
const RAWTEXT = /^(?:script|style|textarea|title|xmp|iframe|noembed|noframes|noscript|plaintext)$/;
const set = (words: string) => new Set(words.split(" "));
// (react-dom: specialTags, inScopeTags, and the tags that close a <p>)
const SPECIAL = set(
  "address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input isindex li link listing main marquee menu menuitem meta nav noembed noframes noscript object ol p param plaintext pre script section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp",
);
const IN_SCOPE = set("applet caption html table td th marquee object select template foreignObject desc title");
const CLOSES_P = set(
  "address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p section summary ul pre listing table hr xmp h1 h2 h3 h4 h5 h6 form",
);
const HEADING = /^h[1-6]$/;
// an end tag that may be left out: what is open of these when something around them ends, ends with it
const IMPLIED = set("dd dt li option optgroup p rb rp rt rtc tbody td tfoot th thead tr caption colgroup");
// (beyond React's table, which says nothing of them: what a parser takes out of an <svg> or a <math>, and what it
// may drop in a <select>. More than is moved is no harm - a part put back as it was written is the same part)
const BREAKS_OUT = set(
  "b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var",
);
const TEXTLESS = /^(?:tr|tbody|thead|tfoot|colgroup|table)$/;
// the ones a search up the open elements is made for, and only while one of them is open
const WATCHED = /^(?:p|form|li|dd|dt|a|button|nobr|svg|math)$/;

// react-dom, isTagValidWithParent - `parent` undefined: not known (the content of a <template>)
function validWithParent(tag: string, parent: string | undefined): boolean {
  switch (parent) {
    case "tr":
      return tag === "th" || tag === "td" || tag === "style" || tag === "script" || tag === "template";
    case "tbody":
    case "thead":
    case "tfoot":
      return tag === "tr" || tag === "style" || tag === "script" || tag === "template";
    case "colgroup":
      return tag === "col" || tag === "template";
    case "table":
      return tag === "caption" || tag === "colgroup" || tag === "tbody" || tag === "tfoot" || tag === "thead" || tag === "style" || tag === "script" || tag === "template";
    case "head":
      return /^(?:base|basefont|bgsound|link|meta|title|noscript|noframes|style|script|template)$/.test(tag);
    case "frameset":
      return tag === "frame";
    case "select":
      return /^(?:option|optgroup|hr|script|template)$/.test(tag);
  }
  if (HEADING.test(tag)) return !(parent && HEADING.test(parent));
  switch (tag) {
    case "rp":
    case "rt":
      return !(parent && /^(?:dd|dt|li|option|optgroup|p|rp|rt)$/.test(parent));
    case "caption":
    case "col":
    case "colgroup":
    case "frameset":
    case "frame":
    case "tbody":
    case "td":
    case "tfoot":
    case "th":
    case "thead":
    case "tr":
    case "head":
    case "html":
    case "body":
      return parent === undefined;
  }
  return true;
}

type Open = { tag: string; at: number; f: number };
// What a tag is, in one number, looked up once per name: whether anything at all is to be asked when it opens
const F_PARENT = 1; // says what may stand directly in it
const F_CHILD = 2; // may stand only in some
const F_UNDER_P = 4; // may not stand anywhere under a <p>, an <li>, a <dd> or <dt>, one of its own kind, an <svg>
const F_UNDER_LI = 128;
const F_UNDER_DL = 256;
const F_UNDER_OWN = 512;
const F_UNDER_SVG = 1024;
const F_WATCHED = 8;
const F_VOID = 16;
const F_RAWTEXT = 32;
const F_TEXTLESS = 64;
const flagsOf = new Map<string, number>();
const CHILD = /^(?:h[1-6]|rp|rt|caption|col|colgroup|frameset|frame|tbody|td|tfoot|th|thead|tr|head|html|body)$/;
const PARENT = /^(?:tr|tbody|thead|tfoot|colgroup|table|head|frameset|select)$/;
const flags = (tag: string): number => {
  let f = flagsOf.get(tag);
  if (f === undefined) {
    f =
      (PARENT.test(tag) ? F_PARENT : 0) |
      (CHILD.test(tag) ? F_CHILD : 0) |
      (CLOSES_P.has(tag) ? F_UNDER_P : 0) |
      (tag === "li" ? F_UNDER_LI : 0) |
      (tag === "dd" || tag === "dt" ? F_UNDER_DL : 0) |
      (/^(?:a|button|nobr|form)$/.test(tag) ? F_UNDER_OWN : 0) |
      (BREAKS_OUT.has(tag) ? F_UNDER_SVG : 0) |
      (WATCHED.test(tag) || tag === "template" ? F_WATCHED : 0) |
      (VOID.test(tag) ? F_VOID : 0) |
      (RAWTEXT.test(tag) ? F_RAWTEXT : 0) |
      (TEXTLESS.test(tag) ? F_TEXTLESS : 0);
    // (names are data where raw HTML is: remembered up to a number of them, and worked out again past it)
    if (flagsOf.size < 4096) flagsOf.set(tag, f);
  }
  return f;
};

// What is wrong with `tag` where it is about to stand, and under which open element (its place among them)
function offence(tag: string, stack: Open[], counts: Record<string, number>, root: string): [Offence, number] | null {
  // (what a <template> holds is parsed on its own: nothing around it is its parent or its ancestor)
  let floor = 0;
  if (counts.template) for (floor = stack.length; floor > 0 && stack[floor - 1]!.tag !== "template"; floor--);
  const top = stack.length - 1;
  const parent = top < floor ? (floor ? undefined : root) : stack[top]!.tag;
  if (tag === "#text") return parent && TEXTLESS.test(parent) ? [{ tag, in: parent, child: true }, top] : null;
  if (!validWithParent(tag, parent)) return [{ tag, in: parent ?? root, child: true }, top];
  const up = (wanted: (t: string) => boolean, stops: (t: string) => boolean): number => {
    for (let i = top; i >= floor; i--) {
      const t = stack[i]!.tag;
      if (wanted(t)) return i;
      if (stops(t)) return -1;
    }
    return -1;
  };
  let at = -1;
  if ((counts.svg || counts.math) && BREAKS_OUT.has(tag)) at = up((t) => t === "svg" || t === "math", (t) => t === "foreignObject" || t === "desc" || t === "title" || t === "annotation-xml");
  if (at < 0 && tag === "form" && counts.form) at = up((t) => t === "form", () => false);
  if (at < 0 && counts.p && CLOSES_P.has(tag)) at = up((t) => t === "p", (t) => t === "button" || IN_SCOPE.has(t));
  if (at < 0 && tag === "li" && counts.li) at = up((t) => t === "li", (t) => SPECIAL.has(t) && t !== "address" && t !== "div" && t !== "p");
  if (at < 0 && (tag === "dd" || tag === "dt") && (counts.dd || counts.dt)) at = up((t) => t === "dd" || t === "dt", (t) => SPECIAL.has(t) && t !== "address" && t !== "div" && t !== "p");
  if (at < 0 && (tag === "a" || tag === "button" || tag === "nobr") && counts[tag]) at = up((t) => t === tag, (t) => IN_SCOPE.has(t));
  return at < 0 ? null : [{ tag, in: stack[at]!.tag, child: false }, at];
}

// React's own words for it (validateDOMNesting, validateTextNesting)
export function nestingMessage(o: Offence): string {
  if (o.tag === "#text") return `In HTML, text nodes cannot be a child of <${o.in}>.`;
  if (o.child) return `In HTML, <${o.tag}> cannot be a child of <${o.in}>.${o.in === "table" && o.tag === "tr" ? " Add a <tbody>, <thead> or <tfoot> to your code to match the DOM tree generated by the browser." : ""}`;
  return `In HTML, <${o.tag}> cannot be a descendant of <${o.in}>.`;
}

// <name attributes>, the attributes with their quotes: a ">" in a value does not end the tag
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
// where the end tag of an element whose content is a text begins, from `from`: "</" + the name in any capitals,
// then a space, a "/" or the ">". Walked by hand (no expression is made of a name)
const closerAt = (html: string, tag: string, from: number): number => {
  for (let at = html.indexOf("</", from); at >= 0; at = html.indexOf("</", at + 2)) {
    const after = html.charCodeAt(at + 2 + tag.length);
    if ((after === 62 || after === 47 || after === 32 || (after >= 9 && after <= 13)) && html.slice(at + 2, at + 2 + tag.length).toLowerCase() === tag) return at;
  }
  return -1;
};

type Step =
  | { is: "text"; from: number; to: number }
  | { is: "comment"; data: string }
  | { is: "open"; name: string; tag: string; attrs: string; closed: boolean; text?: string }
  | { is: "close"; tag: string };

// One token of `html` from `pos`: [what it is, where the next begins], or null where the text ends inside one
function token(html: string, pos: number, foreign: boolean): [Step, number] | null {
  const lt = html.indexOf("<", pos);
  if (lt !== pos) return [{ is: "text", from: pos, to: lt < 0 ? html.length : lt }, lt < 0 ? html.length : lt];
  const c = html.charCodeAt(lt + 1);
  if (c === 33) {
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      return end < 0 ? null : [{ is: "comment", data: html.slice(lt + 4, end) }, end + 3];
    }
    // (not yet known to be a comment or not: "<!", "<!-" at the end of what was read)
    if (html.length - lt < 4) return null;
    // (in an <svg>, <![CDATA[ begins a text that ends at ]]> and not at the first ">": not read here)
    if (foreign && html.startsWith("<![", lt)) return [{ is: "open", name: "plaintext", tag: "plaintext", attrs: "", closed: true }, html.length];
    const end = html.indexOf(">", lt);
    return end < 0 ? null : [{ is: "comment", data: html.slice(lt + 2, end) }, end + 1];
  }
  // (<?...> is a comment to a parser of HTML, up to the first ">")
  if (c === 63) {
    const end = html.indexOf(">", lt);
    return end < 0 ? null : [{ is: "comment", data: html.slice(lt + 1, end) }, end + 1];
  }
  if (c === 47) {
    const end = html.indexOf(">", lt);
    if (end < 0) return null;
    const name = html.slice(lt + 2, end).trim();
    return [{ is: "close", tag: foreign ? name : name.toLowerCase() }, end + 1];
  }
  // (a "<" that begins no tag is a text)
  if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) return lt + 1 >= html.length ? null : [{ is: "text", from: lt, to: lt + 1 }, lt + 1];
  // (the name up to a space, a "/" or the ">", then the attributes with their values in quotes, up to the ">" -
  // walked by hand: an expression for it cost the square of a text of "<s<s<s" that raw HTML may hold)
  const length = html.length;
  let at = lt + 2;
  for (; at < length; at++) {
    const ch = html.charCodeAt(at);
    if (ch === 62 || ch === 47 || ch === 32 || (ch >= 9 && ch <= 13)) break;
  }
  let gt = at;
  for (; gt < length; gt++) {
    const ch = html.charCodeAt(gt);
    if (ch === 62) break;
    if (ch === 34 || ch === 39) {
      gt = html.indexOf(ch === 34 ? '"' : "'", gt + 1);
      if (gt < 0) return null;
    }
  }
  if (gt >= length) return null;
  const name = html.slice(lt + 1, at);
  const tag = foreign ? name : name.toLowerCase();
  let attrs = html.slice(at, gt);
  const slash = attrs.endsWith("/");
  if (slash) attrs = attrs.slice(0, -1);
  let next = gt + 1;
  // (in an <svg> a tag closes itself; in HTML only the ones that hold nothing do, whatever is written)
  if (VOID.test(tag) || (slash && foreign)) return [{ is: "open", name, tag, attrs, closed: true }, next];
  if (!foreign && RAWTEXT.test(tag)) {
    const found = closerAt(html, tag, next);
    if (found < 0) return null;
    const end = html.indexOf(">", found);
    if (end < 0) return null;
    const text = html.slice(next, found);
    next = end + 1;
    return [{ is: "open", name, tag, attrs, closed: true, text }, next];
  }
  return [{ is: "open", name, tag, attrs, closed: false }, next];
}
// (an end tag names what it closes whatever its capitals: </foreignObject> is read where HTML is read again)
const same = (open: string, closing: string): boolean => open === closing || open.toLowerCase() === closing.toLowerCase();
const isForeign = (counts: Record<string, number>, stack: { tag: string }[]): boolean => {
  if (!counts.svg && !counts.math) return false;
  for (let i = stack.length - 1; i >= 0; i--) {
    const t = stack[i]!.tag;
    if (t === "svg" || t === "math") return true;
    if (t === "foreignObject" || t === "desc" || t === "title" || t === "annotation-xml") return false;
  }
  return false;
};

// Is this raw HTML whole: nothing in it closes what it did not open, and nothing is left open that would take in
// what follows it (an element whose end tag may be left out is closed by whatever ends around it)
export function contained(html: string): boolean {
  const stack: { tag: string }[] = [];
  const counts: Record<string, number> = {};
  for (let pos = 0; pos < html.length; ) {
    const got = token(html, pos, isForeign(counts, stack));
    if (!got) return false;
    const [step, next] = got;
    pos = next;
    if (step.is === "open" && !step.closed) {
      stack.push({ tag: step.tag });
      if (step.tag === "svg" || step.tag === "math") counts[step.tag] = (counts[step.tag] ?? 0) + 1;
    } else if (step.is === "close") {
      let i = stack.length - 1;
      while (i >= 0 && !same(stack[i]!.tag, step.tag) && IMPLIED.has(stack[i]!.tag)) i--;
      if (i < 0 || !same(stack[i]!.tag, step.tag)) return false;
      for (let j = stack.length - 1; j >= i; j--) if (stack[j]!.tag === "svg" || stack[j]!.tag === "math") counts[stack[j]!.tag]!--;
      stack.length = i;
    }
  }
  return stack.every((open) => IMPLIED.has(open.tag));
}

// THE ATTRIBUTE AND THE COMMENT CARRY THE RENDER'S TOKEN (boundaries.ts, boundaryToken). What sets an element's
// content from an attribute must not be something data can ask for: an attribute named data-* passes most
// sanitizers, and raw HTML of a visitor's, sanitized, could carry one. The name ends in what this render drew at
// random, as the markers of its boundaries do, so only an element the server itself wrote is filled
export const rawAttr = (token: string): string => "data-borgo-raw-" + token;

// The part as it was written, for the script that puts it back: a text is a string (as written, its entities for
// the browser to read), a comment [8, data], an element [name, attributes or 0, ...what it holds]; what a
// <script> or a <style> holds [3, text]; raw HTML [1, html]
function treeOf(html: string, raws: ReadonlySet<string>): unknown[] {
  const root: unknown[] = [];
  const stack: { tag: string; node: unknown[] }[] = [];
  const counts: Record<string, number> = {};
  let into = root;
  for (let pos = 0; pos < html.length; ) {
    const got = token(html, pos, isForeign(counts, stack));
    if (!got) break;
    const [step, next] = got;
    pos = next;
    if (step.is === "text") into.push(html.slice(step.from, step.to));
    else if (step.is === "comment") into.push([8, step.data]);
    else if (step.is === "close") {
      let i = stack.length - 1;
      while (i >= 0 && !same(stack[i]!.tag, step.tag)) i--;
      if (i < 0) continue;
      for (let j = stack.length - 1; j >= i; j--) if (WATCHED.test(stack[j]!.tag)) counts[stack[j]!.tag]!--;
      stack.length = i;
      into = i ? stack[i - 1]!.node : root;
    } else {
      // (no name of an attribute is a name of the object's own: a list of names and nothing else)
      const attrs: Record<string, string> = Object.create(null);
      let any = false;
      // (an attribute of an <svg> keeps its capitals - viewBox - as its tags do)
      const cased = step.tag === "svg" || step.tag === "math" || isForeign(counts, stack);
      ATTR.lastIndex = 0;
      for (let m; (m = ATTR.exec(step.attrs)); ) {
        const key = cased ? m[1]! : m[1]!.toLowerCase();
        if (!(key in attrs)) attrs[key] = m[2] ?? m[3] ?? m[4] ?? "";
        any = true;
      }
      const node: unknown[] = [step.name, any ? attrs : 0];
      into.push(node);
      if (step.text !== undefined) {
        const text = step.tag === "textarea" && step.text[0] === "\n" ? step.text.slice(1) : step.text;
        if (text) node.push(step.tag === "textarea" || step.tag === "title" ? text : [3, text]);
      }
      if (step.closed) continue;
      stack.push({ tag: step.tag, node });
      if (WATCHED.test(step.tag)) counts[step.tag] = (counts[step.tag] ?? 0) + 1;
      into = node;
      // raw HTML, where the server said it wrote some: all of it, up to the end of the element it stands in
      let raw = "";
      for (const r of raws) if (r.length > raw.length && html.startsWith(r, pos) && html.startsWith("</" + step.name, pos + r.length)) raw = r;
      if (raw) {
        node.push([1, raw]);
        pos += raw.length;
      } else if ((step.tag === "pre" || step.tag === "listing") && html[pos] === "\n") pos++;
    }
  }
  return root;
}

// What runs in the browser, in the script that follows such a part: the nodes between the comment the part begins
// with and the script are taken away, and the part is made as it was written - made first, whole, and only then
// put in the place of what was parsed: a name the DOM refuses leaves the document as it was. Then raw HTML that
// was kept out of the markup is set. The script and the comment are gone when it has run
// (a <script> is made the way React makes one, so that it does not run a second time; an attribute's value and a
// text are read as the browser reads them, through a <textarea>)
const REBUILD = `function(t,K,m){var R="data-borgo-raw-"+K,d=document,s=d.currentScript,p=s.parentNode,a=d.createElement("textarea"),N={svg:"http://www.w3.org/2000/svg",math:"http://www.w3.org/1998/Math/MathML"},X="http://www.w3.org/1999/xlink",u=function(v){return v.indexOf("&")<0?v:(a.innerHTML=v,a.value)},b=function(n,q){if(typeof n=="string")return d.createTextNode(u(n));if(n[0]===8)return d.createComment(n[1]);if(n[0]===3)return d.createTextNode(n[1]);var g=n[0],e,k,v,i,c;q=N.hasOwnProperty(g)?N[g]:q;if(q)e=d.createElementNS(q,g);else if(g=="script"){e=d.createElement("div");e.innerHTML="<script><\\/script>";e=e.firstChild}else e=d.createElement(g);for(k in n[1]){v=u(n[1][k]);k.indexOf("xlink:")?e.setAttribute(k,v):e.setAttributeNS(X,k,v)}c=g=="template"&&!q?e.content:e;if(/^(foreignObject|desc|title)$/.test(g))q=0;for(i=2;i<n.length;i++)n[i][0]===1?e.innerHTML=n[i][1]:c.appendChild(b(n[i],q));return e},f=d.createDocumentFragment(),x=s.previousSibling,y,i;try{if(t){for(y=x;y&&!(y.nodeType==8&&y.data=="~n."+K);)y=y.previousSibling;if(y){for(i=0;i<t.length;i++)f.appendChild(b(t[i]));for(;x;x=i){i=x.previousSibling;p.removeChild(x);if(x==y)break}p.insertBefore(f,s)}}}catch(e){}for(x of d.querySelectorAll("["+R+"]")){y=x.getAttribute(R);x.removeAttribute(R);x.innerHTML=y}m&&console.error(m);p.removeChild(s)}`;

export type Survivor = { push(text: string): string; end(): string };

// The page's markup, as it leaves: push what was written, send what comes back. A part is held until everything
// it opened is closed - a shell, a part that arrives later - and goes out as it is, or with what puts it back.
// `raws`: the raw HTML the server wrote into the markup (boundaries.ts, raw). `say`: told once of the first thing
// found, in React's words. `root`: the tag of the element the page stands in
// `token`: the render's, asked when a part leaves (a page handed from one renderer to the other draws another)
// (`slow`: every token read the long way - for the test that holds the two readings against each other)
export function survivor(on: { raws?: ReadonlySet<string>; token?: () => string; nonceAttr?: string; say?: (message: string) => void; dev?: boolean; root?: string; slow?: boolean } = {}): Survivor {
  const drawn = (): string => on.token?.() ?? "";
  const raws = on.raws ?? new Set<string>();
  const root = on.root ?? "div";
  let buf = "";
  let pos = 0;
  let stack: Open[] = [];
  let counts: Record<string, number> = {};
  let bad: Offence | undefined;
  let fill = false;
  // an end tag was left out, outside raw HTML the server knows of: what was written there is not known for sure
  let unsure = false;
  let broken = false;
  let waiting = false;
  let said = false;
  const say = (message: string): void => {
    if (!said) on.say?.(message);
    said = true;
  };
  // is what is being read now inside raw HTML that the open element `from`, or one around it, holds
  const inRaw = (from: number): boolean => {
    for (let i = from; i >= 0; i--) for (const r of raws) if (r && stack[i]!.at + r.length > pos && buf.startsWith(r, stack[i]!.at)) return true;
    return false;
  };
  // how many of the watched are open: with none, and under a parent that says nothing of its children, a tag
  // that may stand anywhere is asked nothing
  let watched = 0;
  const opened = (tag: string, f: number, attrsFrom: number, gt: number, next: number, closed: boolean): void => {
    if (!fill && gt - attrsFrom > 24 && buf.slice(attrsFrom, gt).includes(rawAttr(drawn()) + "=")) fill = true;
    const top = stack.length ? stack[stack.length - 1]! : undefined;
    if (
      !bad &&
      ((f & F_CHILD) !== 0 ||
        (top !== undefined && (top.f & F_PARENT) !== 0) ||
        (watched > 0 &&
          (((f & F_UNDER_P) !== 0 && counts.p! > 0) ||
            ((f & F_UNDER_LI) !== 0 && counts.li! > 0) ||
            ((f & F_UNDER_DL) !== 0 && (counts.dd! > 0 || counts.dt! > 0)) ||
            ((f & F_UNDER_OWN) !== 0 && counts[tag]! > 0) ||
            ((f & F_UNDER_SVG) !== 0 && (counts.svg! > 0 || counts.math! > 0)))))
    ) {
      const found = offence(tag, stack, counts, root);
      // (inside raw HTML, under an element of that same raw HTML: the app's own, and it stays where it is)
      if (found && !inRaw(found[1] - 1)) bad = found[0];
    }
    if (!closed) {
      stack.push({ tag, at: next, f });
      if (f & F_WATCHED) {
        counts[tag] = (counts[tag] ?? 0) + 1;
        watched++;
      }
    }
  };
  const closedTo = (i: number): void => {
    if (i < stack.length - 1 && !unsure && !inRaw(i)) unsure = true;
    for (let j = stack.length - 1; j >= i; j--) {
      const open = stack[j]!;
      if (open.f & F_WATCHED) {
        counts[open.tag]!--;
        watched--;
      }
    }
    stack.length = i;
  };
  const scan = (): void => {
    waiting = false;
    const length = buf.length;
    while (pos < length) {
      const lt = buf.indexOf("<", pos);
      const top = stack.length ? stack[stack.length - 1]! : undefined;
      if (lt !== pos && !bad && top !== undefined && top.f & F_TEXTLESS && /\S/.test(buf.slice(pos, lt < 0 ? length : lt))) {
        const found = offence("#text", stack, counts, root);
        if (found && !inRaw(found[1] - 1)) bad = found[0];
      }
      if (lt < 0) {
        pos = length;
        return;
      }
      const c = buf.charCodeAt(lt + 1);
      // THE TWO THAT ARE NEARLY ALL OF A PAGE, read in place: an end tag that closes what is open, and a tag of
      // HTML with its attributes. Everything else - a comment, an <svg> and what it holds, a tag whose content is
      // a text, an end tag that closes something else - is read by `token`, one at a time
      if (on.slow !== true && c === 47 && top !== undefined && buf.startsWith(top.tag, lt + 2) && buf.charCodeAt(lt + 2 + top.tag.length) === 62) {
        if (top.f & F_WATCHED) {
          counts[top.tag]!--;
          watched--;
        }
        stack.length--;
        pos = lt + 3 + top.tag.length;
        continue;
      }
      if (on.slow !== true && c >= 97 && c <= 122 && !counts.svg && !counts.math) {
        let i = lt + 2;
        let ch = buf.charCodeAt(i);
        // (the name: small letters, digits and a hyphen - any other is read the long way)
        while ((ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 45) ch = buf.charCodeAt(++i);
        if (i >= length) {
          waiting = true;
          return;
        }
        if (ch === 62 || ch === 32 || ch === 47) {
          let gt = i;
          let plain = true;
          for (; gt < length; gt++) {
            const at = buf.charCodeAt(gt);
            if (at === 62) break;
            if (at === 34) {
              // (a value in its quotes, whatever it holds)
              gt = buf.indexOf('"', gt + 1);
              if (gt < 0) gt = length;
            } else if (at === 39 || at === 60) plain = false;
          }
          if (gt >= length) {
            waiting = true;
            return;
          }
          const tag = buf.slice(lt + 1, i);
          const f = flags(tag);
          if (plain && !(f & F_RAWTEXT) && tag !== "svg" && tag !== "math") {
            opened(tag, f, i, gt, gt + 1, (f & F_VOID) !== 0);
            pos = gt + 1;
            continue;
          }
        }
      }
      const got = token(buf, lt, isForeign(counts, stack));
      if (!got) {
        pos = lt;
        waiting = true;
        return;
      }
      const [step, next] = got;
      if (step.is === "open") {
        // (in an <svg> or a <math>, a tag that HTML reads as text, or that a parser takes out of there: what follows
        // it is read by rules this reading does not have. Said, and never put back by a guess - a text taken for a
        // tag would be made an element)
        if (!unsure && (RAWTEXT.test(step.tag.toLowerCase()) || BREAKS_OUT.has(step.tag.toLowerCase())) && isForeign(counts, stack) && !inRaw(stack.length - 1)) unsure = true;
        if (!fill && step.attrs.includes(rawAttr(drawn()) + "=")) fill = true;
        opened(step.tag, flags(step.tag), 0, 0, next, step.closed);
      } else if (step.is === "close") {
        let i = stack.length - 1;
        while (i >= 0 && !same(stack[i]!.tag, step.tag) && IMPLIED.has(stack[i]!.tag)) i--;
        if (i < 0 || !same(stack[i]!.tag, step.tag)) {
          broken = true;
          return;
        }
        closedTo(i);
      }
      pos = next;
    }
  };
  const tail = (tree: unknown[] | 0, message: string | undefined): string => `<script${on.nonceAttr ?? ""}>(${REBUILD})(${scriptJson(tree)},${scriptJson(drawn())}${on.dev && message ? "," + scriptJson(message) : ""})</script>`;
  const UNBALANCED =
    "borgo: the markup of this page closes an element it did not open, or leaves one open - raw HTML (dangerouslySetInnerHTML) that a client component wrote, most likely. A browser moves what follows it, and client components after it may not be found. Make the HTML whole.";
  const release = (): string => {
    let out = buf;
    if (bad) {
      const message = nestingMessage(bad) + "\nA browser's parser moves or drops it. borgo sent this part of the page twice and put it back as it was written before the page ran: correct the markup.";
      say(message);
      if (unsure) say(UNBALANCED);
      else out = "<!--~n." + drawn() + "-->" + buf + tail(treeOf(buf, raws), message);
    } else if (fill) {
      const message = "borgo: raw HTML (dangerouslySetInnerHTML) on this page closes an element it did not open, or leaves one open. It was kept out of the markup and set once the page loaded: without scripts its element is empty. Make the HTML whole.";
      say(message);
      out = buf + tail(0, message);
    }
    buf = "";
    pos = 0;
    bad = undefined;
    fill = unsure = false;
    return out;
  };
  return {
    push(text) {
      if (broken) return text;
      buf += text;
      scan();
      if (broken) {
        say(UNBALANCED);
        const out = buf;
        buf = "";
        return out;
      }
      return !waiting && stack.length === 0 ? release() : "";
    },
    end() {
      if (broken || !buf) return "";
      // (what is left open at the very end, or cut inside a tag: nothing follows it in the page's part)
      if (waiting || !stack.every((open) => IMPLIED.has(open.tag))) {
        say(UNBALANCED);
        const out = buf;
        buf = "";
        return out;
      }
      stack = [];
      counts = {};
      return release();
    },
  };
}

// ...and a stream of it, as react-dom/server and borgo's renderer hand a page over
export function surviving<T extends ReadableStream<Uint8Array>>(rendered: T, on: Parameters<typeof survivor>[0]): T {
  const part = survivor(on);
  const reader = rendered.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const out = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const step = await reader.read();
          if (step.done) {
            const last = part.push(decoder.decode()) + part.end();
            if (last) controller.enqueue(encoder.encode(last));
            controller.close();
            return;
          }
          const text = part.push(decoder.decode(step.value, { stream: true }));
          if (text) {
            controller.enqueue(encoder.encode(text));
            return;
          }
        }
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return Object.assign(out, { ...(rendered as unknown as Record<string, unknown>) }) as unknown as T;
}

// Raw HTML an element is given, where the server writes the element (boundaryLayers, raw): whole, it is written as
// it is and remembered; not whole, it crosses in an attribute and the element is written empty
export function rawProps(type: string, props: Record<string, unknown>, raws: Set<string>, token: string): Record<string, unknown> {
  const inner = props.dangerouslySetInnerHTML as { __html?: unknown } | null | undefined;
  const html = inner && typeof inner === "object" ? inner.__html : undefined;
  if (typeof html !== "string" || !html || RAWTEXT.test(type)) return props;
  if (contained(html)) {
    raws.add(html);
    return props;
  }
  const { dangerouslySetInnerHTML: _, ...rest } = props;
  return { ...rest, [rawAttr(token)]: html };
}
