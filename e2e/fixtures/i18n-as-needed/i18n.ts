import { defineI18n } from "borgo-framework";

export const i18n = defineI18n({
  languages: ["en", "it"],
  defaultLanguage: "en",
  origin: "https://needed.test",
  localePrefix: "as-needed",
  pathnames: { "/about": { it: "/chi-siamo" } },
});
