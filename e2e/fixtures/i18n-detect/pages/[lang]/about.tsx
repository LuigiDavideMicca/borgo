import { useT } from "borgo-framework";

export default function About() {
  const t = useT("nav");
  return <h1 id="about">{t("about")}</h1>;
}
