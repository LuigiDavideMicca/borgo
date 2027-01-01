import { useT, type LoaderContext } from "borgo-framework";

export async function loader({ lang, params }: LoaderContext) {
  return { lang: lang ?? "", param: String((params as { lang?: string }).lang ?? "") };
}

export default function Home({ lang, param }: { lang: string; param: string }) {
  const t = useT("home");
  return (
    <main>
      <h1>{t("title")}</h1>
      <p id="lang">{lang}</p>
      <p id="param">{param}</p>
    </main>
  );
}
