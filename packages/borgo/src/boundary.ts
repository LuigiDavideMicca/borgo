// What a "use client" boundary of a server page (BORGO_ENGINE=2) is wrapped in, in the browser, when one of the
// page's client modules imports borgo-framework: the three things borgo's own components read, as an island has
// them. Imported by the generated entry of such a page and by nothing else.
import type { ReactNode } from "react";
import type { I18nPayload } from "./i18n";
import { registerNavigator, withCsrf, withI18n, withSite, type ClientNavigator } from "./internal";
import { csrfToken, pageLanguage, pageSite, setPageLanguage } from "./page-state";

export const wrapBoundary = (element: ReactNode): ReactNode => withCsrf(withSite(withI18n(element, pageLanguage()), pageSite()), csrfToken());

// (BORGO_NAVIGATION) what the router of pages by data tells the page's own copy of borgo: the language of the page that is
// drawn next, its messages in it, and what navigate() and revalidate() do (navigation-router.ts)
export const tellPage = (language: I18nPayload | null, navigator: ClientNavigator | null): void => {
  if (language) setPageLanguage(language);
  registerNavigator(navigator);
};
