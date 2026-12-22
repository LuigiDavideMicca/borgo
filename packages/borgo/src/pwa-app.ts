// pwa.ts at the app root: the app installed, on a desk and on a phone. The
// build reads it (pwa-build.ts), checks every address and icon it names, and
// writes the manifest and the head's tags from it. Browser-safe: pages import
// openLink and the two hooks through the root entry, and nothing here reads
// the disk or the environment.
import type { PageRoute } from "./href";

export type PwaConfig = {
  // what the app is called where it is installed, and under its icon when
  // that is too long to show
  name: string;
  shortName?: string;
  description?: string;
  lang?: string;
  // the page the app opens at, "/" when absent
  start?: string;
  // what the browser tells this app from another by: start when absent.
  // Changed, an app already installed is another app
  id?: string;
  // files of public/, PNG or SVG: the sizes are read from them
  icons: readonly string[];
  // the one an Android phone cuts to its own shape: a picture that fills its square
  maskable?: string;
  // the colour around the page, #rrggbb: one, or one for each scheme
  themeColor: string | { light: string; dark: string };
  // the colour of the first screen, before the page is drawn
  background: string;
  categories?: readonly string[];
  // the menu of the icon: a right click on a desk, a long press on Android
  shortcuts?: readonly { name: string; url: string; shortName?: string; description?: string; icon?: string }[];
  // the page that takes what another app shares: ?title=&text=&url=
  share?: string;
  // what only a computer reads
  desk?: {
    // the page is drawn up to the top of the window, under the window's buttons
    titleBar?: boolean;
    // what a link or a shortcut does while a window is open: "focus-existing"
    // (the default) hands it to that window, without a reload where useLaunch is
    launch?: "focus-existing" | "navigate-existing" | "navigate-new";
    // links of the app's own, "web+notes": the page each opens, with the link in ?link=
    protocols?: Record<string, string>;
  };
  // what only a phone reads
  phone?: {
    orientation?: "any" | "natural" | "portrait" | "landscape";
    // 180 px and no transparent corner, for an iPhone's Home Screen: made from maskable when absent
    icon?: string;
    // the bar with the clock, on an iPhone: "black-translucent" draws the page under it
    statusBar?: "default" | "black" | "black-translucent";
    // the picture in the middle of an iPhone's first screen, on background
    splash?: string;
  };
  // members of the manifest borgo has no word for, written as they are
  manifest?: Record<string, unknown>;
};

const KEYS = ["name", "shortName", "description", "lang", "start", "id", "icons", "maskable", "themeColor", "background", "categories", "shortcuts", "share", "desk", "phone", "manifest"];
const SHORTCUT_KEYS = ["name", "url", "shortName", "description", "icon"];
const DESK_KEYS = ["titleBar", "launch", "protocols"];
const PHONE_KEYS = ["orientation", "icon", "statusBar", "splash"];
// what borgo writes itself, and the option that says it
const WRITTEN: Record<string, string> = {
  id: "id", name: "name", short_name: "shortName", description: "description", lang: "lang", start_url: "start", scope: "", display: "",
  display_override: "desk.titleBar", launch_handler: "desk.launch", protocol_handlers: "desk.protocols", orientation: "phone.orientation",
  theme_color: "themeColor", background_color: "background", categories: "categories", shortcuts: "shortcuts", share_target: "share", icons: "icons",
};

const COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const HIDDEN = /[\x00-\x1f\x7f]/;

