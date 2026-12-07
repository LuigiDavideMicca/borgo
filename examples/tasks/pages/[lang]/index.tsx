import { useLanguage, type Head, type HeadContext } from "borgo-framework";
import { i18n } from "@/i18n";

export const head = (_: unknown, { lang }: HeadContext): Head => ({
  title: lang === "it" ? "Benvenuti · borgo tasks" : "Welcome · borgo tasks",
});

export default function Welcome() {
  const { lang, alternates } = useLanguage();
  const here = i18n.languages.find((l) => l === lang) ?? i18n.defaultLanguage;
  return (
    <main>
      <h1 data-lang={lang}>{lang === "it" ? "Benvenuti" : "Welcome"}</h1>
      <nav aria-label="language">
        {i18n.languages
          .filter((code) => code !== lang)
          .map((code) => (
            <a key={code} href={alternates[code]} hrefLang={code} className="switch">
              {code}
            </a>
          ))}
      </nav>
      <a href={i18n.href(here, "/about")} className="about">
        about
      </a>
      <a href={i18n.href(here, "/guide/[...slug]", { slug: ["install", "go"] })} className="guide">
        guide
      </a>
    </main>
  );
}
