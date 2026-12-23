// theme.ts at the app root: light, dark, or whatever the visitor's system
// says, chosen by the visitor and painted from the first byte. The choice is
// a cookie, borgo_theme, read on the server before anything is sent: the
// <html> of the document already says data-theme and color-scheme, so there
// is no script in the head and nothing to correct after the first paint.
// A cached page is kept in one copy per theme (isr.go), so a shared copy is
// painted in the theme of whoever it is served to.
//
// Browser-safe: pages and islands import useTheme and ThemeToggle through
// the root entry. Nothing here reads the disk or the environment.

import type { AppTheme } from "./index";

// light, dark, the visitor's system, and the themes theme.ts adds, which the
// build writes into .borgo/page-routes.d.ts (AppTheme)
export type Theme = "light" | "dark" | "system" | (AppTheme extends { themes: infer T extends string } ? T : never);

// theme.ts's axes, name -> the values one may have; none when it names none
export type ThemeAxes = AppTheme extends { axes: infer A extends Record<string, string> } ? A : Record<never, string>;

// What setTheme takes: a theme, null to go back to the default, or a value -
// or null - for some of the axes
export type ThemeChoice = Theme | null | { [A in keyof ThemeAxes]?: ThemeAxes[A] | null };

export const THEMES: readonly Theme[] = ["light", "dark", "system"];

export type ThemeConfig = {
  // what a visitor who never chose is painted in: "system" when absent,
  // which follows prefers-color-scheme
  default?: "light" | "dark" | "system" | (string & {});
  // themes of the app's own beside the three, by name: dark between two hours
  // of the visitor's clock and light the rest of the day, { dark: [20, 5] }.
  // Only the browser knows the hour, so a script in the head paints it
  themes?: Record<string, { dark: readonly [from: number, to: number] }>;
  // other choices painted on <html> beside the theme, name -> its values, the
  // default first: density: ["comfortable", "compact"] is data-density
  axes?: Record<string, readonly string[]>;
  // the localStorage key a site kept the choice in before it had theme.ts: a
  // visitor who chose then, and has no cookie yet, keeps the choice - carried
  // into the cookie once, by the first page that loads borgo's script, and
  // the entry removed. Absent, localStorage is never read
  migrateFrom?: string;
  // a choice made in one tab repaints the others at once, over a
  // BroadcastChannel of this origin. Absent or false, a tab changes when it
  // next loads a page
  sync?: boolean;
};

export type ThemeSettings = {
  default: Theme;
  themes?: Record<string, { dark: readonly [number, number] }>;
  axes?: Record<string, readonly string[]>;
  migrateFrom?: string;
  sync?: boolean;
};

// the two settings the browser acts on, as the generated entries hand them over
export type ThemeClientSettings = { migrateFrom?: string; sync?: boolean };

// The cookie the choice is kept in. A wire contract, like borgo_csrf and
// borgo_session: the go front reads it to pick the cached copy (isr.go)
export const THEME_COOKIE = "borgo_theme";

// Where a form without javascript posts the choice. Answered by the render
// service ahead of every page, in an app with theme.ts only; a page can
// have no file of this name, since a file of pages/ starting with _ is no page
export const THEME_PATH = "/_theme";

// a year: a choice of colours is not something to ask again every week
export const THEME_MAX_AGE = 31_536_000;

// the cookie an axis is kept in, for the go front as well: borgo_theme_density.
// Under the theme's own name, so no axis can be called over borgo_session
const axisCookie = (axis: string) => `${THEME_COOKIE}_${axis}`;

// theme.ts, for who has no request to read it from. On the server it is given
// at boot; in the browser the build writes it where the name stands, so that
// the pages' bundle and the entries of client/ hold the same
let given: ThemeSettings | null = null;
export const holdSettings = (settings: ThemeSettings | null): void => void (given = settings);
export const settingsOf = (): ThemeSettings => given ?? (globalThis as { __BORGO_THEME__?: ThemeSettings }).__BORGO_THEME__ ?? { default: "system" };

export const isTheme = (value: unknown): value is Theme =>
  value === "light" || value === "dark" || value === "system" || (typeof value === "string" && Object.hasOwn(settingsOf().themes ?? {}, value));

// Every copy of a cached page is one combination of theme and axes, and the
// cache holds 512 of all pages together: past this many of one page there is
// no cache left to speak of
export const MAX_LOOKS = 32;

