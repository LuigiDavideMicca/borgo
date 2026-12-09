import type { Head, HeadContext } from "borgo-framework";
import { SITE } from "@/lib/content";
import { pageHead } from "@/lib/head";

export const head = (_props: unknown, context: HeadContext): Head =>
  pageHead(`About · ${SITE.name}`, `Who writes ${SITE.name}, and how it is made.`, context);

export const hydrate = false;
export const revalidate = 3600;

export default function About() {
  return (
    <main className="prose">
      <h1>About</h1>
      <p>
        {SITE.name} is written by {SITE.author}. Say who you are here, what the site is for, and how to reach you.
      </p>
      <h2>How it is made</h2>
      <p>
        Every page is rendered on the server and ships no javascript: the one island is the theme toggle in the header. The pages are cached
        by the server in front of them, the font and the images are served from the site itself, and nothing on it is loaded from anyone else.
      </p>
    </main>
  );
}
