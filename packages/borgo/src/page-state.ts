// What a document says of the page to the browser, read by both entries: the
// one that hydrates a page and the one that hydrates islands alone. Apart from
// runtime.ts so that a page of islands does not ship the navigation.
import { csrfCookieValue } from "./index";
import type { I18nPayload } from "./i18n";
import type { Messages } from "./messages";
import type { Site } from "./sites";

// the double-submit cookie was set by the response that carried this page
// when the page had a use for it. A page that had none holds none, and a
// field rendered here later issues one for itself (CsrfField)
export const csrfToken = () => csrfCookieValue(document.cookie);

// The site of sites.ts the document was served for, read once from it: a
// tab stays on its host, so every page it navigates to is of the same site.
// Null in an app without sites.ts.
let site: Site | null | undefined;

export function pageSite(): Site | null {
  if (site === undefined) {
    const said = document.querySelector(globalThis.__BORGO_TENANTS__ === true ? "script#borgo-tenant" : "script#borgo-site")?.textContent;
    try {
      site = said ? (JSON.parse(said) as Site) : null;
    } catch {
      site = null;
    }
  }
  return site;
}

// What the server said of the page's language, read once from the document
// and replaced by each client navigation's props. Null in an app without
// i18n.ts, and on a page that ships nothing to the browser.
let language: I18nPayload | null | undefined;
// every version of the messages this tab has been sent: a navigation back to
// a language it held is answered without them
const heldMessages = new Map<string, Messages>();

export function pageLanguage(): I18nPayload | null {
  if (language === undefined) {
    const said = document.querySelector("script#borgo-i18n")?.textContent;
    try {
      language = said ? (JSON.parse(said) as I18nPayload) : null;
    } catch {
      language = null;
    }
    if (language?.version && language.messages) heldMessages.set(language.version, language.messages);
  }
  return language;
}

// the language a client navigation arrived in
export function setPageLanguage(said: I18nPayload): void {
  language = said;
}

// a props answer's language, its messages restored from what the tab holds;
// null when it names a version this tab was never sent, and the page has to load whole
export function adoptLanguage(said: I18nPayload): I18nPayload | null {
  if (said.messages) {
    if (said.version) heldMessages.set(said.version, said.messages);
    return said;
  }
  if (!said.version) return said;
  const held = heldMessages.get(said.version);
  return held ? { ...said, messages: held } : null;
}

// `borgo export` sets BORGO_STATIC and the bundler substitutes it, so a static
// build compiles the props path out: a static host answers ?__borgo=props
// with the page's own html and a 200, res.ok passes, res.json() throws.
// declared here because the name never survives to the browser and the dts
// project compiles with no ambient types at all - tsc 7 stopped leaking a
// global `process` into it, which is the stricter reading, not a regression
declare const process: { env: { BORGO_STATIC?: string } };
export const propsPathEnabled = (): boolean => process.env.BORGO_STATIC !== "1";