// a name ends in an attribute, a cookie and a key of the cache
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

function checkThemes(themes: unknown): NonNullable<ThemeSettings["themes"]> {
  if (!themes || typeof themes !== "object" || Array.isArray(themes)) throw new Error("theme.ts: themes is an object, { hour: { dark: [20, 5] } }");
  const out: NonNullable<ThemeSettings["themes"]> = {};
  for (const [name, theme] of Object.entries(themes)) {
    if (!NAME.test(name)) throw new Error(`theme.ts: ${JSON.stringify(name)} is no name for a theme - lower case letters, digits and hyphens, a letter first, 32 at most`);
    if (THEMES.includes(name as Theme)) throw new Error(`theme.ts: ${name} is a theme already`);
    const hours = (theme as { dark?: unknown } | null)?.dark;
    const isHour = (h: unknown) => typeof h === "number" && h >= 0 && h < 24;
    if (!Array.isArray(hours) || hours.length !== 2 || !hours.every(isHour) || hours[0] === hours[1] || Object.keys(theme as object).length !== 1) {
      throw new Error(`theme.ts: ${name} says between which hours it is dark, { dark: [20, 5] }: two different hours, from 0 up to 24`);
    }
    out[name] = { dark: [hours[0], hours[1]] };
  }
  return out;
}

function checkAxes(axes: unknown): NonNullable<ThemeSettings["axes"]> {
  if (!axes || typeof axes !== "object" || Array.isArray(axes)) throw new Error('theme.ts: axes is an object, { density: ["comfortable", "compact"] }');
  const out: NonNullable<ThemeSettings["axes"]> = {};
  for (const [axis, values] of Object.entries(axes)) {
    // data-theme and data-resolved are the theme's, data-borgo-* borgo's
    if (!NAME.test(axis) || axis === "theme" || axis === "resolved" || axis.startsWith("borgo")) {
      throw new Error(`theme.ts: ${JSON.stringify(axis)} is no name for an axis - lower case letters, digits and hyphens, a letter first, 32 at most, and not theme, resolved or borgo...`);
    }
    if (!Array.isArray(values) || values.length < 2 || !values.every((v) => typeof v === "string" && NAME.test(v)) || new Set(values).size !== values.length) {
      throw new Error(`theme.ts: the axis ${axis} is a list of two values or more, each once, the default first: ["comfortable", "compact"] - lower case letters, digits and hyphens`);
    }
    out[axis] = [...values];
  }
  return out;
}

export function defineTheme(config: ThemeConfig = {}): ThemeSettings {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("theme.ts: defineTheme takes an object, { default?: \"light\" | \"dark\" | \"system\" }");
  }
  for (const key of Object.keys(config)) {
    if (!["default", "themes", "axes", "migrateFrom", "sync"].includes(key)) {
      throw new Error(`theme.ts: unknown option ${JSON.stringify(key)} - the options are default, themes, axes, migrateFrom and sync`);
    }
  }
  const themes = config.themes === undefined ? {} : checkThemes(config.themes);
  const axes = config.axes === undefined ? {} : checkAxes(config.axes);
  const own = Object.keys(themes);
  const looks = Object.values(axes).reduce((n, values) => n * values.length, THEMES.length + own.length);
  if (looks > MAX_LOOKS) {
    throw new Error(`theme.ts: ${THEMES.length + own.length} themes and these axes make ${looks} looks, and a cached page is kept in one copy of each - ${MAX_LOOKS} at most`);
  }
  const fallback = (config.default ?? "system") as Theme;
  if (!THEMES.includes(fallback) && !own.includes(fallback)) {
    throw new Error(`theme.ts: default must be "light", "dark" or "system"${own.map((name) => ` or "${name}"`).join("")}, got ${JSON.stringify(config.default)}`);
  }
  const { migrateFrom, sync } = config;
  if (migrateFrom !== undefined && (typeof migrateFrom !== "string" || migrateFrom === "" || migrateFrom.length > 200 || [...migrateFrom].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f))) {
    throw new Error(`theme.ts: migrateFrom is the localStorage key the theme was kept in, "site:theme", got ${JSON.stringify(migrateFrom)}`);
  }
  if (sync !== undefined && typeof sync !== "boolean") throw new Error(`theme.ts: sync is true or false, got ${JSON.stringify(sync)}`);
  return {
    default: fallback,
    ...(own.length ? { themes } : {}),
    ...(Object.keys(axes).length ? { axes } : {}),
    ...(migrateFrom !== undefined ? { migrateFrom } : {}),
    ...(sync ? { sync: true } : {}),
  };
}

