import { defineI18n } from "borgo-framework";

// the pages under pages/[lang]/ answer once per language, at these addresses;
// e2e/i18n.e2e.ts holds what the front and the browser make of them
export const i18n = defineI18n({
  languages: ["en", "it"],
  defaultLanguage: "en",
  origin: "https://example.com",
  pathnames: {
    "/about": { it: "/chi-siamo" },
    "/guide/[...slug]": { it: "/guida/[...slug]" },
  },
});
