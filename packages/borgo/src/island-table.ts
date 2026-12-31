// What a page that does not hydrate says of its islands, React's and those of
// other frameworks, in one table at the end of its body and nowhere else: by
// the id of each, its name, when it is taken over, and its props. A marker
// holds the id and the key of the page. So markup that something put in the
// page can at most name an island the server drew, with the props it was drawn with
export type IslandRow = [name: string, client: string, props: unknown];
export type IslandTable = { key: string; rows: Record<string, IslandRow>; taken: Map<string, Element> };

// (a <div>, whose properties no child can stand in front of)
export const MARKER = "div[data-borgo-island]";

// Asked of the prototype and not of the object: an <img name="querySelectorAll">
// is a property of the document, and an <input name="contains"> one of its form,
// that stand in front of the method
export const find = <E extends Element = Element>(root: Document | Element, selector: string): E[] => [...(root instanceof Document ? Document : Element).prototype.querySelectorAll.call(root, selector)] as E[];

// The table of a document: the one with the key that the tags of borgo's own
// entries, the last of the page, say. Markup can hold a table, and an open
// <script> before the real one can swallow it, but it does not know the key.
// Tags that say two keys, or more than one table of the key, are none.
// `known`: the key as the answer that brought the document said it outside of
// it, in a header of borgo's. A document that is fetched runs nothing and asks no
// policy, so a tag in it proves nothing, and is not looked at
export function readIslandTable(from: Document, known?: string): IslandTable | null {
  // Two keys have a comma between them, which no key of borgo's has, and are no
  // table's: everybody may read the key of a kept page, and write a table for the two
  const key = known ?? [...new Set(find(from, `script[${LOADER}]`).map((one) => one.getAttribute(LOADER)))].join();
  if (!key) return null;
  const found = find(from, `script[${TABLE}]`).filter((one) => one.getAttribute(TABLE) === key && !/,/.test(key));
  if (found.length === 1) return { key, rows: JSON.parse(found[0]!.textContent!) as IslandTable["rows"], taken: new Map() };
  console.error(`borgo: no island is mounted, the page holds ${found.length} tables of them`);
  return null;
}
const LOADER = "data-borgo-loader";
const TABLE = "data-borgo-islands";

// Hands over the markers under `root` that are islands of the page, of those in `known` by name
export function eachIsland(root: Document | Element, { key, rows, taken }: IslandTable, known: object, mount: (el: Element, row: IslandRow, id: string) => void): void {
  const met = new Map<string, Element | null>();
  for (const el of find(root, `${MARKER}[data-borgo-key="${key}"]`)) {
    const id = el.getAttribute("data-borgo-iid")!;
    // two of one id: one of them is not the server's, and which is not known
    if (Object.hasOwn(rows, id)) met.set(id, met.has(id) ? null : el);
  }
  for (const [id, el] of met) {
    // the marker an id was taken in keeps it for as long as it is in the page
    const before = taken.get(id);
    if (!el || !Object.hasOwn(known, rows[id]![0]) || (before !== el && before?.isConnected)) continue;
    taken.set(id, el);
    mount(el, rows[id]!, id);
  }
}
