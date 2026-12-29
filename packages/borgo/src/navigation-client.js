// The browser half of a navigation by data (docs/design/navigation-format.md): it reads the lines of an answer, checks
// them and draws the page they say. A file of its own (navigation-build.ts, navigationClient), loaded when it is first asked for and
// handed what mounts client components (boundary-runtime.js, kit): there is one way to do that, and it is the document's.
//
// A line is read whole, and whole is checked, before any of it is drawn (check); what is drawn (draw) asks nothing again.
// Whatever is wrong is a Refusal, and whoever asked loads the document: a wrong page is never shown.
//
// What was drawn is kept as a tree of PLACES (2.3), for what changes it later: a late part here, another answer in step 6.
//   n   the node it draws, as the answer wrote it
//   o   what stands at its top, in order: nodes of the document, and places
//   l   the list it stands in: the `o` of the place around it, or what an element holds
//   up  the place around it, where both stand in one element; 0 directly in an element
//   el  the element they stand in; 0 at the top of the page or of a server child
//   k   the places in it by what the format calls them: a hole, a child, a key. For a hole that is an attribute, its element
class Refusal extends Error {}
const refuse = (code) => {
  throw new Refusal(code);
};
const { isArray } = Array;
const { hasOwn } = Object;

// ---------------------------------------------------------------- the check (2.1, 2.2, 3)
const NAME = /^[a-zA-Z][\w.-]*$/;
const ATTRIBUTE = /^(?!on|nonce$|__proto__$)[:A-Z_a-z\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD][:A-Z_a-z\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\-.0-9\u00B7]*$/i;
const FILE = /^[\w-][\w.-]*$/;
const SCRIPT_URL = new RegExp("^[\\0-\\x1F ]*" + [..."javascript:"].join("[\\r\\n\\t]*"), "i");
const BLOCKED = "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')";
const URLS = /^(\S+ (href|src|xlink:href)|form action|(input|button) formaction|object data)$/i;
const NEVER = /^(script|style|link|meta|base|html|head|body|frameset|noscript|template)$/i;
// (a path of this site's, or an address that says its protocol: `/\host` is another site to a browser, as `//host` is)
const AWAY = /^(https?:\/\/|\/(?![/\\]))/i;
const VOID = /^(area|br|col|embed|hr|img|input|source|track|wbr)$/;
const TEXTS = /^(textarea|option|title)$/;
const CSRF = "__borgo_csrf";
const NODES = 2e5;

const isText = (v) => typeof v === "string";
const isNumber = (v) => typeof v === "number";
const isObject = (v) => v !== null && typeof v === "object" && !isArray(v);
const count = (v, from = 0) => Number.isSafeInteger(v) && v >= from;
const text = (v) => (isText(v) ? v : Number.isSafeInteger(v) ? "" + v : refuse("value"));
const safe = (tag, name, v) => isText(v) && URLS.test(tag + " " + name) && SCRIPT_URL.test(v) && v !== BLOCKED && refuse("url");

// the answer being checked or drawn: { waits, slots, code, nodes, templates, types, islands }
let a;

// The language of the elements in a place: "" HTML, "svg", "math", "?" not known before a component shows them. Never the
// answer's word
const within = (name, space) => {
  if (!isText(name) || !NAME.test(name)) refuse("name");
  const own = name === "svg" || name === "math" ? name : space;
  if (NEVER.test(name) || (own !== "svg" && /^title$/i.test(name))) refuse("name");
  return own;
};
const under = (name, own, svg = "svg", html = "") => (own === svg && name === "foreignObject" ? html : own);
const attribute = (tag, name, v) => {
  if (v !== null) safe(tag, name, text(v));
};
const named = (name) => ATTRIBUTE.test(name) || refuse("attribute");

