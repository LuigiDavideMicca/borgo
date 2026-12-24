import { useT } from "borgo-framework";

// kept for everybody: one copy per address, so one per language
export const revalidate = 300;

export async function loader() {
  return { stamp: `${Date.now()}-${Math.random().toString(36).slice(2)}` };
}

export default function About({ stamp }: { stamp: string }) {
  const t = useT("about");
  return (
    <main>
      <h1>{t("title")}</h1>
      <p id="stamp">{stamp}</p>
    </main>
  );
}
