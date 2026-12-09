import { Image } from "borgo-framework";
import mark from "@/images/mark.png";
import { pageHead } from "@/lib/head";

export const head = pageHead("About · borgo tasks", "/about");

// pure content: this page ships zero javascript
export const hydrate = false;

export default function About() {
  return (
    <main>
      <h1>About</h1>
      <Image src={mark} alt="borgo's mark" width={64} />
      <p>
        This app is built with borgo: file-based React pages with SSR, API
        routes written in Go, glued together by Bun. The whole framework is
        small enough to read in one sitting.
      </p>
      <a href="/">Back home</a>
    </main>
  );
}
