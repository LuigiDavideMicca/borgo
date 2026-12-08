import { useT } from "borgo-framework";
import { i18n } from "../i18n";

// one shared copy per language, chosen by the front
export const revalidate = 60;
export const languages = i18n.languages;

export default function News() {
  const t = useT("news");
  return <h1>{t("title")}</h1>;
}
