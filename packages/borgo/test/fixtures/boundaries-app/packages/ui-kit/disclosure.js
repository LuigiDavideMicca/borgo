"use client";
import { createElement as h, useId, useState } from "react";

// a Radix-style pair: the trigger names its panel by id
export function Disclosure({ title, children }) {
  const id = useId();
  const [open, setOpen] = useState(true);
  return h("section", null, h("button", { "aria-controls": id, "aria-expanded": open, onClick: () => setOpen(!open) }, title), open ? h("div", { id, role: "region" }, children) : null);
}
