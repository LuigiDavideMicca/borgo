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
};

export type ThemeSettings = { default: Theme };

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
    if (key !== "default") throw new Error(`theme.ts: unknown option ${JSON.stringify(key)} - the one option is default`);
  }
  const fallback = config.default ?? "system";
  if (!isTheme(fallback)) {
    throw new Error(`theme.ts: default must be "light", "dark" or "system", got ${JSON.stringify(config.default)}`);
  }
  return { default: fallback };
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