const refuse = (what: string): never => {
  throw new Error(`pwa.ts: ${what}`);
};
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const known = (value: Record<string, unknown>, keys: readonly string[], at: string) => {
  for (const key of Object.keys(value)) if (!keys.includes(key)) refuse(`${at}unknown option ${JSON.stringify(key)} - the options are ${keys.join(", ")}`);
};
const text = (value: unknown, at: string, required = false) => {
  if (value === undefined && !required) return;
  if (typeof value !== "string" || value.trim() === "" || HIDDEN.test(value)) refuse(`${at} is ${required ? "required: " : ""}a line of text, got ${JSON.stringify(value)}`);
};
const color = (value: unknown, at: string) => {
  if (typeof value !== "string" || !COLOR.test(value)) refuse(`${at} is a colour as #rrggbb, got ${JSON.stringify(value)}`);
};
// an address of this site, as it is written: never another origin's
const address = (value: unknown, at: string) => {
  if (typeof value !== "string" || !/^\/(?![\/\\])[\x21-\x7e]*$/.test(value) || value.includes("\\") || new URL(value, "http://borgo.invalid").origin !== "http://borgo.invalid") {
    refuse(`${at} is an address of this site, such as "/open", got ${JSON.stringify(value)}`);
  }
};
const file = (value: unknown, at: string) => {
  if (typeof value !== "string" || !/^\/[^\\?#"<>\x00-\x1f]+\.(png|svg)$/i.test(value) || value.split("/").slice(1).some((s) => s === "" || s.startsWith("."))) {
    refuse(`${at} is a PNG or an SVG of public/, named by its address, such as "/icon-512.png", got ${JSON.stringify(value)}`);
  }
};
const oneOf = (value: unknown, words: readonly string[], at: string) => {
  if (value !== undefined && !words.includes(value as string)) refuse(`${at} is ${words.map((w) => JSON.stringify(w)).join(", ")}, got ${JSON.stringify(value)}`);
};

/**
 * What `pwa.ts` exports as `pwa`: the app as it is installed. What is in
 * neither `desk` nor `phone` is read on both.
 */
export function definePwa(config: PwaConfig): PwaConfig {
  if (!isObject(config)) refuse("definePwa takes an object, { name, icons, themeColor, background }");
  known(config, KEYS, "");
  text(config.name, "name", true);
  for (const key of ["shortName", "description", "lang", "id"] as const) text(config[key], key);
  if (config.start !== undefined) address(config.start, "start");
  if (!Array.isArray(config.icons) || config.icons.length === 0) refuse('icons is a list of files of public/, ["/icon-192.png", "/icon-512.png"]');
  config.icons.forEach((icon, i) => file(icon, `icons[${i}]`));
  if (config.maskable !== undefined) file(config.maskable, "maskable");
  if (isObject(config.themeColor)) {
    known(config.themeColor, ["light", "dark"], "themeColor: ");
    color(config.themeColor.light, "themeColor.light");
    color(config.themeColor.dark, "themeColor.dark");
  } else color(config.themeColor, "themeColor");
  color(config.background, "background");
  if (config.categories !== undefined) {
    if (!Array.isArray(config.categories)) refuse('categories is a list, ["productivity"]');
    config.categories.forEach((c, i) => text(c, `categories[${i}]`, true));
  }
  if (config.shortcuts !== undefined) {
    if (!Array.isArray(config.shortcuts)) refuse('shortcuts is a list, [{ name: "New note", url: "/notes/new" }]');
    config.shortcuts.forEach((s: unknown, i) => {
      const at = `shortcuts[${i}]`;
      if (!isObject(s)) return refuse(`${at} is { name, url }`);
      known(s, SHORTCUT_KEYS, `${at}: `);
      text(s.name, `${at}.name`, true);
      text(s.shortName, `${at}.shortName`);
      text(s.description, `${at}.description`);
      address(s.url, `${at}.url`);
      if (s.icon !== undefined) file(s.icon, `${at}.icon`);
    });
  }
  if (config.share !== undefined) address(config.share, "share");
  const { desk, phone, manifest } = config;
  if (desk !== undefined) {
    if (!isObject(desk)) refuse("desk is an object, { titleBar: true }");
    known(desk, DESK_KEYS, "desk: ");
    if (desk.titleBar !== undefined && typeof desk.titleBar !== "boolean") refuse(`desk.titleBar is true or false, got ${JSON.stringify(desk.titleBar)}`);
    oneOf(desk.launch, ["focus-existing", "navigate-existing", "navigate-new"], "desk.launch");
    if (desk.protocols !== undefined && !isObject(desk.protocols)) refuse('desk.protocols is an object, { "web+notes": "/open" }');
    for (const [protocol, url] of Object.entries(desk.protocols ?? {})) {
      // the standard's rule: a site takes no scheme of its own without the web+
      if (!/^web\+[a-z]+$/.test(protocol)) refuse(`desk.protocols: ${JSON.stringify(protocol)} is not a name a browser registers - "web+" and small letters, "web+notes"`);
      address(url, `desk.protocols[${JSON.stringify(protocol)}]`);
    }
  }
  if (phone !== undefined) {
    if (!isObject(phone)) refuse('phone is an object, { orientation: "portrait" }');
    known(phone, PHONE_KEYS, "phone: ");
    oneOf(phone.orientation, ["any", "natural", "portrait", "landscape"], "phone.orientation");
    oneOf(phone.statusBar, ["default", "black", "black-translucent"], "phone.statusBar");
    if (phone.icon !== undefined) file(phone.icon, "phone.icon");
    if (phone.icon !== undefined && !/\.png$/i.test(phone.icon)) refuse(`phone.icon is a PNG: an iPhone reads no SVG there, got ${JSON.stringify(phone.icon)}`);
    if (phone.splash !== undefined) file(phone.splash, "phone.splash");
  }
  if (manifest !== undefined) {
    if (!isObject(manifest)) refuse("manifest is an object of the manifest's own members, { screenshots: [...] }");
    for (const key of Object.keys(manifest)) {
      if (Object.hasOwn(WRITTEN, key)) refuse(`manifest: ${key} is written by borgo${WRITTEN[key] ? ` - say it with ${WRITTEN[key]}` : ""}`);
    }
  }
  return config;
}

const MAX_LINK = 2048;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/;
// a place in a page and nothing that could be read as an address: no colon, no slash
const FRAGMENT = /^#[A-Za-z0-9._~=&-]{1,256}$/;

/**
 * Where a link of the app's own - `web+notes:/notes/12`, as `desk.protocols`
 * hands it to a page in `?link=` - goes in this app: a path of one of the
 * routes in `allow`, or null. Whoever wrote the link is a stranger: another
 * host, a backslash, an encoded slash, a dot segment, a control character, a
 * user in the address, a fragment that reads as an address or a link past
 * 2048 characters is null, and so is a page `allow` does not name. The query
 * is dropped. A link that names a host, `web+notes://notes.example/notes/12`,
 * is null unless `hosts` has it.
 *
 *   return redirect(openLink(url.searchParams.get("link"), { allow: ["/notes/[id]"] }) ?? "/");
 */
export function openLink(link: string | null | undefined, { allow, hosts = [] }: { allow: readonly PageRoute[]; hosts?: readonly string[] }): string | null {
  // visible ascii: a browser hands the link percent-encoded, so anything else was put there by hand
  if (typeof link !== "string" || link.length > MAX_LINK || !/^[\x21-\x7e]+$/.test(link) || link.includes("\\")) return null;
  const scheme = /^web\+[a-z]+:/i.exec(link);
  if (!scheme && !link.startsWith("/")) return null;
  let rest = scheme ? link.slice(scheme[0].length) : link;
  const hashAt = rest.indexOf("#");
  const hash = hashAt < 0 || hashAt === rest.length - 1 ? "" : rest.slice(hashAt);
  if (hash && !FRAGMENT.test(hash)) return null;
  if (hashAt >= 0) rest = rest.slice(0, hashAt);
  rest = rest.split("?")[0]!;
  if (rest.startsWith("//")) {
    // a place on a named host: a path here only when the host is this app's.
    // Without the scheme it is no link of the app's, but another site's address
    if (!scheme) return null;
    const slash = rest.indexOf("/", 2);
    const host = (slash < 0 ? rest.slice(2) : rest.slice(2, slash)).toLowerCase();
    if (!HOST.test(host) || !hosts.some((h) => h.toLowerCase() === host)) return null;
    rest = slash < 0 ? "/" : rest.slice(slash);
  }
  if (!rest.startsWith("/")) rest = "/" + rest;
  const path = rest.length > 1 && rest.endsWith("/") ? rest.slice(0, -1) : rest;
  const segments: string[] = [];
  for (const raw of path === "/" ? [] : path.slice(1).split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    // judged as the page will read it; and encoded twice, for whatever decodes once more
    if (segment === "" || segment === "." || segment === ".." || /[\/\\\x00-\x1f\x7f]|%(2f|5c|2e|0|1)/i.test(segment)) return null;
    segments.push(segment);
  }
  if (!allow.some((route) => answers(route, segments))) return null;
  return "/" + segments.map(encodeURIComponent).join("/") + hash;
}

// whether a route, as its page file names it, is the one of these segments
function answers(route: string, segments: readonly string[]): boolean {
  const parts = route.split("/").filter(Boolean);
  for (const [i, part] of parts.entries()) {
    if (/^\[\[\.\.\.\w+\]\]$/.test(part)) return true;
    if (/^\[\.\.\.\w+\]$/.test(part)) return segments.length > i;
    if (i >= segments.length || (!/^\[\w+\]$/.test(part) && part !== segments[i])) return false;
  }
  return parts.length === segments.length;
}

// How this browser installs the app: "prompt" - it offered to, and install()
// asks; "ios" - the share sheet of an iPhone or an iPad, Add to Home Screen;
// "mac" - Safari on a Mac, File, Add to Dock; "installed" - this is the
// installed app; "none" - it does not, or has not offered yet
export type InstallWay = "prompt" | "ios" | "mac" | "installed" | "none";

type InstallOffer = Event & { prompt: () => Promise<unknown>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
// what the head script keeps on window (pwaScript below)
export type PwaState = { offer?: InstallOffer | null; done?: 1; go?: ((to: URL) => void) | null };
export const pwaState = (): PwaState | undefined => (typeof window === "undefined" ? undefined : (window as { __BORGO_PWA__?: PwaState }).__BORGO_PWA__);

export function installWayOf(browser: { userAgent: string; platform?: string; maxTouchPoints?: number }, offered: boolean, installed: boolean): InstallWay {
  if (installed) return "installed";
  if (offered) return "prompt";
  const ua = browser.userAgent;
  // an iPad calls itself a Mac: a Mac with a touch screen is one
  if (/iPhone|iPad|iPod/.test(ua) || (browser.platform === "MacIntel" && (browser.maxTouchPoints ?? 0) > 1)) {
    // a page inside another app has no share sheet that adds it anywhere
    return /Safari\//.test(ua) && !/GSA\/|FBAN|FBAV|Instagram|Line\//.test(ua) ? "ios" : "none";
  }
  // Add to Dock came with Safari 17; every other browser of a Mac adds its own name
  return /Macintosh/.test(ua) && /Version\/(1[7-9]|[2-9]\d)[.\d]* Safari\//.test(ua) && !/Chrom|CriOS|Edg|Firefox|OPR/.test(ua) ? "mac" : "none";
}

// a window of its own, whatever draws its title bar: the overlay is a mode
// too, and "standalone" does not match under it. Not "fullscreen", which a
// tab is as well under F11
const standalone = () =>
  (navigator as { standalone?: boolean }).standalone === true ||
  ["standalone", "window-controls-overlay", "minimal-ui"].some((mode) => matchMedia(`(display-mode: ${mode})`).matches);

export const installWay = (): InstallWay => installWayOf(navigator, !!pwaState()?.offer, !!pwaState()?.done || standalone());

export const INSTALL_EVENT = "borgo:install";

export async function installApp(): Promise<boolean> {
  const state = pwaState();
  const offer = state?.offer;
  if (!state || !offer) return false;
  // an offer is good once: the browser makes another if it still can
  state.offer = null;
  try {
    await offer.prompt();
    return (await offer.userChoice).outcome === "accepted";
  } finally {
    window.dispatchEvent(new Event(INSTALL_EVENT));
  }
}

// The head script of an app with pwa.ts, in every document, under its nonce.
// The browser's offer to install comes once, often before the page's own
// script: kept here. On a phone the browser's own bar is left to say it too.
//
// And what the window is opened with again (launch_handler): the window is
// focused and told, and nothing else happens - a page that listens to nothing
// loses the link. Here it is always followed: by useLaunch where the page has
// it, by a plain navigation where it does not. The first launch of a document
// is the one that opened it: already here, whether the server sent it on
// (redirectCount) or the page was reloaded, which chromium says again
export function pwaScript(theme: { light: string; dark: string } | null): string {
  const script =
    `(function(w,d){var s=w.__BORGO_PWA__={},f=1,q=w.launchQueue,t=function(){w.dispatchEvent(new Event("${INSTALL_EVENT}"))};` +
    `w.addEventListener("beforeinstallprompt",function(e){/Android|Mobile/.test(navigator.userAgent)||e.preventDefault();s.offer=e;t()});` +
    `w.addEventListener("appinstalled",function(){s.offer=null;s.done=1;t()});` +
    `q&&q.setConsumer(function(p){var u=p&&p.targetURL,n=f&&d.readyState!=="complete"&&performance.getEntriesByType("navigation")[0];f=0;` +
    `if(!u||u===location.href||n&&(n.type==="reload"||n.redirectCount))return;` +
    `u=new URL(u);if(u.origin===location.origin)s.go?s.go(u):location.assign(u)})})(window,document);`;
  if (!theme) return script;
  // theme.ts: a visitor who chose a theme has a bar of that theme's colour,
  // whatever the system says
  return (
    script +
    `(function(r,c,m){function f(){var t=r.getAttribute("data-theme");m.forEach(function(e,i){e.content=c[t]||(i?c.dark:c.light)})}f();` +
    `new MutationObserver(f).observe(r,{attributes:true,attributeFilter:["data-theme"]})})` +
    `(document.documentElement,${JSON.stringify(theme)},document.querySelectorAll('meta[name="theme-color"][media]'));`
  );
}
