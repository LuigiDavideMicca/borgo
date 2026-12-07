import { useLanguage, useT } from "borgo-framework";

export default function LanguageBadge() {
  const { lang, alternates } = useLanguage();
  const t = useT("about");
  const steps = t.raw("steps") as string[];
  return (
    <span className="language-badge" data-alternates={Object.keys(alternates).length} data-steps={steps.join(",")}>
      {lang}
    </span>
  );
}
