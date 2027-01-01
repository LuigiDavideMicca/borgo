import { defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({ routes: false, entries: ({ tenant }) => [{ path: "/" }, { path: `/photos/${tenant.id}` }] });