// What a template asks of its values: [hole, tag, attribute | 0, language of what it holds]. Read once for each language
const asked = new WeakMap();
function uses(template, space) {
  if (!isArray(template) || !count(template[0])) refuse("holes");
  let by = asked.get(template);
  if (!by) asked.set(template, (by = {}));
  if (by[space]) return by[space];
  const list = [];
  const seen = new Set();
  const hole = (n) => (count(n) && n < template[0] ? seen.add(n) : refuse("holes"));
  const read = (part, space, tag) => {
    if (isNumber(part)) return hole(part), void list.push([part, tag, 0, space]);
    if (isText(part)) return;
    if (!isArray(part)) refuse("template");
    const [name, given] = part;
    const own = within(name, space);
    if (!isObject(given)) refuse("attribute");
    for (const as in given) {
      const v = given[as];
      named(as);
      if (as === "data-borgo-island") list.islands = 1;
      if (isNumber(v) || isArray(v)) {
        (isArray(v) ? v : [v]).forEach((x) => isNumber(x) && hole(x));
        list.push([v, name, as]);
      } else safe(name, as, text(v));
      if (name === "input" && v === CSRF) refuse("csrf");
    }
    for (let i = 2; i < part.length; i++) read(part[i], under(name, own), name);
  };
  for (let i = 1; i < template.length; i++) read(template[i], space, "");
  if (seen.size !== template[0]) refuse("holes");
  return (by[space] = list);
}
const joined = (v, row, from) => (isArray(v) ? v.map((x) => text(isNumber(x) ? row[from + x] : x)).join("") : row[from + v]);
function values(name, row, from, space, clients, stand) {
  if (!isText(name)) refuse("node");
  if (!hasOwn(a.templates, name)) refuse("template");
  const template = a.templates[name];
  const list = uses(template, space);
  if (template[0] !== row.length - from) refuse("holes");
  if (list.islands) a.islands = 1;
  for (const [hole, tag, as, inner] of list) {
    const v = as ? joined(hole, row, from) : row[from + hole];
    if (as) {
      attribute(tag, as, v);
      if (v === CSRF && tag === "input") refuse("csrf");
    } else {
      if (TEXTS.test(tag) && isArray(v)) refuse("node");
      check(v, inner, clients, stand);
    }
  }
}
function rows(list, from, each) {
  const keys = new Set();
  for (let i = from; i < list.length; i++) {
    const row = list[i];
    if (!isArray(row) || !row.length) refuse("node");
    const key = row[0] === null ? null : text(row[0]);
    if (key !== null && (keys.has(key) || !keys.add(key))) refuse("key");
    each(row);
  }
}
// `clients`: how many client components stand around it; `stand`: it is what stands in for a part that waits
function check(n, space, clients, stand) {
  if (++a.nodes > NODES) refuse("limit");
  if (n === null) return;
  if (!isArray(n)) return isText(n) || isNumber(n) ? void text(n) : refuse("node");
  const [kind, x, y, z] = n;
  const size = n.length;
  const into = (from, space) => n.slice(from).forEach((n) => check(n, space, clients, stand));
  if (kind === "t") values(x, n, 2, space, clients, stand);
  else if (kind === "l") rows(n, 2, (row) => values(x, row, 1, space, clients, stand));
  else if (kind === "k") rows(n, 1, (row) => (row.length !== 2 ? refuse("node") : check(row[1], space, clients, stand)));
  else if (kind === "f") into(1, space);
  else if (kind === "h" || kind === "r") {
    if (size < 3) refuse("node");
    const own = within(x, space);
    if (!isObject(y)) refuse("attribute");
    for (const as in y) named(as), attribute(x, as, y[as]);
    // (a visitor with no token yet has none here: the document gives them one)
    if (x === "input" && y.name === CSRF && (y.value != null || !a.csrf())) refuse("csrf");
    if ("data-borgo-island" in y) a.islands = 1;
    if (size > 3 && VOID.test(x)) refuse("name");
    if (kind === "r") {
      if (size !== 4 || !isText(z)) refuse("node");
      if (VOID.test(x) || TEXTS.test(x)) refuse("name");
      if (/script/i.test(z) && /<\/?script/i.test(z)) refuse("html");
    } else {
      if (TEXTS.test(x) && n.some((kid, i) => i > 2 && isArray(kid))) refuse("node");
      into(3, under(x, own));
    }
  } else if (kind === "g") {
    if (size < 4 || size > 5 || !isText(x) || !isText(y)) refuse("node");
    if (size > 4 && n[4] !== null && !a.code.has(n[4])) refuse("component");
    check(z, space, clients, stand);
  } else if (kind === "w") {
    if (size !== 3 || !count(x)) refuse("node");
    if (x) {
      if (a.waits.has(x) || stand) refuse("number");
      a.waits.set(x, { space, clients, at: [] });
      if (a.waits.size > 1e3) refuse("limit");
      a.open++;
    }
    check(y, space, clients, stand || x);
  } else if (kind === "c") {
    const slots = n[4];
    if (size !== 5 || !count(x) || !isArray(slots)) refuse("node");
    if (!a.code.has(x)) refuse("component");
    if (clients > 99) refuse("limit");
    if (y !== null) text(y);
    props(z);
    const seen = new Set();
    for (const slot of slots) {
      if (!isArray(slot) || slot.length !== 4) refuse("node");
      const [number, path, built, held] = slot;
      once(number);
      const at = JSON.stringify(path);
      if (!isArray(path) || !vacant(z, path) || seen.has(at)) refuse("slot");
      seen.add(at);
      if (built === 1) described(held, clients + 1, stand);
      else if (built === 0) check(held, "?", clients + 1, stand);
      else refuse("node");
    }
  } else refuse("node");
}
const once = (number) => (count(number, 1) && !a.slots.has(number) ? a.slots.add(number) : refuse("number"));
// children a component reads (built 1): elements by their props
function described(n, clients, stand) {
  if (!isArray(n)) return isObject(n) || (isNumber(n) && !Number.isFinite(n)) ? refuse("node") : void (++a.nodes > NODES && refuse("limit"));
  const [kind, x, key, given] = n;
  if (kind === "c") return check(n, "?", clients, stand);
  if (++a.nodes > NODES) refuse("limit");
  if (kind === "s") {
    if (n.length < 3 || n.length > 4) refuse("number");
    once(x);
    if (n.length > 3) text(given);
    return check(key, "?", clients, stand);
  }
  if (kind !== "a") {
    if (kind !== "e" || n.length < 4) refuse("node");
    if (x !== "") within(x, "?");
    if (key !== null) text(key);
    props(given);
    for (const as in given) {
      if (x === "" || /^on|^(nonce|dangerouslySetInnerHTML|ref|children|key)$/i.test(as)) refuse("attribute");
      safe(x, as, given[as]);
    }
  }
  for (let i = kind === "a" ? 1 : 4; i < n.length; i++) described(n[i], clients, stand);
}
function props(v, depth = 0) {
  if (!depth && !isObject(v)) refuse("props");
  if (depth > 128) refuse("limit");
  if (isNumber(v) && !Number.isFinite(v)) refuse("value");
  if (v === null || typeof v !== "object") return;
  if (hasOwn(v, "__proto__")) refuse("props");
  for (const key in v) props(v[key], depth + 1);
}
// whether nothing stands in the props where a slot goes: under a key nothing, in a list a 0
function vacant(at, path) {
  for (let i = 0; i < path.length; ) {
    const key = path[i];
    const list = isArray(at);
    if (list ? !count(key) || key >= at.length : !isObject(at) || !isText(key) || key === "__proto__") return;
    if (++i === path.length) return list ? at[key] === 0 : !hasOwn(at, key);
    if (!hasOwn(at, key)) return;
    at = at[key];
  }
}
function header(given, tab) {
  for (const name in given) {
    const v = given[name];
    if (name === "tpl") (isText(v) && FILE.test(v)) || refuse("template");
    else if (name === "csp") text(v);
    else if (name === "code") {
      if (!isArray(v)) refuse("frame");
      for (const one of v) {
        if (!isArray(one) || one.length !== 3 || !count(one[0]) || a.code.has(one[0]) || !FILE.test(one[1]) || !/\.js$/.test(one[1]) || !isText(one[1]) || !isText(one[2])) refuse("component");
        a.code.set(one[0], one);
      }
    } else if (name === "head") {
      if (!isObject(v)) refuse("frame");
      for (const tag of [...(v.meta || []), ...(v.links || [])]) {
        if (!isObject(tag)) refuse("frame");
        for (const as in tag) named(as), isText(tag[as]) || refuse("attribute");
        if (hasOwn(tag, "href") && !AWAY.test(tag.href)) refuse("url");
      }
    } else if (name === "over") (isArray(v) && v.length === 2 && v.every((x) => isText(x))) || refuse("frame");
    // (both halves are of one build: what is not known here is a mistake, not a newer server)
    else if (name !== "vt" && name !== "i18n") refuse("frame");
  }
  if ((given.csp || "") !== (tab.csp || "")) refuse("csp");
}

