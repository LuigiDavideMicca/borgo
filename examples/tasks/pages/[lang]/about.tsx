import { Island, type Head, type HeadContext } from "borgo-framework";
import { localizedHead } from "@/lib/head";

export const head = (_: unknown, context: HeadContext): Head => localizedHead("About · borgo tasks", context);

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