// what of theme.ts the browser acts on, or null when it asks for nothing there
export function themeClientSettings(settings: ThemeSettings | null | undefined): ThemeClientSettings | null {
  if (!settings || (settings.migrateFrom === undefined && !settings.sync)) return null;
  return { ...(settings.migrateFrom !== undefined ? { migrateFrom: settings.migrateFrom } : {}), ...(settings.sync ? { sync: true } : {}) };
}

// whether a cookie header carries a borgo_theme at all, whatever it says
export function hasThemeCookie(header: string | null | undefined): boolean {
  return (header ?? "").split(";").some((part) => {
    const eq = part.indexOf("=");
    return eq !== -1 && part.slice(0, eq).trim() === THEME_COOKIE;
  });
}

// The theme an entry of localStorage holds, or null: the word itself, or the
// word as JSON wrote it - "dark" in its quotes - which is how a state library
// keeps a string. Anything else is not a choice of theme, and is left alone
export function storedTheme(raw: string | null | undefined): Theme | null {
  if (typeof raw !== "string" || raw.length > 34) return null; // a name of 32, and the quotes of JSON
  const word = raw.trim().replace(/^"(.*)"$/, "$1");
  return isTheme(word) ? word : null;
}

// the cookie as the page writes it, the one the server reads on the next
// request; null takes the choice back, and the cookie away
export const themeCookie = (value: string | null, secure: boolean, axis?: string): string =>
  `${axis === undefined ? THEME_COOKIE : axisCookie(axis)}=${value ?? ""}; Path=/; SameSite=Lax; Max-Age=${value === null ? 0 : THEME_MAX_AGE}${secure ? "; Secure" : ""}`;

// The channel the tabs of one origin tell each other a choice on, in an app
// whose theme.ts says sync. A wire name, like the cookie's
export const THEME_CHANNEL = "borgo_theme";

// every useTheme on the page, told when the document's theme changes
const themeListeners = new Set<() => void>();

// What <html> is painted in: the theme and the value of each axis
export type Look = { theme: Theme; axes: Record<string, string> };

// The look the document's markup was rendered in, kept when something first
// repaints it: what hydration must read, since the markup says it - an island
// or a page with hydrate = "visible" may hydrate long after a choice.
// undefined while nothing has, when <html> says the same. Kept with the
// <html> it was read from: it says nothing of another document
let rendered: { look: Look; root: Element } | undefined;
export const renderedLook = (): Look | undefined => (typeof document !== "undefined" && rendered?.root === document.documentElement ? rendered.look : undefined);
export const renderedThemeOf = (): Theme | undefined => renderedLook()?.theme;

// what <html> says; null on a page of an app without theme.ts
export function documentLook(): Look | null {
  if (typeof document === "undefined") return null;
  const root = document.documentElement;
  const theme = root.getAttribute("data-theme");
  if (!isTheme(theme)) return null;
  const axes = Object.entries(settingsOf().axes ?? {}).map(([axis, values]) => [axis, root.getAttribute(`data-${axis}`) ?? values[0]!]);
  return { theme, axes: Object.fromEntries(axes) };
}

// Writes a look on <html> and tells every useTheme; what the look does not
// name stays as it is. Browser-only
export function paintLook(look: Partial<Look>): void {
  const said = documentLook();
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (said && !renderedLook()) rendered = { look: said, root };
  for (const [axis, value] of Object.entries(look.axes ?? {})) root.setAttribute(`data-${axis}`, value);
  if (look.theme) {
    root.setAttribute("data-theme", look.theme);
    root.style.colorScheme = colorScheme(look.theme);
    // the head script's, where there is one: the hour's light or dark
    (window as { __BORGO_PAINT__?: () => void }).__BORGO_PAINT__?.();
  }
  for (const listener of themeListeners) listener();
}

// light or dark, for a theme that says so by itself. What the visitor's
// system or clock says is the browser's to know, once the page has hydrated
export const fixedScheme = (theme: Theme): "light" | "dark" | undefined => (theme === "light" || theme === "dark" ? theme : undefined);

const darkSystem = () => matchMedia("(prefers-color-scheme:dark)");