// One line. How deep it goes is counted by a loop, before anything goes down it
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function parse(bytes) {
  let line;
  try {
    line = decoder.decode(bytes);
  } catch {
    refuse("utf8");
  }
  for (let i = 0, depth = 0, quoted = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 34) quoted ^= 1;
    else if (quoted) c === 92 && i++;
    else if (c === 91 || c === 123) ++depth > 500 && refuse("limit");
    else if (c === 93 || c === 125) depth--;
  }
  try {
    line = JSON.parse(line, /\\u[dD][89a-fA-F]/.test(line) ? whole : void 0);
  } catch {
    refuse("json");
  }
  return isArray(line) ? line : refuse("frame");
}
// half a surrogate pair is U+FFFD, as in a document
const whole = (key, v) => (isText(v) ? v.toWellFormed() : v);

// ---------------------------------------------------------------- the drawing
// Every method is its prototype's: a <form> answers form.appendChild with its control of that name, and the document
// createElement with its <img> of that name (boundary-runtime.js, call)
const W3 = "http://www.w3.org/";
const HTML = W3 + "1999/xhtml";
const SPACES = { svg: W3 + "2000/svg", math: W3 + "1998/Math/MathML" };
const { appendChild, insertBefore } = Node.prototype;
const { setAttribute } = Element.prototype;
let kit;
let made = 0;

