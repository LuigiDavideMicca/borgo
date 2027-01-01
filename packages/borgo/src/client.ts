// "borgo-framework/client": what borgo does in the browser, for code that is
// not React - a custom element, a script of client/, a component of another
// framework. The calls behind the hooks, under the names the hooks' docs use;
// nothing here imports React, and client-entry.test.ts bundles it with React
// unresolvable to hold that.
//
// A page's own components keep the hooks: this entry reads the document, and
// a hook reads what React was rendered with, which on the server is the only
// one of the two there is. Every function here is browser-only.
import { browserCsrfToken } from "./client-api";
import { createTranslator, type Translate } from "./messages";
import { pageLanguage } from "./page-state";
import { documentLook, resolvedScheme, subscribeToLook, type Theme, type ThemeAxes } from "./theme";

export { apiFetch, navigate, resubscribe, setTheme, subscribe } from "./client-api";
export type { Channel, SubscribeOptions } from "./client-api";
export { href } from "./href";
export type { HrefArgs, HrefOptions, HrefParams, PageRoute } from "./href";
export type { Theme, ThemeAxes, ThemeChoice } from "./theme";
export type { Translate, TranslationValues } from "./messages";

/**
 * The CSRF token of this browser, for a request written by hand: the value of
 * the `X-CSRF-Token` header on a call to `/api`, of the `__borgo_csrf` field in
 * a form posted to a page. Issued here when no page has issued one yet.
 * `apiFetch` attaches it by itself.
 */
export function csrfToken(): string {
  if (typeof document === "undefined") throw new Error("csrfToken() runs in the browser: on the server the token is the request's, and <CsrfField /> writes it");
  return browserCsrfToken();
}

/** What the page is painted in, as `useTheme()` says it. Null in an app without theme.ts. */
export type ThemeLook = { theme: Theme; resolved: "light" | "dark" | undefined; axes: ThemeAxes };

export function getTheme(): ThemeLook | null {
  const look = documentLook();
  return look ? { theme: look.theme, resolved: resolvedScheme(), axes: look.axes as ThemeAxes } : null;
}

/**
 * Calls back when what the page is painted in changes: a `setTheme` from
 * anywhere on the page, the visitor's system turning dark under "system",
 * another tab under `sync`. Returns what stops it.
 */
export function onTheme(listener: (look: ThemeLook) => void): () => void {
  let last = JSON.stringify(getTheme());
  const told = () => {
    const look = getTheme();
    const now = JSON.stringify(look);
    if (!look || now === last) return;
    last = now;
    listener(look);
  };
  const stop = subscribeToLook(told);
  // the pages' bundle and client/'s each hold a copy of this module, with
  // listeners of its own: <html> is what both write, so it is watched too
  const watch = new MutationObserver(told);
  watch.observe(document.documentElement, { attributes: true });
  return () => {
    stop();
    watch.disconnect();
  };
}

/**
 * The language the page is in and its address in every language, as
 * `useLanguage()` says them. On a page that ships no messages - `hydrate =
 * false` - the language is the one `<html lang>` names, with no alternates.
 */
export function language(): { lang: string; alternates: Record<string, string> } {
  if (typeof document === "undefined") throw new Error("language() runs in the browser: on the server a component calls useLanguage()");
  const said = pageLanguage();
  return said ? { lang: said.lang, alternates: said.alternates ?? {} } : { lang: document.documentElement.lang, alternates: {} };
}

let translator: { of: unknown; t: Translate } | undefined;

/**
 * A message of the page's language, as `useT()` returns one: `t("tasks.count",
 * { count })`. It reads the messages the server sent with the page, so it is
 * for a page React hydrates; `t.rich` is React's and stays with `useT()`.
 */
export const t = ((key: string, values?: Record<string, unknown>) => {
  if (typeof document === "undefined") throw new Error("t() runs in the browser: on the server a component calls useT()");
  const said = pageLanguage();
  if (!said) throw new Error("t() found no messages in this page: it is for an app with i18n.ts, on a page that hydrates");
  if (translator?.of !== said) translator = { of: said, t: createTranslator(said.lang, said.messages ?? {}) };
  return (translator.t as (key: string, values?: Record<string, unknown>) => string)(key, values);
}) as (key: string, values?: import("./messages").TranslationValues) => string;
