// borgo dev's own bar, and in it the inspector of the page (dev-inspect.ts)
// and the panels packages add (packages.ts, dev.panels): a small button in a
// corner of every page of the developer's, closed until it is pressed, with a
// tab for each.
//
//   GET /__borgo/dev/panels.js        the bar's own script: borgo's code, no word of a package in it
//   GET /__borgo/dev/panels.json      the panels, for a page that has the session's token
//   GET /__borgo/dev/panels/<id>.js   a panel's module, by the key the list gave for it
//
// Who is answered is who the other dev tools answer (dev-errors.ts): this
// machine, by a loopback name, from a page of this origin, through no proxy -
// behind the go front, the caller the front says is that one. A panel is a
// package's code: it is never among the public assets, and a visitor of a
// dev server that listens on a network is told 403 for all three. The list
// asks for the token the developer's page carries; a module, which a browser
// imports with no header of the page's choosing, asks for a key made from
// that token and the panel's id, which says nothing of the token itself.
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { devCaller, devToken } from "./dev-errors";
import { DEV_INSPECT_PATH } from "./dev-inspect";
import { INSPECTOR_CSS, inspectorView } from "./dev-inspect-view";
import { DEV_PANEL_ID, DEV_PANELS_DIR, DEV_PANELS_INDEX, type DevPanel } from "./packages-panels";

export const DEV_PANELS_SCRIPT = "/__borgo/dev/panels.js";
export const DEV_PANELS_LIST = "/__borgo/dev/panels.json";
export const DEV_PANELS_PREFIX = "/__borgo/dev/panels/";
export const DEV_PANELS_VERSION = 1;
export const DEV_BAR_TAG = `<script type="module" src="${DEV_PANELS_SCRIPT}" data-borgo-dev></script>`;

export const panelKey = (id: string, token: string = devToken): string => createHash("sha256").update(`${token}\0panel\0${id}`).digest("hex").slice(0, 32);

const same = (given: string | null, expected: string): boolean => {
  if (given === null) return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE } });
const script = (body: string) => new Response(body, { headers: { "content-type": "text/javascript; charset=utf-8", ...NO_STORE } });

function listed(root: string): DevPanel[] {
  try {
    const value = JSON.parse(readFileSync(join(root, DEV_PANELS_DIR, DEV_PANELS_INDEX), "utf8")) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((one): one is DevPanel => typeof one?.id === "string" && DEV_PANEL_ID.test(one.id) && typeof one.title === "string" && typeof one.package === "string");
  } catch {
    return [];
  }
}

// `more`: what else the script of every developer's page does in this session (second-drawing.ts)
export type DevPanelsOptions = { root?: string; behindFront?: boolean; token?: string; more?: string };

// the three doors. null: not one of them
export function devPanels(req: Request, url: URL, options: DevPanelsOptions = {}): Response | null {
  const path = url.pathname;
  if (path !== DEV_PANELS_SCRIPT && path !== DEV_PANELS_LIST && !path.startsWith(DEV_PANELS_PREFIX)) return null;
  if (!devCaller(req, options.behindFront === true)) {
    return json({ error: "the dev panels answer this machine only, by a loopback name, from the app's own pages - and through no proxy" }, 403);
  }
  if (req.method !== "GET") return json({ error: "GET" }, 405);
  const root = options.root ?? process.cwd();
  const token = options.token ?? devToken;
  if (path === DEV_PANELS_SCRIPT) return script(DEV_PANELS_CLIENT + (options.more ?? ""));
  if (path === DEV_PANELS_LIST) {
    if (!same(req.headers.get("x-borgo-dev"), token)) return json({ error: "the panels are listed for a page of the running dev session: its token in the X-Borgo-Dev header" }, 403);
    return json({ version: DEV_PANELS_VERSION, panels: listed(root).map((panel) => ({ ...panel, src: `${DEV_PANELS_PREFIX}${panel.id}.js?k=${panelKey(panel.id, token)}` })) });
  }
  const id = /^([a-z][a-z0-9-]{0,63})\.js$/.exec(path.slice(DEV_PANELS_PREFIX.length))?.[1];
  // one of the panels the build listed, and nothing else that folder may hold
  if (!id || !listed(root).some((panel) => panel.id === id)) return json({ error: "no such panel" }, 404);
  if (!same(url.searchParams.get("k"), panelKey(id, token))) return json({ error: "a panel is loaded by the address the list of this dev session gave for it" }, 403);
  const file = join(root, DEV_PANELS_DIR, `${id}.js`);
  if (!existsSync(file)) return json({ error: "no such panel" }, 404);
  return script(readFileSync(file, "utf8"));
}

