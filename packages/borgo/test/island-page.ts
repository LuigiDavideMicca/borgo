// What the server sends of a page nothing hydrates, for the tests that have a DOM and no server:
// its markup, the table of its islands, and the tag that says the key.
import * as React from "react";
import type { IslandWatch } from "../src/adapter-islands";
import { islandServerElement, PageIslands } from "../src/island-server";
import { withIslandWatch } from "../src/internal";

export const serverElement = islandServerElement(React as never, () => false, ({ children }) => children);

export function drawnPage(element: unknown, render: (element: never) => string, key = "k3y"): string {
  const told = new PageIslands(() => key);
  const html = render(withIslandWatch(element as never, Object.assign(() => {}, { react: told }) as IslandWatch) as never);
  told.see(new TextEncoder().encode(html));
  const { table, tag } = told.tail((text) => text);
  return `${html}${table}<script type="text/plain"${tag}></script>`;
}
