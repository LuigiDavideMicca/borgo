// What the static pages of this site need a browser to do, and no more: a
// handful of listeners on the document, so a page that ships no page
// JavaScript still copies a command, switches its colours and opens its menu.
(function () {
  var doc = document;

  doc.addEventListener("click", function (e) {
    var el = e.target instanceof Element ? e.target : null;
    if (!el) return;

    var copy = el.closest("[data-copy]");
    if (copy) {
      var text = copy.getAttribute("data-copy");
      if (!text) {
        var from = copy.closest("[data-copy-root]") || copy.parentElement;
        var code = from && from.querySelector("code");
        text = code ? code.innerText : "";
      }
      if (navigator.clipboard && text) {
        navigator.clipboard.writeText(text.replace(/\n$/, "")).then(function () {
          copy.setAttribute("data-copied", "");
          var live = copy.querySelector("[data-copy-label]");
          var was = live && live.textContent;
          if (live) live.textContent = "Copied";
          setTimeout(function () {
            copy.removeAttribute("data-copied");
            if (live && was) live.textContent = was;
          }, 1600);
        });
      }
      return;
    }

    if (el.closest("[data-theme-toggle]")) {
      var next = window.borgoTheme && window.borgoTheme.toggle();
      var btn = el.closest("[data-theme-toggle]");
      if (btn && next) btn.setAttribute("aria-pressed", String(next === "dark"));
      return;
    }

    var menu = el.closest("[data-menu-toggle]");
    if (menu) {
      var open = doc.documentElement.toggleAttribute("data-menu-open");
      menu.setAttribute("aria-expanded", String(open));
      return;
    }
    if (el.closest(".nav-links a")) doc.documentElement.removeAttribute("data-menu-open");
  });

  doc.addEventListener("keydown", function (e) {
    if (e.key === "Escape") doc.documentElement.removeAttribute("data-menu-open");
  });

  // a copy button on every block of code in the docs, added here so that the
  // generated html stays plain
  function dress() {
    doc.querySelectorAll(".prose pre.code:not([data-dressed])").forEach(function (pre) {
      pre.setAttribute("data-dressed", "");
      pre.setAttribute("data-copy-root", "");
      var b = doc.createElement("button");
      b.type = "button";
      b.className = "copy";
      b.setAttribute("data-copy", "");
      b.innerHTML = '<span data-copy-label>Copy</span>';
      pre.appendChild(b);
    });
  }

  // sections arrive as they are scrolled to. Without this script, or for
  // whoever asked for less motion, they are simply there
  function reveal() {
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var items = doc.querySelectorAll("[data-reveal]:not([data-seen])");
    if (still || !("IntersectionObserver" in window)) {
      items.forEach(function (n) {
        n.setAttribute("data-seen", "");
      });
      return;
    }
    doc.documentElement.setAttribute("data-reveal-ready", "");
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            en.target.setAttribute("data-seen", "");
            io.unobserve(en.target);
          }
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    items.forEach(function (n) {
      io.observe(n);
    });
  }

  // the docs' own table of contents says where the reader is
  function spy() {
    var links = doc.querySelectorAll(".toc a[href^='#']");
    if (!links.length || !("IntersectionObserver" in window)) return;
    var byId = {};
    links.forEach(function (a) {
      byId[decodeURIComponent(a.getAttribute("href").slice(1))] = a;
    });
    var current = null;
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          var a = byId[en.target.id];
          if (!a || a === current) return;
          if (current) current.removeAttribute("aria-current");
          a.setAttribute("aria-current", "location");
          current = a;
        });
      },
      { rootMargin: "-12% 0px -72% 0px" },
    );
    Object.keys(byId).forEach(function (id) {
      var h = doc.getElementById(id);
      if (h) io.observe(h);
    });
  }

  function ready() {
    dress();
    reveal();
    spy();
    var t = doc.querySelector("[data-theme-toggle]");
    if (t) t.setAttribute("aria-pressed", String(doc.documentElement.dataset.theme === "dark"));
  }
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", ready);
  else ready();
})();
