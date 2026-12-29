// A page as a text: elements with their languages, attributes, what a field holds, texts side by side as one.
// No comment, no script, nothing of the renderer's own, and useId's values by the place they first come at. Whole in itself: a browser is given its text
export function read(root: Node): string {
  const kids = (of: Node): unknown[] => {
    const out: unknown[] = [];
    for (const n of Array.from(of.childNodes)) {
      if (n.nodeType === 3) {
        if (typeof out.at(-1) === "string") out[out.length - 1] += (n as Text).data;
        else if ((n as Text).data) out.push((n as Text).data);
      }
      if (n.nodeType !== 1) continue;
      const e = n as Element;
      const name = Element.prototype.getAttribute;
      if (/^(script|template)$/.test(e.localName) || (e.localName === "div" && /S:/.test(name.call(e, "id") ?? "")) || (e.localName === "link" && /^(module)?preload$/.test(name.call(e, "rel") ?? ""))) continue;
      // (rows that came late came in a table of their own, which React's script leaves behind)
      if (e.localName === "table" && e.hasAttribute("hidden") && !e.querySelector("td")) continue;
      const attrs = Array.from(Object.getOwnPropertyDescriptor(Element.prototype, "attributes")!.get!.call(e) as NamedNodeMap).map((a) => `${a.namespaceURI?.split("/").at(-1) ?? ""}|${a.name}=${a.name === "data-borgo-iid" ? "ID" : a.value}`).sort();
      const field = /^(input|textarea|select)$/.test(e.localName) ? [(e as HTMLInputElement).value, (e as HTMLInputElement).checked ?? null] : [];
      out.push([(e.namespaceURI ?? "").split("/").at(-1) + ":" + e.localName, attrs, ...field, ...kids(e)]);
    }
    return out;
  };
  const ids = new Map<string, number>();
  return JSON.stringify(kids(root)).replace(/[\w-]*?_?[Rr]_[0-9a-zH]*_/g, (id) => (ids.has(id) || ids.set(id, ids.size), "ID" + ids.get(id)));
}
