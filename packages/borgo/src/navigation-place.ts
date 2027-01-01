"use client";
// Where a page by data may be shown over another one (docs/design/navigation-format.md, 7.8): around a slot of a layout
// that has such a page, in the document as in an answer. It is a client component like any other, so what stands in the
// slot is in the tree of the page, under the providers of the layout, and what is shown in its stead is there too; what
// the slot had is kept by the runtime, as the children of any component that does not draw them now. In no app that has
// no such page (navigation-build.ts).
import { useCallback, useSyncExternalStore, type ReactNode } from "react";

// `is`, in the slot `of`; and the places of the page. What draws an answer (navigation-client.js, lay) is another file, and
// the entries of two pages may each have a copy of this one: so it is the tab's. (Its own: a browser answers a name with the
// element that has it)
type Board = { of?: string; is?: ReactNode; all: Set<{ name: string; draw: () => void }> };
const tab = globalThis as unknown as { __bo: Board };
const board = Object.hasOwn(tab, "__bo") ? tab.__bo : (tab.__bo = { all: new Set() });

export function Place({ name, children }: { name: string; children?: ReactNode }) {
  const on = useCallback((draw: () => void) => {
    const one = { name, draw };
    board.all.add(one);
    return () => void board.all.delete(one);
  }, [name]);
  // (a component of it that waits is held by the Suspense every page in a slot stands in: router.ts, slotProps)
  return useSyncExternalStore(on, () => (board.of === name ? board.is : null), () => null) ?? children;
}
