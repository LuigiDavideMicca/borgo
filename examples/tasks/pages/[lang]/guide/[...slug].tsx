import type { LoaderContext } from "borgo-framework";

// one shared copy per address: the language is in the address
export const revalidate = "manual";

export async function loader({ params, lang }: LoaderContext<"/[lang]/guide/[...slug]">) {
  return { lang: lang ?? params.lang, path: params.slug, at: Date.now() };
}

export default function Guide({ lang, path, at }: { lang: string; path: string[]; at: number }) {
  return (
    <main>
      <h1>{lang === "it" ? "Guida" : "Guide"}</h1>
      <p className="path">{path.join(" / ")}</p>
      <p className="segments">{path.length}</p>
      <p className="stamp">{at}</p>
    </main>
  );
}
