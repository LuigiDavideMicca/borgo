import { useT, type LoaderContext } from "borgo-framework";

export async function loader({ lang }: LoaderContext) {
  return { lang: lang ?? "" };
}

export default function AboutModal({ lang }: { lang: string }) {
  const t = useT("about");
  return (
    <div id="modal" role="dialog" data-lang={lang}>
      {t("short")}
    </div>
  );
}
