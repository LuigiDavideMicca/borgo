import type { Head, HeadContext, LoaderContext } from "borgo-framework";

// one shared copy per address: the language is in the address
export const revalidate = "manual";
// the browser is sent nav only: the one namespace this page reads there
export const messages = ["nav"];

export const head = (_: unknown, { t }: HeadContext): Head => ({ title: t("nav.guide") });

export async function loader({ params, lang, t }: LoaderContext<"/[lang]/guide/[...slug]">) {
  return { lang: lang ?? params.lang, path: params.slug, at: Date.now(), heading: t("nav.guide") };
}

export default function Guide({ path, at, heading }: { path: string[]; at: number; heading: string }) {
  return (
    <main>
      <h1>{heading}</h1>
      <p className="path">{path.join(" / ")}</p>
      <p className="segments">{path.length}</p>
      <p className="stamp">{at}</p>
    </main>
  );
}
