import { defineCard, type Head, type HeadContext, type LoaderContext } from "borgo-framework";
import { sans } from "@/fonts";
import { CardFrame } from "@/lib/card";

// one shared copy per address: the language is in the address
export const revalidate = "manual";
// the browser is sent nav only: the one namespace this page reads there
export const messages = ["nav"];

export const head = (_: unknown, { t }: HeadContext): Head => ({ title: t("nav.guide") });

export async function loader({ params, lang, t }: LoaderContext<"/[lang]/guide/[...slug]">) {
  return { lang: lang ?? params.lang, path: params.slug, at: Date.now(), heading: t("nav.guide") };
}

// one card per language and per address, under the page's own policy
export const card = defineCard<{ path: string[]; heading: string }>({
  render: ({ path, heading }) => <CardFrame kicker={heading} title={path.join(" / ")} />,
  alt: ({ path, heading }, { lang }) => `${heading} (${lang}): ${path.join(" / ")}`,
  fonts: [sans],
});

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