const say = (el, name, v, ns) => {
  if (v === null) return;
  const of = ns !== HTML && /^(xlink|xml|xmlns)\b/.exec(name);
  if (of) kit.call(el, "setAttributeNS", W3 + { xml: "XML/1998/namespace", xlink: "1999/xlink", xmlns: "2000/xmlns/" }[of[1]], name, v);
  else setAttribute.call(el, name, v);
  // (the one attribute a browser reads when it makes the element and never again)
  if (name === "muted") el.muted = true;
  if (name === "data-borgo-island") islands()?.(el);
};
// (the islands' entry of the page, which leaves its door there: boundaries.ts, islandsShownLater)
const islands = () => (typeof self.__bi === "function" ? self.__bi : void 0);
const element = (name, ns) => (ns === HTML ? kit.call(document, "createElement", name) : kit.call(document, "createElementNS", ns, name));

const add = (to, o, node) => {
  o.push(node);
  appendChild.call(to, node);
  return node;
};
const words = (text, to, o) => add(to, o, kit.call(document, "createTextNode", text));
const place = (n, l, up, el) => {
  const p = { n, o: [], l, up, el, k: 0 };
  l.push(p);
  return p;
};
function draw(n, to, l, up, el, ns, heap) {
  const p = place(n, l, up, el);
  if (n === null || n === "") return p;
  if (!isArray(n)) return words(n, to, p.o), p;
  const [kind, x, y, z] = n;
  const kid = (n) => draw(n, to, p.o, p, el, ns, heap);
  if (kind === "t") fill(p, x, n, 2, to, ns, heap);
  else if (kind === "l" || kind === "k") {
    p.k = new Map();
    let bare = 0;
    for (let i = kind === "l" ? 2 : 1; i < n.length; i++) {
      const row = n[i];
      let q;
      if (kind === "k") q = kid(row[1]);
      else fill((q = place(row, p.o, p, el)), x, row, 1, to, ns, heap);
      p.k.set(row[0] === null ? bare++ : "" + row[0], q);
    }
  } else if (kind === "f") p.k = n.slice(1).map(kid);
  else if (kind === "h" || kind === "r") {
    const inner = SPACES[x] || ns;
    const e = element(x, inner);
    for (const as in y) say(e, as, y[as], inner);
    // the visitor's own token is in their cookie, and in no answer
    if (x === "input" && y.name === CSRF) say(e, "value", a.csrf(), inner);
    if (kind === "r") e.innerHTML = z;
    else {
      const list = [];
      p.k = n.slice(3).map((n) => draw(n, e, list, 0, e, under(x, inner, SPACES.svg, HTML), heap));
    }
    add(to, p.o, e);
  } else if (kind === "g") {
    // the page between its layouts: an error of its client components costs the page, and not the layouts
    const s = n.length > 4 && holder(heap, kit.comment());
    if (s) {
      add(to, p.o, s);
      s.$f = a.code.get(n[4])?.[0];
    }
    p.k = [draw(n[3], to, p.o, p, el, ns, s ? region(s.$t) : heap)];
    if (s) add(to, p.o, (s.$e = kit.comment()));
  } else if (kind === "w") {
    const wait = x && a.waits.get(x);
    const of = wait ? region(heap) : { p: { n: 0 } };
    p.k = [draw(wait && "n" in wait ? wait.n : y, to, p.o, p, el, ns, of)];
    if (wait) wait.at.push({ p, ns, heap: of });
    else if (of.p.n) region(heap, of);
  } else {
    const s = add(to, p.o, put(heap, kit.comment()));
    s.$n = ns;
    const c = component(n, ns);
    s.$l = a.code.get(x)[1]?.(c) || c;
    add(to, p.o, (s.$e = kit.comment()));
  }
  return p;
}
// what a heap of the runtime's holds besides client components: the page (`s`, its first comment), and a part that is
// there or waits - drawn again alone, and a component in it that waits in the browser holds up what is in it and no more
const put = (heap, s) => {
  s.$k = "n" + ++made;
  heap.p[heap.p.n++] = { s };
  return s;
};
const holder = (heap, s, of = { p: { n: 0 } }) => put(heap, Object.assign(s, { $t: of }));
const region = (heap, of) => holder(heap, { $w: 1 }, of).$t;

