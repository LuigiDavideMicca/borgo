import { useT, type LoaderContext } from "borgo-framework";

// the language as the loader reads it, and as a Go handler the loader calls reads it
export async function loader({ api, lang }: LoaderContext) {
  const answer = await api("GET /api/lang");
  return { lang: lang ?? "", apiLang: answer.lang };
}

export default function Inbox({ lang, apiLang }: { lang: string; apiLang: string }) {
  const t = useT("inbox");
  return (
    <main>
      <h1>{t("title")}</h1>
      <p id="lang">{lang}</p>
      <p id="api">{apiLang}</p>
    </main>
  );
}
