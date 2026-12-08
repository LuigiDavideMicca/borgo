import { useLanguage } from "borgo-framework";

// the one place the language cookie is written: a visitor's own choice
export function LanguageSwitcher() {
  const { lang, alternates } = useLanguage();
  return (
    <nav id="switcher">
      {Object.entries(alternates)
        .filter(([code]) => code !== "x-default" && code !== lang)
        .map(([code, href]) => (
          <a
            key={code}
            id={`to-${code}`}
            href={href}
            hrefLang={code}
            onClick={() => {
              document.cookie = `NEXT_LOCALE=${code}; Path=/; Max-Age=31536000; SameSite=Lax`;
            }}
          >
            {code}
          </a>
        ))}
    </nav>
  );
}