const BAR_CSS =
  ":host{--back:#fffaf3;--ink:#2b211a;--soft:#6d5a4b;--line:#dccbb8;--mark:#9c4524;--bad:#a3271b;--raised:#f4e9db}" +
  "@media (prefers-color-scheme:dark){:host{--back:#221b16;--ink:#f5ead9;--soft:#b5a08f;--line:#3d2f24;--mark:#e8a07e;--bad:#ef9a8a;--raised:#2c221b}}" +
  // each part is held by the corner it is in, and none moves as another opens:
  // a box that grew would be counted among the page's own layout shifts
  ".bar{color:var(--ink);font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}" +
  ".bar *{box-sizing:border-box}" +
  "button{font:inherit;color:var(--ink);background:var(--raised);border:1px solid var(--line);border-radius:6px;padding:4px 10px;cursor:pointer}" +
  "button:hover{border-color:var(--mark)}" +
  "button:focus-visible,.view:focus-visible{outline:2px solid var(--mark);outline-offset:2px}" +
  ".toggle{position:absolute;right:0;bottom:0;color:var(--mark);font-weight:700}" +
  ".open{position:absolute;right:0;bottom:38px;width:min(460px,calc(100vw - 24px));display:flex;flex-direction:column-reverse;gap:6px}" +
  ".row{display:flex;gap:6px;justify-content:space-between}" +
  ".tabs{display:flex;gap:4px;flex-wrap:wrap}" +
  "[role=tab][aria-selected=true]{background:var(--ink);color:var(--back);border-color:var(--ink)}" +
  ".hide{color:var(--soft);background:transparent;border-color:transparent}" +
  ".view:has(.page){height:min(70vh,calc(100vh - 110px))}" +
  ".view{max-height:min(70vh,calc(100vh - 110px));overflow:auto;overscroll-behavior:contain;padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--back)}" +
  "[hidden]{display:none!important}";

