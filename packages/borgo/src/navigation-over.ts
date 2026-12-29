// A page by data shown over another one, in a slot of a layout they share (docs/design/navigation-format.md, 7.8): what
// of it is for the apps that have such a page alone. A file of its own beside the router (navigation-build.ts,
// navigationOvers), which holds what a tab has to know before it asks: from where, and to where.
import { safeDecode } from "./router";
import { focusOn, plain } from "./tab";

const HEAD = "[autofocus], h1, h2, h3, h4";

export function overs(ways: [from: string, to: string][]) {
  const all = ways.map((way) => way.map((one) => new RegExp(one)) as [RegExp, RegExp]);
  // what had the keyboard when the first of them opened
  let back: Element | null = null;
  return {
    // whether a link from one address to the other may open there. (The server says whether it does)
    may(from: string, to: string): boolean {
      const [a, b] = [from, to].map((one) => safeDecode(one.split("?")[0]!)) as [string, string];
      return all.some(([x, y]) => x.test(a) && y.test(b));
    },
    // before it is drawn, and once it is: the keyboard goes in, unless what was drawn has taken it there itself
    before() {
      back ??= document.activeElement;
    },
    opened(nodes: Node[]) {
      const drawn = nodes.filter((node) => node instanceof HTMLElement);
      if (drawn.some((el) => plain(el).contains.call(el, document.activeElement))) return;
      const target = drawn.map((el) => (plain(el).matches.call(el, HEAD) ? el : (plain(el).querySelector.call(el, HEAD) as HTMLElement | null))).find((el) => el) ?? drawn[0];
      if (!target) return;
      // (a heading takes the keyboard from code once it says so, and is no stop of the Tab key)
      target.tabIndex < 0 ? focusOn(target) : target.focus({ preventScroll: true });
    },
    // the page under it is the page again. (`stays`: another page comes, which says where the keyboard goes)
    closed(stays?: boolean) {
      if (stays && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
      back = null;
    },
    // Escape goes back to the page under it, whoever drew what is shown. What is shown may hear it too, and close by a
    // step back of its own: it is asked first, and this is one step or none
    escape(open: () => unknown, leave: () => void) {
      window.addEventListener("keydown", (event) => {
        const was = open();
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !was) return;
        setTimeout(() => open() === was && leave(), 100);
      });
    },
  };
}
export type Overs = ReturnType<typeof overs>;
