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
    if (ISLAND in y && (n.row = a.rows?.[y["data-borgo-iid"]]) && !(globalThis.__BORGO_ADAPTERS__ && n.row[3])) a.islands = 1;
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
    if (name === "tpl") (isText(v) && (hasOwn(given, "t") || tab.held.has(v))) || refuse("template");
    else if (name === "t") (isObject(v) && hasOwn(given, "tpl")) || refuse("template");
    else if (name === "csp") text(v);
    else if (name === "code") {
      if (!isArray(v)) refuse("frame");
      for (const one of v) {
        if (!isArray(one) || one.length !== 3 || !count(one[0]) || a.code.has(one[0]) || !FILE.test(one[1]) || !/\.js$/.test(one[1]) || !isText(one[1]) || !isText(one[2])) refuse("component");
        a.code.set(one[0], one);
      }
    } else if (name === "js") {
      if (!isArray(v)) refuse("frame");
      for (const one of v) if (!isArray(one) || !one.length || !one.every((file, i) => isText(file) && FILE.test(file) && file.endsWith(i ? ".css" : ".js"))) refuse("component");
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
const { appendChild, insertBefore, contains } = Node.prototype;
const { setAttribute, removeAttribute, getAttribute } = Element.prototype;
const real = (name) => Object.getOwnPropertyDescriptor(Node.prototype, name).get;
const sib = real("nextSibling");
const up = real("parentNode");
const comment = () => kit.call(document, "createComment", "");
let kit;
let made = 0;

// (`kept`: the element was there. Its attributes change and never its properties: what is typed in a field stays)
const say = (el, name, v, ns, kept) => {
  if (v === null) return kept && removeAttribute.call(el, name);
  const of = ns !== HTML && /^(xlink|xml|xmlns)\b/.exec(name);
  if (of) kit.call(el, "setAttributeNS", W3 + { xml: "XML/1998/namespace", xlink: "1999/xlink", xmlns: "2000/xmlns/" }[of[1]], name, v);
  else setAttribute.call(el, name, v);
  if (kept) return;
  // (the one attribute a browser reads when it makes the element and never again)
  if (name === "muted") el.muted = true;
};
// An island: what the answer says of it (its row), and what mounts it (islands-runtime.ts, and adapter-islands.ts for one
// of another framework). Only an element that is drawn here is given one: markup in a page has the name of an island, and no row
const theirs = () => self.__borgoIslands;
const ISLAND = "data-borgo-island";
const markup = (el, html) => (el.innerHTML = html);
// (the islands' entry of the page, which leaves its door there: boundaries.ts, islandsShownLater)
const islands = () => (typeof self.__bi === "function" ? self.__bi : void 0);
const element = (name, ns) => (ns === HTML ? kit.call(document, "createElement", name) : kit.call(document, "createElementNS", ns, name));

const add = (to, o, node) => {
  o.push(node);
  appendChild.call(to, node);
  return node;
};
const words = (text, to, o) => add(to, o, kit.call(document, "createTextNode", text));
// A RUN is what stands directly in one element, or at the top of server children (`m`): the list of it, and the language.
// A PLACE is in the list of a run, or in another place's: the node of the answer it was drawn from (`n`), what stands at
// its top (`o`: nodes and places) and what is in it (`k`: by hole, by child or by key)
const place = (n, o, r) => {
  const p = { n, o: [], r, k: 0 };
  o.push(p);
  return p;
};
const draw = (n, to, o, r, heap) => fill(place(n, o, r), n, to, heap);
// (one shape for the rows of both kinds of list)
const listed = (n) => (n[0] === "k" ? n.slice(1) : n.slice(2).map((row) => [row[0], ["t", n[1], ...row.slice(1)]]));
function fill(p, n, to, heap) {
  p.n = n;
  if (n === null || n === "") return p;
  if (!isArray(n)) return words(n, to, p.o), p;
  const { r } = p;
  const { ns } = r;
  const [kind, x, y, z] = n;
  const kid = (n, heap) => draw(n, to, p.o, r, heap);
  if (kind === "t") {
    p.k = [];
    const build = (part, to, o, r) => {
      if (isNumber(part)) {
        const q = draw(n[2 + part], to, o, r, heap);
        q.i = 2 + part;
        p.k.push(q);
      } else if (isText(part)) words(part, to, o);
      else {
        const [x, given] = part;
        const ns = SPACES[x] || r.ns;
        const e = element(x, ns);
        for (const as in given) {
          const v = given[as];
          if (isText(v)) say(e, as, v, ns);
          else say(e, as, joined(v, n, 2), ns), p.k.push({ e, as, v, ns });
        }
        const run = { o: [], el: e, ns: under(x, ns, SPACES.svg, HTML) };
        for (let i = 2; i < part.length; i++) build(part[i], e, run.o, run);
        add(to, o, e);
      }
    };
    a.templates[x].forEach((part, i) => i && build(part, to, p.o, r));
  } else if (kind === "l" || kind === "k") {
    p.k = new Map();
    let bare = 0;
    for (const [key, node] of listed(n)) p.k.set(key === null ? bare++ : "" + key, kid(node, heap));
    [...p.k.values()].forEach((q, i) => (q.i = i));
  } else if (kind === "f") n.slice(1).forEach((n) => kid(n, heap));
  else if (kind === "h" || kind === "r") {
    const inner = SPACES[x] || ns;
    const e = element(x, inner);
    ours(n);
    for (const as in y) say(e, as, y[as], inner);
    if (globalThis.__BORGO_ADAPTERS__ && n.row?.[3]) theirs().drawn(e, n.row);
    else if (n.row) islands()?.(e, 0, n.row);
    p.e = { o: [], el: e, ns: under(x, inner, SPACES.svg, HTML) };
    if (kind === "r") markup(e, z);
    else n.slice(3).forEach((n) => draw(n, e, p.e.o, p.e, heap));
    add(to, p.o, e);
  } else if (kind === "g") {
    // the page between its layouts: an error of its client components costs the page, and not the layouts
    const s = (p.s = n.length > 4 && holder(heap, comment()));
    if (s) {
      add(to, p.o, s);
      s.$f = a.code.get(n[4])?.[0];
    }
    p.k = kid(z, s ? s.$t : heap);
    if (s) add(to, p.o, (s.$e = comment()));
  } else if (kind === "w") {
    const wait = a.waits.get(x);
    p.s = region(heap);
    p.f = wait && !("n" in wait);
    p.k = kid(wait && !p.f ? wait.n : y, p.s.$t);
    wait?.at.push(p);
  } else {
    const s = add(to, p.o, put(heap, Object.assign(comment(), { $k: "n" + ++made, $n: ns })));
    s.$l = component(p, n);
    add(to, p.o, (s.$e = comment()));
  }
  return p;
}
// (the visitor's own token is in their cookie, and in no answer)
const ours = ([, x, y]) => {
  if (x === "input" && y.name === CSRF) y.value = a.csrf();
};
// what a heap of the runtime's holds besides client components: the page (`s`, its first comment), and a part that is
// there or waits - drawn again alone, and a component in it that waits in the browser holds up what is in it and no more
const put = (heap, s) => {
  heap.p[heap.p.n++] = { s };
  return s;
};
const holder = (heap, s) => put(heap, Object.assign(s, { $k: "n" + ++made, $t: { p: { n: 0 } } }));
const region = (heap) => holder(heap, { $w: 1 });

// A client component, as React is given it: its props, and its server children in them. `p.k`: those by where they go in
// the props, which is what they are known by in the next answer
function component(p, [, ref, key, given, all]) {
  const was = p.k;
  const { ns } = p.r;
  const is = (p.k = new Map());
  const [type, wrap] = a.code.get(ref);
  p.c = type;
  const slot = (n, at, more) => {
    const s = (was && !is.has(at) && was.get(at)) || serverChildren(ns);
    is.set(at, s);
    if (s.a) {
      // (each place that shows them, or has shown them)
      // (i: an island among them that is drawn while they are not shown is looked for when they are)
      for (const m of s.m) (m.i = 1), change(m.p, n, renew(m.q));
      pre.push(() => ((s.n = n), (s.a = of)));
    } else (s.n = n), (s.a = of);
    return kit.h(kit.Slot, { k: s.k, key: s.k, ...more });
  };
  const of = a;
  const made = (type, key, given, slots, at) => {
    if (slots[0]) {
      given = structuredClone(given);
      for (const [, path, built, n] of slots) {
        let o = given;
        for (const key of path.slice(0, -1)) o = o[key];
        const on = at + JSON.stringify(path);
        o[path.at(-1)] = built ? child(n, on) : slot(n, on);
      }
    }
    return keyed(type, key, given);
  };
  // (a child that has a key is known by it, as to React)
  const each = (list, at) => list.map((n, i) => child(n, at + "/" + (isArray(n) && isText(n[0]) && n[0] !== "a" ? called(n[0] === "s" ? n[3] : n[2], i, n[0] === "e" && n[1]) : i)));
  const called = (key, i, type) => JSON.stringify([key == null ? i : "" + key, type]);
  const child = (n, at) => {
    if (!isArray(n)) return n;
    const [kind, x, key, given] = n;
    if (kind === "a") return each(n.slice(1), at);
    if (kind === "c") return made(a.code.get(x)[0], key, given, n[4], at);
    if (kind === "s") return slot(key, at, n.length > 3 && { key: given });
    const kids = each(n.slice(4), at);
    if (!/form|input/.test(x) && !given.form) return keyed(x || Symbol.for("react.fragment"), key, given, ...kids);
    // (React makes it, and another address has it made anew: `moved`)
    const o = ((p.j ||= {})[at] ||= comment());
    if (anew.includes(o) || away(o)) o.i = (o.i || at) + "~";
    return keyed(x, o.i || key, { ...given, borgo: () => o }, ...kids);
  };
  const c = made(type, key, given, all, "");
  was && was.forEach((s, at) => is.get(at) !== s && ends(s));
  return wrap?.(c) || c;
}
const keyed = (type, key, given, ...kids) => kit.h(type, key === null ? given : { ...given, key }, ...kids);
// Server children a component places and does not read. They are made when it does, once for each place it shows them
// in (`m`), and in the language of that place: as of the component until it is known, and anew where it is another.
// (`n`: the node; `a`: the answer it is of)
function serverChildren(ns) {
  const s = { k: "n" + ++made, m: [] };
  const { slots } = kit;
  // (`run`: which of React's runs takes it - boundary-runtime.js, place)
  const anew = (run) => {
    const m = { l: [], u: run };
    const make = (is) => {
      // (whoever draws says whose answer it is: nothing goes on with `a` after React has drawn)
      a = s.a;
      const r = { o: [], m, ns: is };
      // (the first place is the slot's own: boundary-runtime.js, Slot)
      m.q = { p: { n: 1 }, z: 1 };
      m.w = is;
      const all = kit.fragment();
      m.p = draw(s.n, all, r.o, r, m.q);
      return all;
    };
    m.t = make(ns);
    if (ns === HTML) m.w = 0;
    m.o = (is) => {
      if (is === (m.w || HTML)) return;
      kit.now(m);
      const x = new Set(m.n.slice(1, -1));
      const was = m.p;
      left = new Set();
      leaves(was);
      make(is);
      const { r } = m.p;
      sync(r, new Set(flat(r.o)), x);
      gone(x);
      return 1;
    };
    s.m.push(m);
    if (run) (slots[s.k].x ||= []).push(m);
    return m;
  };
  Object.defineProperty(slots, s.k, {
    configurable: true,
    enumerable: true,
    get() {
      const m = anew();
      m.m = anew;
      Object.defineProperty(slots, s.k, { value: m });
      return m;
    },
  });
  return s;
}

// ---------------------------------------------------------------- a change
// FROM ONE ANSWER TO ANOTHER. What has the same place, kind and name in both is changed where it stands, and the rest is
// made anew (section 2.3). It goes in two halves. The first reads the two answers, makes what is new outside the page and
// writes down what is to be done: if it cannot, the page is as it was. The second does it, in one commit of React's:
// `heaps`, the lists of client components, with what they were; `pre`, what React is to find; `runs`, whose nodes come,
// go or move (r.f: those that are put in their place, r.x: those that go); `todo`, texts and attributes; `after`, choices; `left`,
// the server children that go with the components they were given to
let heaps, pre, runs, todo, after, left;
const renew = (t) => {
  heaps.set(t, t.p);
  t.p = { n: t.z || 0 };
  return t;
};
const touch = (r) => {
  if (!runs.has(r)) runs.add(r), (r.f = new Set()), (r.x = new Set());
  return r;
};
// every node at the top of a list, in order. (`f`: those that move, and with the two comments of a client component what
// it has drawn between them. Where the page failed and something else is shown in its stead, its nodes are nowhere)
// (a list of places holds nodes and other places, and a template's what is said of an attribute. A node is told by what no node is without: an svg <circle> has an `r`, and
// a form answers any name with its control of that name. `opens`: the first comment of a client component)
const opens = (n) => n.nodeType === 8 && n.$l;
const flat = (o, f, out = []) => {
  for (const x of o) {
    if (!x.nodeType) flat(x.s?.$d ? [x.s, x.s.$e] : x.o, f, out);
    else {
      out.push(x);
      if (opens(x) && f?.has(x)) for (let y = x; (y = sib.call(y)) && y !== x.$e; ) f.add(y), out.push(y);
    }
  }
  return out;
};
const home = ({ el, m }) => el || (m.n ? up.call(m.n.at(-1)) : m.t);
const moves = (p) => {
  const { f } = touch(p.r);
  flat(p.o).forEach((n) => f.add(n));
};
const ends = (s) => {
  left.add(s);
  s.m.forEach((m) => leaves(m.p));
};
const leaves = (p) => {
  // (a part that waits is not drawn where its place no longer is)
  p.z = 1;
  if (p.c) p.k.forEach(ends);
  else inside(p).forEach(leaves);
};
// the places directly in one, of its server children too
const inside = (p) => (p.c ? [...p.k.values()].flatMap(({ m }) => m.map((m) => m.p)) : [...(isArray(p.k) ? p.k : p.o), ...(p.e?.o || [])].filter((q) => !q.nodeType && q.o));
// (the runtime keeps server children by their number; and islands stand in them)
const gone = (nodes) => {
  for (const { k, m } of left) {
    for (const { n } of m) n?.forEach((n) => nodes.add(n));
    delete kit.slots[k];
  }
  end(nodes);
};
const goes = (p) => {
  leaves(p);
  const { x } = touch(p.r);
  flat(p.o).forEach((n) => x.add(n));
};
const comes = (n, o, r, heap) => {
  const p = draw(n, kit.fragment(), o, r, heap);
  moves(p);
  return p;
};
const remake = (p, n, heap) => {
  goes(p);
  p.o = [];
  p.k = p.s = p.c = p.e = p.z = 0;
  fill(p, n, kit.fragment(), heap);
  moves(p);
};
// the children of an element or of a fragment, each by its number
const kids = (o, r, n, from, heap) => {
  o.splice(n.length - from).forEach(goes);
  for (let i = from; i < n.length; i++) o[i - from] ? change(o[i - from], n[i], heap) : comes(n[i], o, r, heap);
};
const same = (p, was, n) => {
  const [kind, x, y] = n;
  if (/[lk]/.test(kind)) return /[lk]/.test(was[0]);
  if (kind !== was[0]) return;
  if (kind === "c") return p.c === a.code.get(x)[0] && (y === null ? was[2] === y : was[2] !== null && "" + y === "" + was[2]);
  if (JSON.stringify(n.row) !== JSON.stringify(was.row)) return;
  // (an island is its own: with another word in its row it is another one. Not its scope, which has the token of
  // the answer in it: the one of a layout stays from page to page)
  if (kind === "h") return x === was[1];
  if (kind === "g") return x === was[1] && y === was[2] && n.length === was.length && !p.s?.$d;
  return /[fw]/.test(kind) || x === was[1];
};
function change(p, n, heap) {
  const was = p.n;
  if (!isArray(n) || !isArray(was)) {
    if (n === was) return;
    if (isArray(n) || isArray(was) || !p.o[0] || n === null || n === "") return remake(p, n, heap);
    const [t] = p.o;
    if (up.call(t) !== home(p.r)) refuse("moved");
    p.n = n;
    return todo.push(() => (t.data = n));
  }
  if (!same(p, was, n) || among(anew, home(p.r)) || away(home(p.r))) return remake(p, n, heap);
  p.n = n;
  const { r, s } = p;
  const [kind, x, y, z] = n;
  if (kind === "t") {
    for (const u of p.k) {
      if (u.r) change(u, n[u.i], heap);
      else {
        const v = joined(u.v, n, 2);
        if (v !== joined(u.v, was, 2)) todo.push(() => say(u.e, u.as, v, u.ns, 1));
      }
    }
  } else if (kind === "l" || kind === "k") {
    const old = p.k;
    let bare = 0;
    let last = -1;
    p.k = new Map();
    p.o = [];
    listed(n).forEach(([key, node], i) => {
      const by = key === null ? bare++ : "" + key;
      let q = old.get(by);
      if (q) {
        old.delete(by);
        p.o.push(q);
        change(q, node, heap);
        // (as React does: a row that stood after the ones before it stays, and the others go to it)
        q.i < last ? moves(q) : (last = q.i);
      } else q = comes(node, p.o, r, heap);
      q.i = i;
      p.k.set(by, q);
    });
    old.forEach(goes);
  } else if (kind === "f") kids(p.o, r, n, 1, heap);
  else if (kind === "h" || kind === "r") {
    const { el } = p.e;
    const old = was[2];
    ours(n);
    for (const as in { ...old, ...y }) {
      const v = y[as] ?? null;
      if (v !== (old[as] ?? null)) todo.push(() => say(el, as, v, SPACES[x] || r.ns, 1));
    }
    // (what is in an island is its own)
    if (ISLAND in y) return;
    // (what the visitor chose stays, as what they typed does: a browser goes to another default by itself)
    if (x === "select") {
      const { value, options } = el;
      const first = [...options].findLast((o) => o.defaultSelected) || options[0];
      first && !first.selected && !el.multiple && after.push(() => (el.value = value));
    }
    if (kind === "h") kids(p.e.o, p.e, n, 3, heap);
    else if (z !== was[3]) todo.push(() => markup(el, z));
  } else if (kind === "g") {
    if (s) {
      put(heap, s);
      const f = a.code.get(n[4])?.[0];
      pre.push(() => (s.$f = f));
    }
    change(p.k, z, s ? renew(s.$t) : heap);
  } else if (kind === "w") {
    const wait = a.waits.get(x);
    const waits = wait && !("n" in wait);
    // (what is there stays while its place waits: a part that waits again at each page would lose what is typed in it.
    // But a form that is to be anew does not: what stands in for the part is shown, and what it held goes)
    if (waits && !p.f && holds(p).some((n) => away(n) || anew.some((el) => contains.call(n, el)))) return remake(p, n, heap);
    put(heap, s);
    if (wait && !wait.at.includes(p)) wait.at.push(p);
    waits ? p.f && change(p.k, y, renew(s.$t)) : shows(p, wait ? wait.n : y);
  } else {
    const [s] = p.o;
    put(heap, s);
    const l = component(p, n);
    pre.push(() => (s.$l = l));
  }
}
// what a part waited for, in the place of what stood in for it or of what it showed before
const shows = (p, n) => {
  const t = renew(p.s.$t);
  p.f ? remake(p.k, n, t) : change(p.k, n, t);
  p.f = 0;
};
// the nodes of a run, each where the list says: what goes, then from the last to the first what is put before the next one.
// (moveBefore, where a browser has it: a node that moves keeps its focus, and a frame in it what it shows)
function sync(r, f = r.f, x = r.x) {
  const { m } = r;
  let el = home(r);
  const hidden = !el;
  // server children no component shows now are in no element: they are the runtime's list
  if (hidden) kit.call((el = kit.fragment()), "append", ...m.n);
  const end = m?.n ? m.n.at(-1) : null;
  let next = end;
  const all = flat(r.o, f).reverse();
  for (const n of x) {
    // (server children that are not shown hold what a component drew in them when they were)
    if (opens(n) && up.call(n) === up.call(n.$e)) for (let y; (y = sib.call(n)) && y !== n.$e; ) kit.drop(y);
    kit.drop(n);
  }
  for (const n of all) {
    if (f.has(n)) {
      if (up.call(n) === el && "moveBefore" in el) kit.call(el, "moveBefore", n, next);
      else insertBefore.call(el, n, next);
      if (end && !kit.owns.get(n)) kit.owns.set(n, kit.owns.get(end));
    }
    next = n;
  }
  if (end) {
    const n = [m.n[0]];
    while (n.at(-1) !== end) n.push(sib.call(n.at(-1)));
    m.n = n;
    if (hidden) n.forEach(kit.drop);
  }
}
// the islands in what goes: their roots end, and their clean-ups run
const end = (gone) =>
  gone.size &&
  islands()?.((el) => {
    for (; el; el = up.call(el)) if (gone.has(el)) return true;
  });
// `plan` is the first half. (`first`: there is nothing to change, and what it drew is the whole page)
function commit(plan, first) {
  const { tops } = kit;
  heaps = new Map();
  runs = new Set();
  pre = [];
  todo = [];
  after = [];
  left = new Set();
  if (globalThis.__BORGO_OVERS__) turn = 0;
  try {
    plan();
    // (another script may have taken a node elsewhere - a translation does it with every text - and what is put before it
    // would be nowhere)
    for (const r of runs) for (const n of flat(r.o)) r.f.has(n) || up.call(n) === home(r) || refuse("moved");
  } catch (e) {
    heaps.forEach((p, t) => (t.p = p));
    throw e;
  }
  // (from here the page is this answer's, and what goes wrong is after it was touched)
  if (!globalThis.__BORGO_OVERS__ || !a.over) shown = a;
  a.drawn = 1;
  const by = [...heaps.keys()];
  const all = [...runs];
  const then = todo;
  const last = after;
  const of = left;
  pre.forEach((f) => f());
  tops.w =
    first ||
    (() => {
      end(new Set(all.flatMap((r) => [...r.x])));
      then.forEach((f) => f());
      all.forEach((r) => sync(r));
      last.forEach((f) => f());
    });
  kit.flushSync(() => {
    tops.r({});
    by.forEach((t) => t.r?.({}));
    if (globalThis.__BORGO_OVERS__ && turn) turn();
  });
  if (globalThis.__BORGO_OVERS__) turn = 0;
  if (tops.w) throw 0;
  left = of;
  gone(new Set());
  // (the box a client component had in its heap goes with it. "+": boundary-runtime.js, Slot)
  for (const t of by) {
    const is = new Set(Object.values(t.p).map(({ s }) => s?.$k));
    for (const k in t.b) is.has(k.replace("+", "")) || delete t.b[k];
  }
  islands()?.();
}

// ---------------------------------------------------------------- another address of the same page
// Where a page stays and its address does not (`at`), what was typed in a form that posts may be of something else:
// /edit?id=1, and then /edit?id=2. Nothing is compared: every such form is drawn anew, with every control that is its by
// `form=`, but for one the app says is the same everywhere (data-borgo-keep). A form a client component draws is React's.
// A file and a password are kept nowhere.
// `anew`: those forms and controls, and what each is known by, while the page is changed
let anew = [];
// What an element is known by: itself, where it was drawn here; where React made it of what the page gave to a component,
// what stands for it there (component) - in a prop that is a function, which React writes nowhere and which goes along
// where the component adds to the element, or shows it twice; and nothing, where the component drew it
const known = (el) => {
  for (const key in el) if (/^__reactP/.test(key)) return el[key].borgo?.();
  return el;
};
// What a place holds: the nodes in it, those of server children wherever a component shows them - at the end of the
// document too - and what the elements React makes in them are known by
const holds = (p) => [...Object.values(p.j || {}), ...flat(p.o, new Set(flat(p.o))), ...inside(p).flatMap(holds)];
const among = (all, el) => all.some((n) => contains.call(n, el));
// What is not in the document, while the page goes to another address, is not looked into and is drawn anew whole: a shadow
// root, open or closed, a frame, and what a component is not showing. (`there`: the marks of what is in it)
let there;
const away = (n) => there && !there.includes(n) && (!n || kit.call(n, "getRootNode") !== document);
// (a password that is shown is no less one. It is told in a microtask of its own, and an answer takes many)
new MutationObserver((all) => all.forEach((it) => /^password$/i.test(it.oldValue) && (it.target.$p = 1))).observe(document, { attributeFilter: ["type"], attributeOldValue: true, subtree: true });
// (in the whole document: a dialog stands at its end. A page over the page is all there is to it)
const select = (css) => {
  const all = [...kit.call(document, "querySelectorAll", css)];
  if (!globalThis.__BORGO_OVERS__ || !a.over) return all;
  const over = cover ? cover.s.m.flatMap(({ p }) => holds(p)) : [];
  return all.filter((el) => among(over, el) || over.includes(known(el)));
};
// the forms that post, and the controls that are theirs from outside, or that have no form yet
const posting = () => {
  const forms = [...select("form[method=post i]"), ...select("[formmethod=post i]").map((el) => el.form)].filter((el) => el && known(el) && getAttribute.call(el, "data-borgo-keep") === null);
  return [...forms, ...select("[form]").filter((el) => el.form === null || forms.includes(el.form))];
};
// No handler of the app hears of what is done here, nor that the field the keyboard is in goes: one that sends the form would
// send it by itself
const quiet = (e) => e.stopImmediatePropagation();
const hush = (does) => ["reset", "blur", "focusout", "change"].forEach((on) => does(on, quiet, true));
// All as the answer says it
const back = (all) =>
  all.forEach((form) => {
    const id = !all.includes(form.form) && getAttribute.call(form, "form");
    // (a control without its form has one for the time of it)
    id && kit.call(kit.root, "prepend", (form = Object.assign(element("form", HTML), { id })));
    form instanceof HTMLFormElement && kit.call(form, "reset");
    if (id) kit.drop(form);
  });
// (a part that comes later is of the address the page has by then)
const moved = (plan, at) => {
  if (!at) return commit(plan);
  for (const el of select("input"))
    // (React writes what a component holds as the default too: that is the component's, and so is a file it asked for outside any form)
    if (el.value !== el.defaultValue && (el.$p || el.type === "password" || (el.type === "file" && (el.form || known(el))))) Reflect.set(HTMLInputElement.prototype, "value", "", el);
  const were = select("form,input,textarea,select,[form]");
  const go = (all) => {
    hush(addEventListener);
    anew = all.flatMap((el) => [el, known(el) || el]);
    there = were.map(known);
    try {
      back(all);
      commit(plan);
    } finally {
      hush(removeEventListener);
      anew = [];
      there = 0;
    }
  };
  const old = posting();
  go(old);
  // (one that was there, and posts from now on)
  const more = posting().filter((el) => were.includes(el) && !old.includes(el));
  if (more[0]) go(more);
};

// ---------------------------------------------------------------- a page over the page
// (in an app that has some: navigation-over.ts. Of any other build this is nothing)
// Another answer, in a slot of the page on screen, as server children of the component that stands around it in the document
// and in an answer (navigation-place.ts): what is under it is not touched, whether an answer drew it or the document's
// parser. `cover`: { of: the slot, s: those server children, a: the answer }. `turn`: tells the component, in the commit
let cover, turn;
const board = () => hasOwn(self, "__bo") && self.__bo;
const tells = (of, is) => () => {
  const at = board();
  Object.assign(at, { of, is });
  at.all.forEach(({ draw }) => draw());
};
const lay = (of, n) => {
  const mine = (a.over = a);
  moved(() => {
    const was = cover?.of === of && cover.s;
    if (cover && !was) ends(cover.s);
    const s = was || serverChildren(HTML);
    for (const m of s.m) (m.i = 1), change(m.p, n, renew(m.q));
    pre.push(() => {
      s.n = n;
      s.a = mine;
      cover = { of, s, a: mine };
      if (!was) turn = tells(of, kit.h(kit.Slot, { k: s.k, key: s.k }));
    });
  }, mine.at);
  return cover.s.m.flatMap(({ n }) => n || []).filter((n) => n.isConnected);
};
const bare = () => {
  if (!cover) return;
  ends(cover.s);
  pre.push(() => {
    cover = 0;
    turn = tells();
  });
};
// (what the router says of the answer it hands over next: { opens: it may be shown over the page, under: the page under one is read again })
let asks;
export const asking = (what) => (asks = what);
// what is shown over the page goes, and the slot is as the page has it
export const uncover = (given) => {
  kit = given;
  a = { waits: new Map() };
  a.over = a;
  commit(bare);
};

// ---------------------------------------------------------------- an answer
// the answer on screen; and its places, with whose it is
let shown;
let tree;
function page(n, who, still) {
  // (the runtime has no tree where no client component of the document was drawn, or an error took it)
  if (kit.root === kit.home) throw 0;
  const mine = a;
  const { root } = kit;
  const held = Object.keys(kit.slots);
  const old = tree;
  tree = 0;
  if (old && old.who === who && old.p.r.el === root) {
    try {
      moved(() => (globalThis.__BORGO_OVERS__ && !mine.under && bare(), change(old.p, n, renew(old.t))), mine.at);
      tree = old;
    } catch (e) {
      // (something was done already: only a document is whole)
      if (still || !(e instanceof Refusal)) throw e;
    }
  }
  if (!tree) {
    a = mine;
    a.waits.forEach((wait) => (wait.at = []));
    const all = kit.fragment();
    const heap = { p: { n: 0 } };
    const t = region(heap).$t;
    const p = draw(n, all, [], { o: [], el: root, ns: HTML }, t);
    p.r.o.push(p);
    commit(
      () => (globalThis.__BORGO_OVERS__ && !mine.under && bare(), (kit.tops.p = heap.p)),
      () => {
        islands()?.(() => true);
        kit.call(root, "replaceChildren", all);
      },
    );
    tree = { p, t, who };
  }
  if (tree !== old) held.forEach((k) => (globalThis.__BORGO_OVERS__ && cover && k === cover.s.k) || delete kit.slots[k]);
}
// the page on screen goes, and nothing comes: the tab is another kind of page's
export const clear = (given) => {
  kit = given;
  a = { waits: new Map() };
  tree = 0;
  page(null);
  tree = 0;
};
// `source`: a stream of bytes. `tab`: { build, csp, held (the templates the tab has, by the name of their set), csrf(), signal, shown(header), load(why, page), go(url) } - around(header, put), which calls `put`, and before(header), called
// when the page is checked and drawn next, which gives the kit back; `whole`: the page on screen is one hydrated whole. `who`: whose the answer is, in the front's word (navigation.go,
// sayWho) - only a page of the same visitor's is changed into it. `still`: it is that, or nothing (`anew`). One of `load`, `go` or nothing is called, once: `page` says
// whether the page was drawn before what went wrong
export async function navigate(given, source, tab) {
  kit = given;
  const mine = { waits: new Map(), open: 0, slots: new Set(), code: new Map(), nodes: 0, csrf: tab.csrf };
  // (of a page over the page: whether it was asked for, and what this is an answer to - `asks`. The router aborts the one that goes)
  if (globalThis.__BORGO_OVERS__) Object.assign(mine, asks);
  const over = () => tab.signal?.aborted || (!(globalThis.__BORGO_OVERS__ && mine.over) && mine.drawn && shown !== mine);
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
      if (head.t) tab.held.set(head.tpl, head.t);
      // what the page is made of, asked for while it is on its way
      if (hasOwn(head, "tpl"))
        files = Promise.all([
          tab.sheets?.(head.js),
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
      await isles();
      if (over()) return;
      // (a reading nobody asked for takes nothing from the visitor: `still`)
      if (tab.still && tree?.who !== tab.who && !(globalThis.__BORGO_OVERS__ && head.over)) refuse("anew");
      if (globalThis.__BORGO_OVERS__ && head.over && (!mine.opens || (tree && tree.who !== tab.who) || ![...(board()?.all || [])].some(({ name }) => name === head.over.join("@")))) refuse("over");
      const put = () => {
        if (over()) return;
        // (before: the page on screen may be told to go by it, which is drawing nothing in its place)
        mine.at = tab.at?.(head);
        kit = tab.before?.(head) || kit;
        a = mine;
        if (globalThis.__BORGO_OVERS__ && head.over) return tab.shown?.(head, lay(head.over.join("@"), x));
        page(x, tab.who, tab.still);
        tab.shown?.(head);
      };
      // (around: what draws it may be the browser's to call, between two pictures of the page)
      await (tab.around ? tab.around(head, put) : put());
    } else if (kind === "i") {
      const all = line[4];
      if (line.length !== 5 || !isText(x) || !isObject(all) || !Object.values(all).every((row) => isArray(row) && row.length === 3 && isText(row[0]) && isText(row[1]) && isObject(row[2]))) refuse("frame");
      mine.rows = Object.assign(mine.rows || { __proto__: null }, all);
      // (React's name no file: theirs is the one the tab knows. A row of another's says so)
      if (globalThis.__BORGO_ADAPTERS__ && x) {
        if (!FILE.test(x) || !isArray(y) || !y.every((name) => isText(name) && FILE.test(name))) refuse("frame");
        try {
          // (loaded by an answer, it looks for no table in the document it finds: that one never asked for it)
          hasOwn(self, "__borgoIslands") || (self.__borgoIslands = 0);
          await import(file(x));
        } catch {
          refuse("component");
        }
        // (what is drawn next is not drawn without its style)
        await theirs().sheets(y);
        for (const row of Object.values(all)) row[3] = 1;
      }
    } else if (kind === "w" || kind === "x") {
      if (!mine.drawn) refuse("order");
      if (line.length !== 4 || !count(x, 1)) refuse("frame");
      const wait = mine.waits.get(x);
      if (!wait || wait.done) refuse("number");
      wait.done = 1;
      mine.open--;
      // (a part that failed leaves what stands in for it, and says a digest and nothing else)
      if (kind === "x") {
        if (!isText(y) || !/^[\w-]{0,64}$/.test(y)) refuse("frame");
        // (what the place showed before is of the page before, and has waited long enough)
        const held = wait.at.filter((p) => !p.f && !p.z);
        if (held[0]) commit(() => held.forEach((p) => (remake(p.k, p.n[2], renew(p.s.$t)), (p.f = 1))));
      } else {
        check(y, wait.space, wait.clients, 0);
        // (the first of the tab: the entry is told of an island as it is drawn, so it is there before)
        await isles();
        if (over()) return;
        a = mine;
        wait.n = y;
        commit(() => wait.at.forEach((p) => p.z || shows(p, y)));
      }
    } else if (kind === "z") {
      if (line.length !== 3 || x !== lines - 1) refuse("count");
      if (!mine.drawn) refuse("order");
      if (mine.open) refuse("truncated");
      ended = () => {};
    } else refuse("frame");
  };
  // (the islands of a page hydrated whole are that page's: the entry leaves them, as it starts)
  const isles = () => {
    if (mine.islands && (globalThis.__BORGO_ADAPTERS__ ? !islands() || islands().bare : !islands())) {
      self.__bq = tab.whole;
      return tab.islands ? import(file(tab.islands)) : refuse("component");
    }
  };
  const ready = async () => {
    if (!files) refuse("template");
    if (mine.templates) return;
    await files;
    mine.templates ||= { __proto__: null, ...tab.held.get(head.tpl) };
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
