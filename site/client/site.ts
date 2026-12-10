// What the static pages of this site need a browser to do, and no more: a
// handful of listeners on the document, so a page that ships no page
// JavaScript still copies a command and opens its menu. A client entry: borgo
// bundles it, names it by its hash and loads it where pages/_layout.tsx asks
// for it, under the page's nonce. The colours are theme.ts's, not this file's.
const doc = document;

doc.addEventListener("click", (e) => {
  const el = e.target instanceof Element ? e.target : null;
  if (!el) return;

  const copy = el.closest("[data-copy]");
  if (copy) {
    // data-copy="a command" copies that; a bare data-copy, which React
    // writes as "true", copies the code of the block the button stands in
    let text = copy.getAttribute("data-copy");
    if (!text || text === "true") {
      const from = copy.closest("[data-copy-root]") ?? copy.parentElement;
      text = from?.querySelector<HTMLElement>("code")?.innerText ?? "";
    }
    if (navigator.clipboard && text) {
      void navigator.clipboard.writeText(text.replace(/\n$/, "")).then(() => {
        copy.setAttribute("data-copied", "");
        const live = copy.querySelector("[data-copy-label]");
        const was = live?.textContent;
        if (live) live.textContent = "Copied";
        setTimeout(() => {
          copy.removeAttribute("data-copied");
          if (live && was) live.textContent = was;
        }, 1600);
      });
    }
    return;
  }

  const menu = el.closest("[data-menu-toggle]");
  if (menu) {
    const open = doc.documentElement.toggleAttribute("data-menu-open");
    menu.setAttribute("aria-expanded", String(open));
    return;
  }
  if (el.closest(".nav-links a")) doc.documentElement.removeAttribute("data-menu-open");
});

doc.addEventListener("keydown", (e) => {
  if (e.key === "Escape") doc.documentElement.removeAttribute("data-menu-open");
});

// a copy button on every block of code in the docs, added here so that the
// rendered html stays plain
function dress() {
  for (const pre of doc.querySelectorAll(".prose pre.code:not([data-dressed])")) {
    pre.setAttribute("data-dressed", "");
    pre.setAttribute("data-copy-root", "");
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "copy";
    button.setAttribute("data-copy", "");
    const label = doc.createElement("span");
    label.setAttribute("data-copy-label", "");
    label.textContent = "Copy";
    button.append(label);
    pre.append(button);
  }
}

// sections arrive as they are scrolled to. Without this script, or for
// whoever asked for less motion, they are simply there
function reveal() {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const items = doc.querySelectorAll("[data-reveal]:not([data-seen])");
  if (still || !("IntersectionObserver" in window)) {
    for (const item of items) item.setAttribute("data-seen", "");
    return;
  }
  doc.documentElement.setAttribute("data-reveal-ready", "");
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.setAttribute("data-seen", "");
        seen.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
  );
  for (const item of items) seen.observe(item);
}

// the docs' own table of contents says where the reader is
function spy() {
  const links = doc.querySelectorAll<HTMLAnchorElement>(".toc a[href^='#']");
  if (!links.length || !("IntersectionObserver" in window)) return;
  const byId = new Map<string, HTMLAnchorElement>();
  for (const a of links) byId.set(decodeURIComponent(a.getAttribute("href")!.slice(1)), a);
  let current: HTMLAnchorElement | null = null;
  const here = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const a = byId.get(entry.target.id);
        if (!a || a === current) continue;
        current?.removeAttribute("aria-current");
        a.setAttribute("aria-current", "location");
        current = a;
      }
    },
    { rootMargin: "-12% 0px -72% 0px" },
  );
  for (const id of byId.keys()) {
    const heading = doc.getElementById(id);
    if (heading) here.observe(heading);
  }
}

// a module script runs once the document is parsed
dress();
reveal();
spy();
