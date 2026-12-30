// Two drawings of one page - Intarsio's and react-dom/server's - held against each other: where they part, if they
// do. Under borgo dev alone (second-drawing.ts). What a renderer writes is read as elements and texts, because the
// same page is not the same bytes twice: a part that waited is sent after the page and put in its place by a script,
// a nonce is one answer's, the comments between texts are the renderer's own.

type El = { tag: string; open: string; kids: Node[]; parent: El | null };
type Node = El | { text: string } | { comment: string };
export type Difference = {
  // the elements it is in: "main > ul > li (2)"
  at: string;
  ours: string;
  react: string;
};

const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const RAW = new Set(["script", "style", "textarea", "title"]);
const isEl = (node: Node | undefined): node is El => node !== undefined && "tag" in node;

const OPENS = /<(?:!--|!doctype|\/?[a-zA-Z])/gi;
const NAME = /[^\s/>]*/y;
const ENDS = new Map([...RAW].map((tag) => [tag, new RegExp(`</${tag}`, "gi")]));

// `odd`: markup of the app's own (dangerouslySetInnerHTML) that opens what it does not close, or closes what it did
// not open: what comes after it cannot be told apart by reading. Each character is looked at a fixed number of times:
// what nothing closes ends the reading, and is not looked for again from the next tag on
function read(html: string): { root: El; odd: boolean } {
  const root: El = { tag: "", open: "", kids: [], parent: null };
  let at = root;
  let odd = false;
  let done = 0;
  const text = (upTo: number) => void (upTo > done && at.kids.push({ text: html.slice(done, upTo) }));
  // where a tag ends, past the > in its attributes; 0: nowhere
  const closed = (from: number): number => {
    for (let i = from; i < html.length; i++) {
      const at = html.charCodeAt(i);
      if (at === 62) return i + 1;
      if (at === 34 && (i = html.indexOf('"', i + 1)) < 0) return 0;
    }
    return 0;
  };
  OPENS.lastIndex = 0;
  for (let m = OPENS.exec(html); m; m = OPENS.exec(html)) {
    const from = m.index;
    const comment = m[0] === "<!--";
    const over = comment ? html.indexOf("-->", from + 4) : closed(from + m[0].length);
    if (over <= 0) {
      odd = true;
      break;
    }
    text(from);
    const ends = comment ? over + 3 : over;
    done = OPENS.lastIndex = ends;
    if (comment) {
      at.kids.push({ comment: html.slice(from + 4, ends - 3) });
      continue;
    }
    if (m[0][1] === "!") continue;
    const closes = m[0][1] === "/";
    NAME.lastIndex = from + (closes ? 2 : 1);
    const tag = NAME.exec(html)![0].toLowerCase();
    if (closes) {
      let up: El | null = at;
      while (up && up.tag !== tag) up = up.parent;
      if (!up || up !== at) odd = true;
      if (up?.parent) at = up.parent;
      continue;
    }
    const el: El = { tag, open: html.slice(from, ends), kids: [], parent: at };
    at.kids.push(el);
    const end = ENDS.get(tag);
    if (VOID.has(tag) || (!end && el.open.endsWith("/>"))) continue;
    if (!end) {
      at = el;
      continue;
    }
    end.lastIndex = done;
    const close = end.exec(html)?.index ?? -1;
    const past = close < 0 ? 0 : html.indexOf(">", close) + 1;
    if (!past) {
      odd = true;
      break;
    }
    if (close > done) el.kids.push({ text: html.slice(done, close) });
    done = OPENS.lastIndex = past;
  }
  text(html.length);
  return { root, odd: odd || at !== root };
}

const each = function* (el: El): Generator<El> {
  for (const kid of el.kids) if (isEl(kid)) yield kid, yield* each(kid);
};
const idOf = (el: El) => / id="([^"]*)"/.exec(el.open)?.[1];
const wordsOf = (el: El) => el.kids.map((kid) => ("text" in kid ? kid.text : "")).join("");
const drop = (el: El) => void el.parent!.kids.splice(el.parent!.kids.indexOf(el), 1);

