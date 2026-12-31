// What a server page loads whose client components all say `export const hydrate = "visible"` (BORGO_ENGINE=2): the
// markers they stand between are read, and the page's entry - the components, and React - is asked for when the first of
// them is within half a screen of the window, or at the first pointer, touch, key or focus on the page. Then the whole page
// starts, one tree as ever: nothing here draws anything. `.borgo/b-wait.tsx` is this file, the same for every such page.
//
// THE TIME IN BETWEEN is new: the entry used to read a document that had just been parsed. Whatever puts HTML in the page
// since - a chat, an island - can write a comment as a marker is written, and in a page the front keeps everybody can
// read the word that tells the server's from a visitor's. So the markers are read now, and are given another word,
// which is in no document (boundary-runtime.js, scan: a comment without it is the app's own)

type Entry = { live: (then: () => void) => void };
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

export function waitForNear(): void {
  const page = self as unknown as { __b: [word: string, ...records: unknown[]]; __bw: string[] };
  const [entry, ...preload] = page.__bw as [string, ...string[]];
  const was = page.__b[0];
  const word = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(36)).join("");
  page.__b[0] = word;

  // (asked of the prototypes: a form and the document answer with a control or a picture of that name)
  const walk = (root: Node, what: number) => Document.prototype.createTreeWalker.call(document, root, what);
  const all = <E extends Element>(root: Document | Element, selector: string) => [...(root === document ? Document : Element).prototype.querySelectorAll.call(root, selector)] as E[];
  const make = <K extends keyof HTMLElementTagNameMap>(name: K) => Document.prototype.createElement.call(document, name) as HTMLElementTagNameMap[K];
  const NODES = 129; // elements and comments

  const near: Element[] = [];
  // the elements of a client component, as the server drew it; or what it stands in, where it drew none
  const add = (marker: Comment) => {
    const at = walk(marker.parentNode!, NODES);
    at.currentNode = marker;
    const before = near.length;
    for (let n = at.nextSibling(); n && !/^~\//.test((n as Comment).data); n = at.nextSibling())
      // (one that has no box of its own is where what it holds is)
      if (n instanceof Element) near.push(...(getComputedStyle(n).display === "contents" ? all(n, "*") : [n]));
    if (near.length === before) near.push(marker.parentNode as Element);
  };
  const read = (root: Node) => {
    const at = walk(root, 128);
    for (let c; (c = at.nextNode() as Comment | null); ) {
      const { data } = c;
      const kind = /^~(\/?[bcselrfmp])\d+\.(.+)$/.exec(data);
      if (kind?.[2] !== was) continue;
      c.data = data.slice(0, -was.length) + word;
      if (/^[bc]/.test(kind[1]!) && root === document) add(c);
      // (what no client component has drawn yet waits in a template, which says whose it is itself)
      const t = c.nextSibling;
      const says = /^[lf]/.test(kind[1]!) && t instanceof HTMLTemplateElement && t.getAttribute("data-b");
      if (!says || !says.startsWith(data)) continue;
      t.setAttribute("data-b", c.data + says.slice(data.length));
      read(t.content);
    }
  };
  read(document);

  // a step through history to an entry that an earlier life of this document pushed: its page is another one, and what
  // draws pages by data is not here yet (boundary-runtime.js, travel)
  const here = () => location.href.split("#")[0];
  const from = here();
  const pop = () => here() !== from && location.reload();
  if (globalThis.__BORGO_NAVIGATION__) addEventListener("popstate", pop);

  // What was typed before React came stays in its field, and the component that holds the field's value has not heard of
  // it: it would put its own back the next time it is drawn. It is told once it is there, as React is told of any change.
  // (_valueTracker: what React last knew of a field. A box that is ticked is not told: the event is a click, and a click is
  // everybody's around it)
  const typed = new Map<Field, string>();
  const chosen = (el: Field) => el instanceof HTMLSelectElement || el.type === "file";
  // what it shows when nobody has touched it, which is not always what is written: a range has a middle, an address is
  // trimmed, a list stands at the first that may be chosen. A field with the same attributes says it
  const untouched = (el: Field) => {
    if (el instanceof HTMLTextAreaElement) return el.defaultValue;
    if (el instanceof HTMLSelectElement) return (el.cloneNode(true) as Field).value;
    const own = make("input");
    for (const name of ["type", "min", "max", "step", "value"]) if (el.hasAttribute(name)) own.setAttribute(name, el.getAttribute(name)!);
    return own.value;
  };
  const note = () => {
    for (const el of all<Field>(document, "input,textarea,select")) {
      if ("_valueTracker" in el || /^(?:checkbox|radio)$/.test(el.type)) continue;
      if (el.value !== untouched(el)) typed.set(el, el.value);
    }
  };
  const tell = () => {
    for (const [el, value] of typed) {
      const known = (el as { _valueTracker?: { setValue: (value: string) => void } })._valueTracker;
      if (!known && !Object.keys(el).some((key) => key.startsWith("__reactProps"))) continue;
      typed.delete(el);
      if (el.value !== value && el.type !== "file") {
        // (typed on since, which React has heard; or drawn again already, with the component's own)
        if (!chosen(el) && el.value !== untouched(el)) continue;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
      }
      known?.setValue(`\0${value}`);
      el.dispatchEvent(new Event(chosen(el) ? "change" : "input", { bubbles: true }));
    }
  };

  let coming = false;
  let failed = false;
  // (asked for while a download was on its way: if that one fails there is one more, or who came near then would wait for
  // something else to happen)
  let again = false;
  const go = () => {
    again = coming;
    if (coming) return;
    coming = true;
    // (what the entry imports, asked for beside it; under the nonce of borgo's own tag, the last of the page)
    if (!failed)
      for (const href of preload) all(document, "head")[0]!.append(Object.assign(make("link"), { rel: "modulepreload", href, nonce: all<HTMLScriptElement>(document, "script[nonce]").at(-1)?.nonce ?? "" }));
    (import(entry) as Promise<Entry>).then(
      (here) => {
        watch.disconnect();
        if (globalThis.__BORGO_NAVIGATION__) removeEventListener("popstate", pop);
        note();
        here.live(() => void setTimeout(tell));
      },
      (error) => {
        // said once, and asked for again as the next is near or something is touched, or when the network is back
        coming = false;
        if (!failed) {
          failed = true;
          addEventListener("online", go);
          reportError(new Error("borgo: the client components of this page could not be loaded: no network, or a deploy took their files (docs/deploy.md)", { cause: error }));
        }
        if (again) go();
      },
    );
  };
  const watch = new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && go(), { rootMargin: "50%" });
  near.forEach((el) => watch.observe(el));
  for (const type of ["pointerdown", "touchstart", "keydown", "focusin"]) addEventListener(type, go, { capture: true, passive: true });
}
