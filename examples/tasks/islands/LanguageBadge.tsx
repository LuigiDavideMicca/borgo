import { useLanguage } from "borgo-framework";

export default function LanguageBadge() {
  const { lang, alternates } = useLanguage();
  return (
    <span className="language-badge" data-alternates={Object.keys(alternates).length}>
      {lang}
    </span>
  );
}
