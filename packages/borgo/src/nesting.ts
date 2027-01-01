// MARKUP A PARSER DOES NOT LEAVE AS IT WAS WRITTEN, said in development while it is written.
//
// A <div> in a <p>, a <div> or a text directly in a <table>, a <tr> without its <tbody>, an <a> in an <a>, a
// <form> in a <form>: a browser's parser moves or drops them, and on a server page with "use client" boundaries
// (BORGO_ENGINE=2) the client component they stand in is then left as the browser parsed it, without its code
// (boundary-runtime.js, scan). So a development server says it where the page is written: of every tag the
// RENDERER ITSELF writes, as it opens it, against the closed table React's development build checks
// (validateDOMNesting, react-dom 19.3.1), in React's words.
//
// NOTHING HERE READS HTML. The first form of this file read the page's own markup back into a tree and sent a
// script that rebuilt it: wherever that reader saw a tag where a browser's parser sees a text, bytes of the
// page's data became live elements under the page's nonce (security review, note 52, N-1). A second reader of
// HTML that must agree with every browser's parser cannot be made safe by fixing the places found; it is gone,
// and no code of borgo's makes a node of bytes it read back. What raw HTML (dangerouslySetInnerHTML) holds is
// therefore not known here: where it is not whole, the browser's half says so when it finds the nodes moved.

export type Offence = { tag: string; in: string; child: boolean };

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
const TEXTLESS = /^(?:tr|tbody|thead|tfoot|colgroup|table)$/;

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

// What is wrong with `tag` where it is about to stand: `open`, the elements open around it as far as they are
// known, the innermost last (none known: nothing is said of where it stands). "#text": a text a parser moves
function offence(tag: string, open: readonly string[]): Offence | null {
  // (what a <template> holds is parsed on its own: nothing around it is its parent or its ancestor)
  const floor = open.lastIndexOf("template") + 1;
  const top = open.length - 1;
  const parent = top < floor ? undefined : open[top]!;
  if (tag === "#text") return parent && TEXTLESS.test(parent) ? { tag, in: parent, child: true } : null;
  if (parent !== undefined && !validWithParent(tag, parent)) return { tag, in: parent, child: true };
  const up = (wanted: (t: string) => boolean, stops: (t: string) => boolean): string | null => {
    for (let i = top; i >= floor; i--) {
      const t = open[i]!;
      if (wanted(t)) return t;
      if (stops(t)) return null;
    }
    return null;
  };
  const listed = (t: string) => SPECIAL.has(t) && t !== "address" && t !== "div" && t !== "p";
  const under =
    (tag === "form" ? up((t) => t === "form", () => false) : null) ??
    (CLOSES_P.has(tag) ? up((t) => t === "p", (t) => t === "button" || IN_SCOPE.has(t)) : null) ??
    (tag === "li" ? up((t) => t === "li", listed) : null) ??
    (tag === "dd" || tag === "dt" ? up((t) => t === "dd" || t === "dt", listed) : null) ??
    (tag === "a" || tag === "button" || tag === "nobr" ? up((t) => t === tag, (t) => IN_SCOPE.has(t)) : null);
  return under === null ? null : { tag, in: under, child: false };
}

// React's own words for it (validateDOMNesting, validateTextNesting)
export function nestingMessage(o: Offence): string {
  if (o.tag === "#text") return `In HTML, text nodes cannot be a child of <${o.in}>.`;
  if (o.child) return `In HTML, <${o.tag}> cannot be a child of <${o.in}>.${o.in === "table" && o.tag === "tr" ? " Add a <tbody>, <thead> or <tfoot> to your code to match the DOM tree generated by the browser." : ""}`;
  return `In HTML, <${o.tag}> cannot be a descendant of <${o.in}>.`;
}

// a text a parser leaves where it stands in a table part: nothing but the five characters HTML calls a space
const MOVED_TEXT = /[^\t\n\f\r ]/;

// What a renderer calls for every element it writes: watch(type, props, true) as it opens it, watch(type, props,
// false) when what it holds is written. `say` is told of each nesting once per page, in React's words, with the
// elements it stands in. A PART WRITTEN LATER (a component that waited) is written when the elements around it
// are long over: the renderer asks for them as it sets the part aside - open() - and gives them back as it takes
// the part up again - resume(them) - so what it writes is held against what stands around it in the document.
// (One limit: a part that waits a second time, further in, is taken up from there with the elements of its
// first wait - those opened between the two are not in the list, and what only they forbid is not said.)
export interface NestingWatch {
  (type: string, props: { children?: unknown }, opens: boolean): void;
  open(): string[];
  resume(open: string[]): void;
}
export function nestingWatch(say: (message: string) => void): NestingWatch {
  let open: string[] = [];
  const told = new Set<string>();
  const tell = (o: Offence | null) => {
    if (!o) return;
    const message = nestingMessage(o) + " A browser moves it when it reads the page: a client component around it may be left without its code.\n    in " + [...open].reverse().map((t) => `<${t}>`).join(" in ");
    if (!told.has(message)) told.add(message), say(message);
  };
  const watch: NestingWatch = (type, props, opens) => {
    if (!opens) return void open.pop();
    tell(offence(type, open));
    open.push(type);
    if (TEXTLESS.test(type)) {
      const children = props.children;
      for (const child of Array.isArray(children) ? children : [children]) if ((typeof child === "string" || typeof child === "number") && MOVED_TEXT.test(String(child))) tell(offence("#text", open));
    }
  };
  watch.open = () => open.slice();
  watch.resume = (was) => void (open = was.slice());
  return watch;
}
