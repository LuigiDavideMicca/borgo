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

export type Theme = "light" | "dark" | "system";

export const THEMES: readonly Theme[] = ["light", "dark", "system"];

export type ThemeConfig = {
  // what a visitor who never chose is painted in: "system" when absent,
  // which follows prefers-color-scheme
  default?: Theme;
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

export type ThemeSettings = { default: Theme; migrateFrom?: string; sync?: boolean };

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

export const isTheme = (value: unknown): value is Theme => value === "light" || value === "dark" || value === "system";

export function defineTheme(config: ThemeConfig = {}): ThemeSettings {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("theme.ts: defineTheme takes an object, { default?: \"light\" | \"dark\" | \"system\" }");
  }
  for (const key of Object.keys(config)) {
    if (key !== "default" && key !== "migrateFrom" && key !== "sync") {
      throw new Error(`theme.ts: unknown option ${JSON.stringify(key)} - the options are default, migrateFrom and sync`);
    }
  }
  const fallback = config.default ?? "system";
  if (!isTheme(fallback)) {
    throw new Error(`theme.ts: default must be "light", "dark" or "system", got ${JSON.stringify(config.default)}`);
  }
  const { migrateFrom, sync } = config;
  if (migrateFrom !== undefined && (typeof migrateFrom !== "string" || migrateFrom === "" || migrateFrom.length > 200 || [...migrateFrom].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f))) {
    throw new Error(`theme.ts: migrateFrom is the localStorage key the theme was kept in, "site:theme", got ${JSON.stringify(migrateFrom)}`);
  }
  if (sync !== undefined && typeof sync !== "boolean") throw new Error(`theme.ts: sync is true or false, got ${JSON.stringify(sync)}`);
  return { default: fallback, ...(migrateFrom !== undefined ? { migrateFrom } : {}), ...(sync ? { sync: true } : {}) };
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
  if (typeof raw !== "string" || raw.length > 16) return null;
  const word = raw.trim().replace(/^"(.*)"$/, "$1");
  return isTheme(word) ? word : null;
}

// the cookie as the page writes it, the one the server reads on the next request
export const themeCookie = (theme: Theme, secure: boolean): string =>
  `${THEME_COOKIE}=${theme}; Path=/; SameSite=Lax; Max-Age=${THEME_MAX_AGE}${secure ? "; Secure" : ""}`;

// The channel the tabs of one origin tell each other a choice on, in an app
// whose theme.ts says sync. A wire name, like the cookie's
export const THEME_CHANNEL = "borgo_theme";

// every useTheme on the page, told when the document's theme changes
const themeListeners = new Set<() => void>();
export const subscribeToTheme = (listener: () => void) => {
  themeListeners.add(listener);
  return () => themeListeners.delete(listener);
};

// The theme the document's markup was rendered in, kept when something first
// repaints it: what hydration must read, since the markup says it - an island
// or a page with hydrate = "visible" may hydrate long after a choice.
// undefined while nothing has, when <html> says the same word
let rendered: Theme | undefined;
export const renderedThemeOf = (): Theme | undefined => rendered;
export function keepRendered(theme: Theme): void {
  rendered = theme;
}

// Writes a theme on <html> and tells every useTheme. Browser-only
export function paintTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const said = root.getAttribute("data-theme");
  if (rendered === undefined && isTheme(said)) rendered = said;
  root.setAttribute("data-theme", theme);
  root.style.colorScheme = colorScheme(theme);
  for (const listener of themeListeners) listener();
}

type ThemeChannel = { postMessage(message: unknown): void; onmessage: ((event: { data: unknown }) => void) | null };
let channel: ThemeChannel | null = null;

// Opens the channel, once: what another tab chose is painted here, and never
// said back. The message is one of the three words or it is nothing - the
// channel is this origin's alone, and its word is still checked
export function followOtherTabs(): void {
  if (channel || typeof document === "undefined" || typeof BroadcastChannel === "undefined") return;
  try {
    channel = new BroadcastChannel(THEME_CHANNEL) as unknown as ThemeChannel;
  } catch {
    return;
  }
  channel.onmessage = (event) => {
    if (isTheme(event.data) && document.documentElement.getAttribute("data-theme") !== event.data) paintTheme(event.data);
  };
}

// tells the other tabs a choice made in this one; nothing without sync
export function announceTheme(theme: Theme): void {
  try {
    channel?.postMessage(theme);
  } catch {}
}

// The theme a cookie header asks for: the first borgo_theme, as the go front
// reads it (net/http's Request.Cookie), its quotes dropped. Anything that is
// not one of the three is the app's default: a value nobody wrote is no choice.
export function themeFromCookie(header: string | null | undefined, fallback: Theme): Theme {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== THEME_COOKIE) continue;
    let value = part.slice(eq + 1).trim();
    if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    return isTheme(value) ? value : fallback;
  }
  return fallback;
}

// what the browser is told to draw its own parts in - form controls,
// scrollbars, the canvas - and what CSS light-dark() picks from
export const colorScheme = (theme: Theme): string => (theme === "system" ? "light dark" : theme);

// The attributes <html> carries for a theme. Written by the render as a
// string, set by the browser as properties: the two must say the same
export const themeAttributes = (theme: Theme) => ({ "data-theme": theme, style: `color-scheme:${colorScheme(theme)}` });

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