// what the scripts of a streamed document do when it is read: each part that came later put in its place
function settle(root: El): boolean {
  const all = [...each(root)];
  const byId = new Map(all.flatMap((el) => (idOf(el) === undefined ? [] : [[idOf(el)!, el] as const])));
  let late = false;
  for (const el of all) {
    if (el.tag !== "script") continue;
    const said = wordsOf(el);
    if (!/\$R[CXSRTVB]\b/.test(said)) continue;
    drop(el);
    for (const [, how, to, from] of said.matchAll(/\$R([CXS])\("([^"]+)"(?:,"([^"]*)")?/g)) {
      late = true;
      if (how === "S") {
        const [part, place] = [byId.get(to!), byId.get(from!)];
        if (!part?.parent || !place?.parent) continue;
        drop(part);
        moved(part.kids, place.parent, place.parent.kids.indexOf(place), 1);
        continue;
      }
      // the boundary: <!--$?--><template id="B:0"></template> fallback <!--/$-->
      const mark = byId.get(to!);
      if (!mark?.parent) continue;
      const { kids } = mark.parent;
      const begins = kids.indexOf(mark) - 1;
      if (how === "X") {
        kids[begins] = { comment: "$!" };
        mark.open = "<template>";
        continue;
      }
      const part = byId.get(from!);
      if (!part?.parent) continue;
      let ends = begins + 1;
      for (let deep = 0; ends < kids.length; ends++) {
        const kid = kids[ends]!;
        if (!("comment" in kid)) continue;
        if (/^\/[$&]$/.test(kid.comment)) {
          if (deep-- === 0) break;
        } else if (/^(?:\$[?!~]?|&)$/.test(kid.comment)) deep++;
      }
      // (rows are sent in a table of their own, which goes with them)
      for (let up: El = part, over = part.parent; ; up = over, over = up.parent!) {
        drop(up);
        if (!over.parent || over.kids.length) break;
      }
      moved(part.kids, mark.parent, begins + 1, ends - begins - 1);
      kids[begins] = { comment: "$" };
    }
  }
  return late;
}
function moved(kids: Node[], to: El, at: number, instead: number): void {
  for (const kid of kids) if (isEl(kid)) kid.parent = to;
  to.kids.splice(at, instead, ...kids);
}

// useId's, which a server page numbers one way under either renderer and no browser reads there
const IDS = /[_«][\w:.-]*R_?[0-9a-z]*(?:H[0-9a-z]+)?[_»]/g;

// ...and what an island of another framework makes of them, in the attributes that hold an id
const HOLDS_ID = / (id|for|name|href|headers|list|form|aria-(?:labelledby|describedby|controls|owns|details|activedescendant|errormessage|flowto))="[^"]*"/g;

type How = {
  // the browser hydrates this page: it reads the comments, and the ids
  hydrated: boolean;
  island?: boolean;
};

// the nodes that are compared, of a list: comments and what one answer alone has taken out, texts that touch joined
function plain(kids: Node[], how: How, loose: boolean, top: boolean): (El | { text: string })[] {
  const out: (El | { text: string })[] = [];
  for (const kid of kids) {
    const last = out[out.length - 1];
    if ("comment" in kid) {
      if (!how.hydrated || kid.comment.startsWith("~") || (loose && kid.comment.trim() === "")) continue;
      out.push({ text: `<!--${kid.comment}-->` });
    } else if ("text" in kid) {
      const text = how.hydrated ? kid.text : kid.text.replace(IDS, "ID");
      if (last && !isEl(last) && !(how.hydrated && !loose && last.text.startsWith("<!--"))) last.text += text;
      else out.push({ text });
    } else {
      // what a part that came later asks for goes to the head by itself, before or after what was there
      if (loose && top && /^(?:link|meta|title|style)$/.test(kid.tag)) continue;
      out.push(kid);
    }
  }
  return out;
}
const opening = (el: El, how: How): string => {
  if (el.tag === "template") return "<template>";
  const open = el.open.replace(/ (?:nonce|data-borgo-(?!island=)[\w-]+)="[^"]*"/g, "");
  return how.hydrated ? open : open.replace(IDS, "ID").replace(how.island ? HOLDS_ID : /^$/, ' $1="ID"');
};

const short = (text: string, at = 0) => {
  const from = Math.max(0, at - 40);
  const cut = text.slice(from, from + 200);
  return (from ? "..." : "") + cut + (from + 200 < text.length ? "..." : "");
};
const shown = (node: El | { text: string } | undefined, how: How) => (!node ? "(nothing)" : isEl(node) ? short(opening(node, how)) : JSON.stringify(short(node.text)));

function part(ours: El, react: El, how: How, loose: boolean, path: string[]): Difference | null {
  const [a, b] = [plain(ours.kids, how, loose, !path.length), plain(react.kids, how, loose, !path.length)];
  const nth = new Map<string, number>();
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    const at = path.join(" > ") || "the page";
    if (!x || !y || isEl(x) !== isEl(y)) return { at, ours: shown(x, how), react: shown(y, how) };
    if (!isEl(x) || !isEl(y)) {
      const [one, two] = [(x as { text: string }).text, (y as { text: string }).text];
      if (one === two) continue;
      let from = 0;
      while (one[from] === two[from]) from++;
      return { at, ours: JSON.stringify(short(one, from)), react: JSON.stringify(short(two, from)) };
    }
    const n = (nth.get(x.tag) ?? 0) + 1;
    nth.set(x.tag, n);
    const inside = [...path, n > 1 ? `${x.tag} (${n})` : x.tag];
    if (opening(x, how) !== opening(y, how)) return { at: inside.join(" > "), ours: shown(x, how), react: shown(y, how) };
    const deeper = part(x, y, / data-borgo-island=/.test(x.open) ? { ...how, island: true } : how, loose, inside);
    if (deeper) return deeper;
  }
  return null;
}

/** Where Intarsio's document parts from react-dom's; null where it does not, or where nobody can say. */
export function compareDrawings(ours: string, react: string, how: How): Difference | null {
  if (ours === react) return null;
  const [a, b] = [read(ours), read(react)];
  const late = [settle(a.root), settle(b.root)].includes(true);
  if (late && (a.odd || b.odd)) return null;
  return part(a.root, b.root, how, late, []);
}