function fill(p, name, row, from, to, ns, heap) {
  const template = a.templates[name];
  p.k = [];
  const build = (part, to, l, up, el, ns) => {
    if (isNumber(part)) p.k[part] = draw(row[from + part], to, l, up, el, ns, heap);
    else if (isText(part)) words(part, to, l);
    else {
      const [x, given] = part;
      const inner = SPACES[x] || ns;
      const e = element(x, inner);
      for (const as in given) {
        const v = given[as];
        if (isText(v)) say(e, as, v, inner);
        else {
          say(e, as, joined(v, row, from), inner);
          for (const hole of isArray(v) ? v : [v]) if (isNumber(hole)) p.k[hole] = e;
        }
      }
      const list = [];
      for (let i = 2; i < part.length; i++) build(part[i], e, list, 0, e, under(x, inner, SPACES.svg, HTML));
      add(to, l, e);
    }
  };
  for (let i = 1; i < template.length; i++) build(template[i], to, p.o, p, p.el, ns);
}

// A client component, as React is given it: its props, and its server children in them
function component([, ref, key, given, slots], ns) {
  if (slots[0]) {
    given = structuredClone(given);
    for (const [, path, built, n] of slots) {
      let o = given;
      for (const key of path.slice(0, -1)) o = o[key];
      o[path.at(-1)] = built ? child(n, ns) : slot(n, ns);
    }
  }
  return keyed(a.code.get(ref)[0], key, given);
}
const keyed = (type, key, given, ...kids) => kit.h(type, key === null ? given : { ...given, key }, ...kids);
function child(n, ns) {
  if (!isArray(n)) return n;
  const [kind, x, key, given] = n;
  if (kind === "a") return n.slice(1).map((one) => child(one, ns));
  if (kind === "c") return component(n, ns);
  if (kind === "s") return slot(key, ns, n.length > 3 ? { key: given } : {});
  return keyed(x || Symbol.for("react.fragment"), key, given, ...n.slice(4).map((one) => child(one, ns)));
}
// Server children a component places and does not read. They are made when it does, once for each place it shows them
// in, and in the language of that place: as of the component until it is known, and anew where it is another
function slot(n, ns, more) {
  const k = "n" + ++made;
  const of = a;
  const { slots } = kit;
  // (`run`: which of React's runs takes it - boundary-runtime.js, place)
  const anew = (run) => {
    const m = { l: [], u: run };
    const make = (is) => {
      // (whoever draws says whose answer it is: nothing goes on with `a` after React has drawn)
      a = of;
      const root = { m, o: [] };
      // (the first place is the slot's own: boundary-runtime.js, Slot)
      m.q = { p: { n: 1 } };
      m.w = is;
      const all = kit.fragment();
      draw(n, all, root.o, root, 0, is, m.q);
      return all;
    };
    m.t = make(ns);
    if (ns === HTML) m.w = 0;
    m.o = (is) => {
      if (is === (m.w || HTML)) return;
      kit.now(m);
      swap(m, m.n.slice(1, -1), make(is), m.n.at(-1));
      return 1;
    };
    if (run) (slots[k].x ||= []).push(m);
    return m;
  };
  Object.defineProperty(slots, k, {
    configurable: true,
    enumerable: true,
    get() {
      const m = anew();
      m.m = anew;
      Object.defineProperty(slots, k, { value: m });
      return m;
    },
  });
  return kit.h(kit.Slot, { k, ...(more || { key: k }) });
}

