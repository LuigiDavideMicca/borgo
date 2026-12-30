"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

// a row of the index the build writes for the docs (content.ts, search: true):
// the opening of a page, then one per section
type Entry = { url: string; slug: string; title: string; heading: string; id: string; text: string };

const score = (e: Entry, words: string[]) => {
  let total = 0;
  const heading = (e.heading || e.title).toLowerCase();
  const page = e.title.toLowerCase();
  const text = e.text.toLowerCase();
  for (const w of words) {
    if (heading.startsWith(w)) total += 12;
    else if (heading.includes(w)) total += 8;
    else if (page.includes(w)) total += 4;
    else if (text.includes(w)) total += 1;
    else return 0;
  }
  // a page itself before its sections, when both match as well
  return total + (e.id === "" ? 2 : 0);
};

// Find a page or a section of the docs by a few letters. The index is one
// file of the build, fetched the first time the field is opened and not before.
export function DocsSearch({ index: file }: { index: string }) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState<Entry[] | null>(null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName ?? "")) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    document.documentElement.setAttribute("data-search-open", "");
    if (!index) {
      fetch(file)
        .then((r) => (r.ok ? r.json() : []))
        .then((entries: Entry[]) => setIndex(entries))
        .catch(() => setIndex([]));
    }
    return () => document.documentElement.removeAttribute("data-search-open");
  }, [open, index, file]);

  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!index) return [];
    if (!words.length) return index.filter((e) => e.id === "").slice(0, 8);
    return index
      .map((e) => ({ e, s: score(e, words) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 12)
      .map((x) => x.e);
  }, [q, index]);

  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const href = (e: Entry) => `${e.url}${e.id ? `#${e.id}` : ""}`;
  const go = (e: Entry) => {
    setOpen(false);
    window.location.href = href(e);
  };

  return (
    <>
      <button type="button" className="search-open" data-live-piece="" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="m13 13 4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <span>Search the docs</span>
        <kbd>{mac ? "⌘" : "Ctrl"} K</kbd>
      </button>
      {/* the dialog hangs from <body>: inside the sticky side column it would
          share that column's stacking context, and the page's code blocks and
          headings would paint over it */}
      {open &&
        createPortal(
          <div className="search-veil" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
            <div className="search" role="dialog" aria-modal="true" aria-label="Search the docs">
              <div className="search-head">
                <input
                  ref={input}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="A page, a function, a setting…"
                  aria-label="Search"
                  role="combobox"
                  aria-expanded="true"
                  aria-controls="search-list"
                  aria-activedescendant={found[at] ? `hit-${at}` : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setOpen(false);
                    else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setAt((i) => Math.min(found.length - 1, i + 1));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setAt((i) => Math.max(0, i - 1));
                    } else if (e.key === "Enter" && found[at]) go(found[at]);
                  }}
                />
                {/* a phone has no Esc: the dialog fills its screen and closes here */}
                <button type="button" className="search-close" onClick={() => setOpen(false)}>
                  Close
                </button>
              </div>
              <ul id="search-list" role="listbox" ref={list}>
                {index === null && <li className="search-note">Fetching the index…</li>}
                {index !== null && found.length === 0 && <li className="search-note">Nothing matches that.</li>}
                {found.map((e, i) => (
                  <li key={e.slug + e.id} id={`hit-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)}>
                    <a href={href(e)} onClick={() => setOpen(false)} tabIndex={-1}>
                      <b>{e.heading || e.title}</b>
                      {e.id !== "" && <span className="hit-page">{e.title}</span>}
                      <span className="hit-text">{e.text}</span>
                    </a>
                  </li>
                ))}
              </ul>
              <p className="search-keys">
                <kbd>↑</kbd>
                <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close
              </p>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
