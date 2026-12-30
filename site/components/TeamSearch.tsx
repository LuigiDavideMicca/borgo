"use client";

import { Children, cloneElement, isValidElement, useState, type ReactElement, type ReactNode } from "react";

type Holder = ReactElement<{ children?: ReactNode }>;

// the words of an element the server drew: a client component may read them
const words = (node: ReactNode): string =>
  Children.toArray(node)
    .map((one) => (isValidElement(one) ? words((one as Holder).props.children) : String(one)))
    .join(" ");

// Runs on the server and in the browser. The list inside it comes from a
// server component: this one is handed its rows, and draws those that match.
export function Search({ label, children }: { label: string; children: ReactNode }) {
  const [asked, ask] = useState("");
  const list = Children.only(children) as Holder;
  const rows = Children.toArray(list.props.children);
  const wanted = asked.trim().toLowerCase();
  const found = wanted ? rows.filter((row) => words(row).toLowerCase().includes(wanted)) : rows;
  return (
    <>
      <div className="app-field" data-piece="client" data-live-piece="">
        <input type="search" value={asked} onChange={(e) => ask(e.target.value)} aria-label={label} placeholder={label} autoComplete="off" />
      </div>
      <div className="app-list" data-piece="server">
        {cloneElement(list, undefined, found)}
        <p className="app-none" role="status">
          {found.length === 0 ? "Nobody by that name. Try a role." : wanted ? <span className="sr">{`${found.length} found`}</span> : null}
        </p>
      </div>
    </>
  );
}