// ---------------------------------------------------------------- a change
// the first node of a place, or its last
const edge = (of, back) => {
  if (!of.o) return of;
  for (const one of back ? of.o.toReversed() : of.o) {
    const n = edge(one, back);
    if (n) return n;
  }
};
// the node that comes after a place in the element it stands in, and what is at the top there
const after = (p) => {
  for (; p.l; p = p.up) {
    const n = edge({ o: p.l.slice(p.l.indexOf(p) + 1) });
    if (n || !p.up) return n;
  }
};
const rootOf = (p) => (p.up ? rootOf(p.up) : p);
// what one place at the top of server children holds: they are the runtime's list, whether or not they are shown now
function swap(m, gone, all, next) {
  const end = m.n.at(-1);
  const fresh = [...all.childNodes];
  const at = m.n.indexOf(gone[0] || next);
  gone.forEach(kit.drop);
  m.n.splice(at, gone.length, ...fresh);
  const p = kit.up.call(next);
  if (!p) return fresh.forEach(kit.drop);
  insertBefore.call(p, all, next);
  for (const n of fresh) kit.owns.set(n, kit.owns.get(end));
}
function replace(p, old, all) {
  const from = edge(old);
  const to = edge(old, 1);
  const next = after(p);
  const m = !p.el && rootOf(p).m;
  if (m && m.n) {
    const at = m.n.indexOf(from);
    return swap(m, from ? m.n.slice(at, m.n.indexOf(to) + 1) : [], all, next || m.n.at(-1));
  }
  for (let n = from, x; n; n = x) (x = n !== to && kit.sib.call(n)), kit.drop(n);
  insertBefore.call(p.el || (m ? m.t : kit.root), all, next || null);
}