// The bar: borgo's own, the same for every app: the inspector of the page
// (dev-inspect-view.ts) in its first tab, and a tab for each panel of a
// package. It asks for the list with the token the page was given - a page
// that was given none is not the developer's, and shows nothing. Its styles
// are in its shadow root, by constructed sheets a policy of nonces has
// nothing to say about; each package's panel is drawn in a shadow root of its
// own, so a panel's styles, the bar's and the page's never meet. A panel's
// module is asked for when its tab is first opened. It is fixed over the
// page, which is laid out as if it were not there. "Hide" takes it away from
// this tab of the browser until the tab is closed.
//
// The colours are the error overlay's (overlay.ts), and on a light desktop
// the same browns on paper
export const DEV_PANELS_CLIENT = `// borgo dev: the bar of the dev tools, the page inspector and the panels of packages in it
const inspectorView = ${inspectorView.toString()};
const token = typeof window.__BORGO_DEV__ === "string" ? window.__BORGO_DEV__ : "";
const sheet = (css) => { const s = new CSSStyleSheet(); s.replaceSync(css); return s; };
const HIDDEN = "borgo:devbar";
const hidden = () => { try { return sessionStorage.getItem(HIDDEN) === "hidden"; } catch { return false; } };
async function bar() {
  if (!token || hidden() || document.querySelector("borgo-dev-tools")) return;
  let data = null;
  try {
    const answer = await fetch(${JSON.stringify(DEV_PANELS_LIST)}, { headers: { "X-Borgo-Dev": token } });
    if (answer.ok) data = await answer.json();
  } catch {}
  if (!data || document.querySelector("borgo-dev-tools")) return;
  const panels = Array.isArray(data.panels) ? data.panels : [];
  const host = document.createElement("borgo-dev-tools");
  host.style.cssText = "all:initial;position:fixed;right:12px;bottom:12px;width:0;height:0;z-index:2147483000";
  // closed: the bar is on every page of a session, and through an open root a
  // test of the app that looks for its one button finds the bar's as well
  const root = host.attachShadow({ mode: "closed" });
  root.adoptedStyleSheets = [sheet(${JSON.stringify(BAR_CSS + INSPECTOR_CSS)})];
  const make = (tag, name, text) => { const el = document.createElement(tag); if (name) el.className = name; if (text) el.textContent = text; return el; };
  const button = (name, text) => { const el = make("button", name, text); el.type = "button"; return el; };
  const wrap = make("div", "bar");
  const views = make("div", "views");
  const row = make("div", "row");
  const opened = make("div", "open");
  opened.hidden = true;
  const tabs = make("div", "tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "borgo dev");
  const toggle = button("toggle", "borgo");
  toggle.title = "borgo dev: inspect this page";
  toggle.setAttribute("aria-expanded", "false");
  let open = "";
  const all = [];
  const show = (id) => {
    open = id;
    for (const one of all) {
      const on = one.id === id;
      one.tab.setAttribute("aria-selected", String(on));
      one.tab.tabIndex = on || (!id && one === all[0]) ? 0 : -1;
      one.view.hidden = !on;
      if (on) one.opened(); else one.closed();
    }
  };
  const add = (id, title, about, name, opened, closed) => {
    const tab = button("", title);
    tab.setAttribute("role", "tab");
    tab.id = "tab-" + name;
    tab.dataset.panel = id;
    tab.title = about;
    const view = make("div", "view");
    view.setAttribute("role", "tabpanel");
    view.setAttribute("aria-labelledby", tab.id);
    view.id = "view-" + name;
    // what scrolls is reached by the keyboard as well
    view.tabIndex = 0;
    view.dataset.panel = id;
    tab.setAttribute("aria-controls", view.id);
    const one = { id, tab, view, opened: () => opened(view), closed: closed || (() => {}) };
    tab.addEventListener("click", () => show(open === id ? "" : id));
    all.push(one);
    tabs.append(tab);
    views.append(view);
    return one;
  };
  const expand = (on) => {
    toggle.setAttribute("aria-expanded", String(on));
    opened.hidden = !on;
    show(on ? "@page" : "");
  };
  const page = make("div", "page");
  const inspector = inspectorView(page, token, ${JSON.stringify(DEV_INSPECT_PATH)});
  add("@page", "Page", "this page: its route, its cache, its time and its bytes", "page", () => inspector.watch(), () => inspector.rest()).view.append(page);
  for (const [n, panel] of panels.entries()) {
    let drawn = false;
    add(panel.id, panel.title, "package " + panel.package, "panel-" + n, async (view) => {
      if (drawn) return;
      drawn = true;
      // the panel's own root: what it styles stays in it
      const inside = view.attachShadow({ mode: "open" });
      const mount = document.createElement("div");
      inside.append(mount);
      try {
        const module = await import(panel.src);
        await module.default(mount, { id: panel.id, title: panel.title });
      } catch (error) {
        mount.textContent = "the panel " + panel.id + " of package " + panel.package + " failed: " + (error && error.message ? error.message : error);
      }
    }).tab.dataset.package = panel.package;
  }
  show("");
  toggle.addEventListener("click", () => expand(toggle.getAttribute("aria-expanded") !== "true"));
  tabs.addEventListener("keydown", (event) => {
    const at = all.findIndex((one) => one.tab === root.activeElement);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (at < 0 || to === undefined) return;
    event.preventDefault();
    const next = all[(to + all.length) % all.length];
    show(next.id);
    next.tab.focus();
  });
  // Escape closes it, wherever the focus is in it, and is not the page's then
  wrap.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || opened.hidden) return;
    event.stopPropagation();
    expand(false);
    toggle.focus();
  });
  const hide = button("hide", "Hide");
  hide.title = "until this tab of the browser is closed";
  hide.addEventListener("click", () => {
    inspector.rest();
    try { sessionStorage.setItem(HIDDEN, "hidden"); } catch {}
    host.remove();
  });
  row.append(tabs, hide);
  // the button first for the keyboard and a reader, and last on the screen
  opened.append(row, views);
  wrap.append(toggle, opened);
  root.append(wrap);
  document.documentElement.append(host);
}
bar();
`;
