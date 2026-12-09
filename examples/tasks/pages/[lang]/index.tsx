import { useLanguage, useT, type Head, type HeadContext } from "borgo-framework";
import { i18n } from "@/i18n";
import { localizedHead } from "@/lib/head";

export const head = (_: unknown, context: HeadContext): Head => localizedHead(`${context.t("welcome.title")} · borgo tasks`, context);

export default function Welcome() {
  const { lang, alternates } = useLanguage();
  const t = useT("welcome");
  const nav = useT("nav");
  const here = i18n.languages.find((l) => l === lang) ?? i18n.defaultLanguage;
  return (
    <main>
      <h1 data-lang={lang}>{t("title")}</h1>
      <p className="hello">{t.rich("hello", { name: "Ada", em: (chunks) => <em>{chunks}</em> })}</p>
      <p className="count">{t("count", { count: 0 })}</p>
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
        {nav("about")}
      </a>
      <a href={i18n.href(here, "/guide/[...slug]", { slug: ["install", "go"] })} className="guide">
        {nav("guide")}
      </a>
    </main>
  );
}