// ---------------------------------------------------------------- an answer
let shown;
function page(n) {
  // (the runtime has no tree where no client component of the document was drawn, or an error took it)
  const { tops, slots } = kit;
  if (kit.root === kit.home) throw 0;
  const mine = a;
  const root = { o: [] };
  const heap = { p: { n: 0 } };
  const all = kit.fragment();
  const old = Object.keys(slots);
  draw(n, all, root.o, root, 0, HTML, region(heap));
  shown = mine;
  mine.drawn = root;
  tops.p = heap.p;
  tops.w = () => {
    islands()?.(null);
    kit.call(kit.root, "replaceChildren", all);
  };
  kit.flushSync(() => tops.r({}));
  if (tops.w) throw 0;
  for (const k of old) delete slots[k];
  islands()?.();
}
// the page on screen goes, and nothing comes: the tab is another kind of page's
export const clear = (given) => {
  kit = given;
  a = {};
  page(null);
};
// `source`: a stream of bytes. `tab`: { build, csp, csrf(), signal, shown(header), load(why, page), go(url) } - and before(header), called
// when the page is checked and drawn next, which gives the kit back; `whole`: the page on screen is one hydrated whole. One of `load`, `go` or nothing is called, once: `page` says
// whether the page was drawn before what went wrong
export async function navigate(given, source, tab) {
  kit = given;
  const mine = { waits: new Map(), open: 0, slots: new Set(), code: new Map(), nodes: 0, csrf: tab.csrf };
  const over = () => tab.signal?.aborted || (mine.drawn && shown !== mine);
  // (every file of the browser's stands beside this one)
  const file = tab.file || ((name) => new URL(name, import.meta.url));
  const reader = source.getReader();
  let lines = 0;
  let ended;
  let files;
  let token;
  let head;
  const take = async (bytes) => {
    if (ended) refuse("order");
    a = mine;
    const line = parse(bytes);
    const [kind, , x, y] = line;
    if (!lines++) {
      const [, version, of, build, route] = line;
      head = line[5];
      if (kind !== "borgo") refuse("frame");
      if (version !== 1) refuse("version");
      if (line.length !== 6 || !isText(of) || !/^[0-9a-z]{8}$/.test(of) || !isText(build) || !isText(route) || !isObject(head)) refuse("frame");
      if (build !== tab.build) refuse("build");
      token = of;
      header(head, tab);
      // what the page is made of, asked for while it is on its way
      if (hasOwn(head, "tpl"))
        files = Promise.all([
          fetch(file(head.tpl)).then((r) => (r.ok ? r.json() : refuse())).catch(() => refuse("template")),
          ...[...mine.code.values()].map(async ([ref, name, as]) => {
            try {
              const [table, wrap] = (await import(file(name))).nav;
              const type = as.split(".").reduce((o, key) => (hasOwn(o, key) ? o[key] : 0), table);
              // (from here the file and the name are what they stood for)
              mine.code.set(ref, [type || refuse(), wrap]);
            } catch {
              refuse("component");
            }
          }),
        ]);
      files?.catch(() => {});
      return;
    }
    if (line[1] !== token) refuse("token");
    if (kind === "load" || kind === "go") {
      if (line.length !== 3 || !isText(x)) refuse("frame");
      if (kind === "go" && (!AWAY.test(x) || /[\0- \\]/.test(x))) refuse("url");
      ended = () => (kind === "go" ? tab.go(x) : tab.load(x, !!mine.drawn));
    } else if (kind === "d") {
      if (line.length !== 4 || !isText(x)) refuse("frame");
      await ready();
      if (hasOwn(mine.templates, x)) refuse("template");
      mine.templates[x] = y;
    } else if (kind === "n") {
      if (line.length !== 3) refuse("frame");
      if (!files) refuse("template");
      if (mine.seen) refuse("order");
      mine.seen = 1;
      await ready();
      if (over()) return;
      a = mine;
      check(x, "", 0, 0);
      // (the islands of a page hydrated whole are that page's: the entry leaves them, as it starts)
      if (mine.islands && !islands()) {
        self.__bq = tab.whole;
        await (tab.islands ? import(file(tab.islands)) : refuse("component"));
      }
      if (over()) return;
      // (before: the page on screen may be told to go by it, which is drawing nothing in its place)
      kit = tab.before?.(head) || kit;
      a = mine;
      page(x);
      tab.shown?.(head);
    } else if (kind === "w" || kind === "x") {
      if (!mine.drawn) refuse("order");
      if (line.length !== 4 || !count(x, 1)) refuse("frame");
      const wait = mine.waits.get(x);
      if (!wait || wait.done) refuse("number");
      wait.done = 1;
      mine.open--;
      // (a part that failed leaves what stands in for it, and says a digest and nothing else)
      if (kind === "x") return isText(y) && /^[\w-]{0,64}$/.test(y) ? void 0 : refuse("frame");
      check(y, wait.space, wait.clients, 0);
      late(wait, y);
    } else if (kind === "z") {
      if (line.length !== 3 || x !== lines - 1) refuse("count");
      if (!mine.drawn) refuse("order");
      if (mine.open) refuse("truncated");
      ended = () => {};
    } else refuse("frame");
  };
  const ready = async () => {
    if (!files) refuse("template");
    if (mine.templates) return;
    mine.templates = { __proto__: null, ...(await files)[0] };
  };
  const late = (wait, n) => {
    wait.n = n;
    const heaps = wait.at.map(({ p, ns, heap }) => {
        const [old] = p.o;
        const all = kit.fragment();
        heap.p = { n: 0 };
        p.o = [];
        p.k = [draw(n, all, p.o, p, p.el, ns, heap)];
        heap.w = () => replace(p, old, all);
        return heap;
      });
    kit.flushSync(() => heaps.forEach((t) => t.r?.({})));
    // (where React did not come to it - it is in server children that are not shown now, or waits for a component in it -
    // it is done here, and what React draws finds it so)
    for (const t of heaps) if (t.w) t.w(), (t.w = 0);
    islands()?.();
  };
  try {
    let rest = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (over()) return;
      if (done) break;
      let from = 0;
      for (let to; (to = value.indexOf(10, from)) >= 0; from = to + 1) {
        rest.push(value.subarray(from, to));
        if ((size += to - from) > 2 ** 24) refuse("limit");
        await take(rest.length > 1 ? new Uint8Array(await new Blob(rest).arrayBuffer()) : rest[0]);
        if (over()) return;
        rest = [];
        size = 0;
      }
      rest.push(value.subarray(from));
      if ((size += value.length - from) > 2 ** 24) refuse("limit");
    }
    if (size || !ended) refuse("truncated");
    ended();
  } catch (e) {
    if (!over()) tab.load(e instanceof Refusal ? e.message : "error", !!mine.drawn, e);
  } finally {
    reader.cancel().catch(() => {});
  }
}
