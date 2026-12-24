// What a "use client" boundary of a server page (BORGO_ENGINE=2) is wrapped in, in the browser, when one of the
// page's client modules imports borgo-framework: the three things borgo's own components read, as an island has
// them. Imported by the generated entry of such a page and by nothing else.
import type { ReactNode } from "react";
import { withCsrf, withI18n, withSite } from "./internal";
import { csrfToken, pageLanguage, pageSite } from "./page-state";

export const wrapBoundary = (element: ReactNode): ReactNode => withCsrf(withSite(withI18n(element, pageLanguage()), pageSite()), csrfToken());
