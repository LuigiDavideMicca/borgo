// The pages of e2e/boundaries-tree.e2e.ts that nobody picked by hand: the grammar of children, gone through whole.
// Every value that draws nothing (and the ones that look like one) as the only child, the first, one in the middle
// and the last, of a host element, of a Fragment and of a client component, one, two and three levels below the
// client component that is handed it - which reads everything while it renders, or only later, or never.
// One page per container, depth and way of reading (27); each holds every value at every place (52 cases, one
// client component each), so that a case that breaks is named by the line that differs.
// (Written after `<div>{null}</div>` among server children stopped a whole page: sixty hand-picked pages had not
// one element whose only child was null.)
// @ts-nocheck
import { Fragment, createElement as h } from "react";
import { GBox, Gram, lookers } from "./client";

export const VALUES = [
  ["null", () => null],
  ["undefined", () => undefined],
  ["false", () => false],
  ["true", () => true],
  ['""', () => ""],
  ["0", () => 0],
  ["NaN", () => NaN],
  ["[]", () => []],
  ["[null]", () => [null]],
  ['[""]', () => [""]],
  ["[false,0]", () => [false, 0]],
  ["[undefined,true]", () => [undefined, true]],
  ["[[],[null,[undefined]]]", () => [[], [null, [undefined]]]],
];
export const PLACES = {
  only: (v) => [v],
  first: (v) => [v, h("b", null, "x"), "t"],
  middle: (v) => [h("b", null, "x"), v, "t"],
  last: (v) => [h("b", null, "x"), "t", v],
};
export const CONTAINERS = {
  host: (kids) => h("p", null, ...kids),
  fragment: (kids) => h(Fragment, null, ...kids),
  client: (kids) => h(GBox, null, ...kids),
};
export const MODES = ["early", "late", "unread"];
const under = (depth, inner) => (depth > 1 ? h("div", { className: "d" + depth }, under(depth - 1, inner)) : inner);
// what the document holds of a case: tags, classes and texts (no comment, and a text cut in two is one text)
const shape = (n) => (n.nodeType === 3 ? n.data : n.nodeType !== 1 ? "" : `<${n.localName}${n.className ? "." + n.className : ""}>${[...n.childNodes].map(shape).join("")}</>`);

export const grammar = [];
for (const container in CONTAINERS) {
  for (const depth of [1, 2, 3]) {
    for (const mode of MODES) {
      grammar.push({
        id: `grammar-${container}-${depth}-${mode}`,
        title: `every empty value at every place of a ${container === "host" ? "host element" : container === "fragment" ? "Fragment" : "client component"}, ${depth} below the component it is handed to, ${mode === "early" ? "read while rendering" : mode === "late" ? "read late" : "never read"}`,
        Page: () => h("main", null, VALUES.flatMap(([said, make]) => Object.keys(PLACES).map((place) => h(Gram, { key: said + place, name: `${said} ${place}`, mode }, under(depth, CONTAINERS[container](PLACES[place](make()))))))),
        async run({ log, settle }) {
          for (const look of lookers.splice(0)) {
            try {
              look();
            } catch (e) {
              log("a late read threw: " + e.message);
            }
          }
          await settle();
          const cases = [...document.querySelectorAll("[data-g]")];
          for (const el of cases) log(`${el.getAttribute("data-g")}: ${shape(el)}`);
          log("cases: " + cases.length);
        },
      });
    }
  }
}
