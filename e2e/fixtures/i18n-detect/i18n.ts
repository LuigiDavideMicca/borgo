import { defineI18n } from "borgo-framework";

// the shape of luigimicca.com's next-intl routing: a prefix on every address,
// translated pathnames, and the language of a first visit chosen from the
// switcher's cookie, then the country, then the browser - what proxy.ts did
export const i18n = defineI18n({
  languages: ["en", "es", "it"],
  defaultLanguage: "en",
  origin: "https://luigimicca.test",
  cookie: "NEXT_LOCALE",
  detect: {
    order: ["cookie", "country", "accept-language"],
    countries: { ES: "es", MX: "es", AR: "es", IT: "it", SM: "it", VA: "it" },
  },
  pathnames: {
    "/about": { es: "/sobre-mi", it: "/chi-sono" },
    "/contact": { es: "/contacto", it: "/contatti" },
    "/work/[slug]": { es: "/proyectos/[slug]", it: "/progetti/[slug]" },
  },
});
