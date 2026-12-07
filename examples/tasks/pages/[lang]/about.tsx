import { Island } from "borgo-framework";

// zero javascript but its island, which is told the language too
export const hydrate = false;

export default function About() {
  return (
    <main>
      <h1>About</h1>
      <Island name="LanguageBadge" />
    </main>
  );
}
