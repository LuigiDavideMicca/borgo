// Radix Slot and Slottable over children a server component wrote: `asChild` is cloneElement and Children on what
// the component was handed, by a library nobody here wrote. Added to the comparison's table and pages (server.ts,
// libraries/entry.ts) where this folder is installed.
// @ts-nocheck
import { createElement as h, useState } from "react";
import { Slot, Slottable } from "@radix-ui/react-slot";
import { L, table } from "../client";
import { scenarios } from "../pages";

// the component is its child, with its own props merged in
export function RButton({ asChild, children }) {
  const [n, set] = useState(0);
  const Comp = asChild ? Slot : "button";
  return h(Comp, { className: "rbtn", "data-n": n, onClick: () => (L("rbutton: click " + n), set(n + 1)) }, children);
}
// ...and with Slottable: an icon beside what the child holds
export function RIcon({ asChild, children }) {
  const [n, set] = useState(0);
  const Comp = asChild ? Slot : "button";
  return h(Comp, { className: "ricon", "data-n": n, onClick: () => (L("ricon: click " + n), set(n + 1)) }, h("span", { className: "icon" }, "*"), h(Slottable, null, children));
}

table.push(RButton, RIcon);
scenarios.push({
  id: "lib-radix-slot",
  title: "Radix Slot (asChild) and Slottable over a child a server component wrote",
  Page: () =>
    h(
      "main",
      null,
      h(RButton, { asChild: true }, h("a", { href: "#one", className: "link", "data-own": "1" }, h("b", null, "go"), " there")),
      h(RIcon, { asChild: true }, h("a", { href: "#two", className: "second" }, "label ", h("i", null, "x"))),
      h(RButton, null, h("u", null, "plain")),
    ),
  async run({ click, log }) {
    const say = () => [...document.querySelectorAll("main > *")].map((el) => el.tagName.toLowerCase() + "." + el.className + "[" + el.getAttribute("data-n") + "," + el.getAttribute("href") + "," + el.getAttribute("data-own") + "]=" + el.textContent + "<" + [...el.children].map((c) => c.tagName.toLowerCase()).join(",") + ">").join(" | ");
    log("first: " + say());
    const nodes = [...document.querySelectorAll("main > *, main b, main i")];
    await click("a.link");
    await click("a.link");
    await click("a.second");
    await click("button.rbtn");
    log("after: " + say() + " | the same nodes: " + nodes.every((n) => n.isConnected));
  },
});