// what the page is drawn in now: the head script's word, else the theme's or the system's
export function resolvedScheme(): "light" | "dark" | undefined {
  const root = document.documentElement;
  const said = root.getAttribute("data-resolved") ?? root.getAttribute("data-theme");
  if (!said) return undefined;
  return fixedScheme(said as Theme) ?? (darkSystem().matches ? "dark" : "light");
}

// told when what <html> is drawn in may have changed: a choice, the head
// script at its hour, the visitor's system
export function subscribeToLook(listener: () => void): () => void {
  themeListeners.add(listener);
  const watch = new MutationObserver(listener);
  watch.observe(document.documentElement, { attributeFilter: ["data-resolved"] });
  const system = darkSystem();
  system.addEventListener("change", listener);
  return () => {
    themeListeners.delete(listener);
    watch.disconnect();
    system.removeEventListener("change", listener);
  };
}

// The look the page's cookies ask for, as the server reads them. What is no
// choice - nothing kept, a value theme.ts does not name - is the fallback's,
// theme.ts's defaults when absent
export function lookFromCookie(header: string | null | undefined, fallback?: Look): Look {
  const settings = settingsOf();
  const axes = Object.entries(settings.axes ?? {}).map(([axis, values]) => {
    const said = cookieValue(header, axisCookie(axis));
    return [axis, said !== null && values.includes(said) ? said : (fallback?.axes[axis] ?? values[0]!)];
  });
  return { theme: themeFromCookie(header, fallback?.theme ?? settings.default), axes: Object.fromEntries(axes) };
}

// A choice as setTheme takes it, checked: each part one of theme.ts's words,
// or null for its default. Null when any part is not, so nothing is half done
export function readChoice(choice: unknown): Array<{ axis?: string; value: string | null }> | null {
  if (choice === null || isTheme(choice)) return [{ value: choice }];
  if (typeof choice !== "object") return null;
  const axes = settingsOf().axes ?? {};
  const parts = Object.entries(choice as object).filter(([, value]) => value !== undefined);
  if (!parts.every(([axis, value]) => Object.hasOwn(axes, axis) && (value === null || axes[axis]!.includes(value)))) return null;
  return parts.map(([axis, value]) => ({ axis, value }));
}

// what a choice, or part of it, looks like: null is the default
export function lookOfChoice(parts: Array<{ axis?: string; value: string | null }>): Partial<Look> {
  const settings = settingsOf();
  const look: Partial<Look> = {};
  for (const { axis, value } of parts) {
    if (axis === undefined) look.theme = (value ?? settings.default) as Theme;
    else (look.axes ??= {})[axis] = value ?? settings.axes![axis]![0]!;
  }
  return look;
}

type ThemeChannel = { postMessage(message: unknown): void; onmessage: ((event: { data: unknown }) => void) | null };
let channel: ThemeChannel | null = null;

// Opens the channel, once: what another tab chose is painted here, and never
// said back. The message is a choice as setTheme takes it or it is nothing -
// the channel is this origin's alone, and its word is still checked
export function followOtherTabs(): void {
  if (channel || typeof document === "undefined" || typeof BroadcastChannel === "undefined") return;
  try {
    channel = new BroadcastChannel(THEME_CHANNEL) as unknown as ThemeChannel;
  } catch {
    return;
  }
  channel.onmessage = (event) => {
    const parts = readChoice(event.data);
    if (parts) paintLook(lookOfChoice(parts));
  };
}

// tells the other tabs a choice made in this one; nothing without sync
export function announceTheme(choice: ThemeChoice): void {
  try {
    channel?.postMessage(choice);
  } catch {}
}

// the first cookie of a name, as the go front reads it (net/http's
// Request.Cookie), its quotes dropped; null without one
function cookieValue(header: string | null | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return value.length > 1 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  }
  return null;
}

// The theme a cookie header asks for. Anything that is not one of the app's
// is the default: a value nobody wrote is no choice.
export function themeFromCookie(header: string | null | undefined, fallback: Theme): Theme {
  const value = cookieValue(header, THEME_COOKIE);
  return isTheme(value) ? value : fallback;
}

// what the browser is told to draw its own parts in - form controls,
// scrollbars, the canvas - and what CSS light-dark() picks from
// - both, for a theme only the browser can resolve: the system's word, until
// the head script says better, and for good without javascript
export const colorScheme = (theme: Theme): string => fixedScheme(theme) ?? "light dark";

