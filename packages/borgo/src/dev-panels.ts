// borgo dev's own bar, and in it the panels packages add (packages.ts,
// dev.panels): a small button in a corner of every page of the developer's,
// closed until it is pressed, with a tab for each panel.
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
import { DEV_PANEL_ID, DEV_PANELS_DIR, DEV_PANELS_INDEX, type DevPanel } from "./packages-panels";

export const DEV_PANELS_SCRIPT = "/__borgo/dev/panels.js";
export const DEV_PANELS_LIST = "/__borgo/dev/panels.json";
export const DEV_PANELS_PREFIX = "/__borgo/dev/panels/";
export const DEV_PANELS_VERSION = 1;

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

export type DevPanelsOptions = { root?: string; behindFront?: boolean; token?: string };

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
  if (path === DEV_PANELS_SCRIPT) return script(DEV_PANELS_CLIENT);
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

// The bar: borgo's own, the same for every app. It asks for the list with
// the token the page was given - a page that was given none is not the
// developer's, and shows nothing - and draws nothing when no package has a
// panel. Its styles are in its shadow root, by constructed sheets a policy
// of nonces has nothing to say about; each panel is drawn in a shadow root
// of its own, so a panel's styles, the bar's and the page's never meet. A
// panel's module is asked for when its tab is first opened
export const DEV_PANELS_CLIENT = `// borgo dev: the bar of the dev tools, and the panels of packages in it
const token = typeof window.__BORGO_DEV__ === "string" ? window.__BORGO_DEV__ : "";
const sheet = (css) => { const s = new CSSStyleSheet(); s.replaceSync(css); return s; };
async function bar() {
  if (!token || document.querySelector("borgo-dev-tools")) return;
  let data = null;
  try {
    const answer = await fetch(${JSON.stringify(DEV_PANELS_LIST)}, { headers: { "X-Borgo-Dev": token } });
    if (answer.ok) data = await answer.json();
  } catch {}
  const panels = data && Array.isArray(data.panels) ? data.panels : [];
  if (!panels.length || document.querySelector("borgo-dev-tools")) return;
  const host = document.createElement("borgo-dev-tools");
  host.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:2147483000";
  const root = host.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [sheet(
    ":host{font:13px/1.4 system-ui,sans-serif;color:#1b1b1f}" +
    ".bar{display:flex;flex-direction:column;align-items:flex-end;gap:6px}" +
    "button{font:inherit;color:inherit;padding:4px 10px;border:1px solid #8886;border-radius:6px;background:#fff;cursor:pointer}" +
    "button:focus-visible{outline:2px solid #3b6cf6;outline-offset:1px}" +
    ".toggle{font-weight:600}" +
    "[role=tablist]{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end}" +
    "[role=tab][aria-selected=true]{background:#1b1b1f;color:#fff;border-color:#1b1b1f}" +
    "[role=tabpanel]{min-width:280px;max-width:min(520px,90vw);max-height:60vh;overflow:auto;padding:10px 12px;border:1px solid #8886;border-radius:8px;background:#fff;box-shadow:0 6px 24px #0003}" +
    "[hidden]{display:none!important}" +
    "@media (prefers-color-scheme:dark){:host{color:#eee}button,[role=tabpanel]{background:#1b1b1f}[role=tab][aria-selected=true]{background:#eee;color:#1b1b1f;border-color:#eee}}"
  )];
  const wrap = document.createElement("div");
  wrap.className = "bar";
  const views = document.createElement("div");
  const tabs = document.createElement("div");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "dev panels");
  tabs.hidden = true;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "toggle";
  toggle.textContent = "borgo";
  toggle.title = "borgo dev: " + panels.length + (panels.length === 1 ? " panel" : " panels") + " of packages";
  toggle.setAttribute("aria-expanded", "false");
  let open = "";
  const drawn = new Map();
  const show = (id) => {
    open = id;
    for (const tab of tabs.children) tab.setAttribute("aria-selected", String(tab.dataset.panel === id));
    for (const view of views.children) view.hidden = view.dataset.panel !== id;
  };
  toggle.addEventListener("click", () => {
    const now = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(now));
    tabs.hidden = !now;
    if (!now) show("");
  });
  for (const panel of panels) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "false");
    tab.dataset.panel = panel.id;
    tab.dataset.package = panel.package;
    tab.textContent = panel.title;
    tab.title = "package " + panel.package;
    const view = document.createElement("div");
    view.setAttribute("role", "tabpanel");
    view.setAttribute("aria-label", panel.title);
    view.dataset.panel = panel.id;
    view.hidden = true;
    views.append(view);
    tab.addEventListener("click", async () => {
      if (open === panel.id) return show("");
      show(panel.id);
      if (drawn.has(panel.id)) return;
      drawn.set(panel.id, true);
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
    });
    tabs.append(tab);
  }
  wrap.append(views, tabs, toggle);
  root.append(wrap);
  document.documentElement.append(host);
}
bar();
`;
