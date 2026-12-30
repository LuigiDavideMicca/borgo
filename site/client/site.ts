// What the static pages of this site need a browser to do, and no more: a
// handful of listeners on the document, so a page that ships no page
// JavaScript still copies a command and says what it weighed. A client entry: borgo
// bundles it, names it by its hash and loads it where pages/_layout.tsx asks
// for it, under the page's nonce. The colours are borgo's too:
// setTheme writes the cookie of theme.ts and repaints the page.
import { setTheme, type Theme } from "borgo-framework";

const doc = document;

doc.addEventListener("click", (e) => {
  const el = e.target instanceof Element ? e.target : null;
  if (!el) return;

  // a heading of this page chosen in a list that lies over the page: the list goes
  if (el.closest("[popover] a[href^='#']")) el.closest<HTMLElement>(":popover-open")?.hidePopover();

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
});

// the three colours, in the header: the form of components/ThemeToggle.tsx,
// answered here instead of by /_theme. The buttons follow <html>, whoever paints it
function colours() {
  const form = doc.querySelector<HTMLFormElement>("form.theme");
  if (!form) return;
  const root = doc.documentElement;
  const mark = () => {
    for (const button of form.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.value === root.dataset.theme));
  };
  form.addEventListener("submit", (e) => {
    const chosen = (e.submitter as HTMLButtonElement | null)?.value;
    if (!chosen) return;
    e.preventDefault();
    setTheme(chosen as Theme);
  });
  new MutationObserver(mark).observe(root, { attributeFilter: ["data-theme"] });
  // a page the browser kept while another one was read: the choice may be newer
  addEventListener("pageshow", (e: PageTransitionEvent) => {
    const kept = e.persisted && /(?:^|; )borgo_theme=(\w+)/.exec(doc.cookie)?.[1];
    if (kept && kept !== root.dataset.theme) setTheme(kept as Theme);
  });
}

// "You choose the pieces that move", for a finger: a touched piece of the code
// stays lit until another is, or it is touched again. A mouse and the keyboard
// need no script for it (styles/home.scss)
function choose() {
  const scene = doc.querySelector<HTMLElement>(".pick");
  scene?.addEventListener("click", (e) => {
    const piece = (e.target as Element).closest<HTMLElement>("[data-lights]")?.dataset.lights;
    if (!piece) return;
    if (scene.dataset.lit === piece) delete scene.dataset.lit;
    else scene.dataset.lit = piece;
  });
}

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
    // code wider than its block scrolls, with the arrow keys as well
    const code = pre.querySelector<HTMLElement>("code");
    if (code && code.scrollWidth > code.clientWidth) code.tabIndex = 0;
  }
}

// the light on the village: veneer looks lighter or darker as light crosses its
// grain. One number, --th, turns with the pointer and the scroll, and
// style.scss works out every piece from it. Nothing moves by itself, and
// nothing at all for whoever asked for less motion
function light() {
  const scene = doc.querySelector<HTMLElement>("[data-light]");
  if (!scene || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const over = scene.parentElement ?? scene;
  let turn = 0.8;
  let asked = 0;
  const to = (next: number) => {
    turn = next;
    asked ||= requestAnimationFrame(() => {
      asked = 0;
      scene.style.setProperty("--th", `${turn.toFixed(3)}rad`);
    });
  };
  over.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") to((e.clientX / innerWidth) * 2.6 + e.clientY / 900);
  });
  addEventListener("scroll", () => scrollY < over.offsetHeight && to(0.8 + scrollY / 260), { passive: true });
}

// The last line of every page: what it weighed, counted here from what the
// browser says of each file. transferSize is what came over the network,
// encodedBodySize what the file weighs compressed, wherever it came from
function weigh() {
  const line = doc.querySelector<HTMLElement>("[data-weighed]");
  if (!line) return;
  const kB = (bytes: number) => `${Math.round(bytes / 1000).toLocaleString("en-US")} kB`;
  const say = () => {
    const files = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")] as PerformanceResourceTiming[];
    let all = 0;
    let sent = 0;
    let code = 0;
    for (const file of files) {
      all += file.encodedBodySize || 0;
      sent += file.transferSize || 0;
      if (/\.js(\?|$)/.test(file.name)) code += file.encodedBodySize || 0;
    }
    if (!all) {
      line.textContent = "Your browser does not say what this page weighed.";
      return;
    }
    // an island, a "use client" component of a server page, or the colours
    const live = doc.querySelectorAll("[data-borgo-island]").length + doc.querySelectorAll("[data-live-piece]").length;
    const pieces = live === 0 ? "No piece of it runs in your browser" : live === 1 ? "One piece of it runs in your browser" : `${live} pieces of it run in your browser`;
    const had = sent < all * 0.9 ? ` Your browser already had ${sent < 1000 ? "nearly all" : kB(all - sent)} of it.` : "";
    line.textContent = `This page weighs ${kB(all)}, ${kB(code)} of it code. ${pieces}.${had}`;
  };
  // a picture further down is fetched when it is scrolled to, and counts too
  const later = () => {
    say();
    new PerformanceObserver(say).observe({ type: "resource" });
  };
  if (doc.readyState === "complete") later();
  else addEventListener("load", () => setTimeout(later));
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
colours();
dress();
choose();
light();
weigh();
spy();