// The script of an app whose theme.ts adds themes, in the head of every page
// under the nonce of its response: the hour is the visitor's, so only the
// browser can say it, and it is said before the first paint. It writes
// data-resolved, light or dark, for whichever theme <html> is in, and the
// color-scheme of the app's own; again every 30 seconds, when the tab is
// looked at, when the system changes, and when setTheme paints
// (__BORGO_PAINT__). Null for an app without themes of its own, whose pages
// need no script
export function themeScript(settings: ThemeSettings | null | undefined): string | null {
  if (!settings?.themes) return null;
  const hours = Object.fromEntries(Object.entries(settings.themes).map(([name, theme]) => [name, theme.dark]));
  return (
    `(function(n,r,q){function p(){var t=r.getAttribute("data-theme"),h=n[t],d=new Date,x=d.getHours()+d.getMinutes()/60,` +
    `v=(h?h[0]<h[1]?x>=h[0]&&x<h[1]:x>=h[0]||x<h[1]:t=="system"?q.matches:t=="dark")?"dark":"light";` +
    `if(h)r.style.colorScheme=v;if(r.getAttribute("data-resolved")!=v)r.setAttribute("data-resolved",v)}` +
    `p();window.__BORGO_PAINT__=p;setInterval(p,3e4);q.onchange=p;addEventListener("pageshow",p);document.addEventListener("visibilitychange",p)` +
    `})(${JSON.stringify(hours)},document.documentElement,matchMedia("(prefers-color-scheme:dark)"))`
  );
}

// The attributes <html> carries for a theme. Written by the render as a
// string, set by the browser as properties: the two must say the same
export const themeAttributes = (theme: Theme) => ({ "data-theme": theme, style: `color-scheme:${colorScheme(theme)}` });

// the attributes of <html> beside those two: each axis, and in an app with
// themes of its own the resolved word, where the server can know it
export function lookAttributes(look: Look): Record<string, string> {
  const scheme = settingsOf().themes ? fixedScheme(look.theme) : undefined;
  return {
    ...(scheme ? { "data-resolved": scheme } : {}),
    ...Object.fromEntries(Object.entries(look.axes).map(([axis, value]) => [`data-${axis}`, value])),
  };
}

// what the go front is told of theme.ts with the route table: the words a
// cookie or borgo.SetTheme may say. The axes as pairs, since go keeps no
// order of an object's keys
export const themeRules = (settings: ThemeSettings) => ({
  default: settings.default,
  themes: [...THEMES, ...Object.keys(settings.themes ?? {})],
  axes: Object.entries(settings.axes ?? {}).map(([name, values]) => ({ name, values })),
});

// What a form post to THEME_PATH may send a visitor back to: a path of this
// site, never another origin. "//evil.example" and "/\evil.example" are
// other origins to a browser, and a control character could split a header
export function safeBack(back: string | null | undefined): string | null {
  if (typeof back !== "string" || back.length === 0 || back.length > 2048) return null;
  if (!back.startsWith("/") || back.startsWith("//") || back.startsWith("/\\")) return null;
  if ([...back].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f || ch === "\\")) return null;
  let url: URL;
  try {
    url = new URL(back, "http://borgo.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "http://borgo.invalid") return null;
  // judged again once normalised: "/.//evil.example", "/a/..//evil.example"
  // and "/%2e%2e//evil.example" each come out as "//evil.example", which a
  // browser reads as another host
  const path = url.pathname;
  if (path.startsWith("//") || path.includes("\\") || path.toLowerCase().includes("%5c")) return null;
  return path + url.search;
}

// The build's refusal, in an app with theme.ts: an address that would answer
// at THEME_PATH before the form post could - a page at exactly that path
// (pages/_theme/index.tsx is one: only a file starting with _ is no page), a
// redirect from it, a file of public/. A [slug] page steps aside for it, as
// it does for a file
export function themePathConflict(
  pagePatterns: readonly string[],
  redirectsFrom: readonly string[],
  isPublicFile: (path: string) => boolean,
): string | null {
  if (pagePatterns.includes(THEME_PATH)) return `a page answers at ${THEME_PATH}, where theme.ts's form posts`;
  if (redirectsFrom.some((from) => from.replace(/\/+$/, "") === THEME_PATH)) return `redirects.ts redirects ${THEME_PATH}, where theme.ts's form posts`;
  if (isPublicFile(THEME_PATH)) return `public${THEME_PATH} is a file at the address theme.ts's form posts to`;
  return null;
}
