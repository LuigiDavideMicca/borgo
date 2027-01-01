import { Counter } from "@/components/Counter";
import { pageHead } from "@/lib/head";

export const head = pageHead("About · {{name}}", "/about");
export const hydrate = false;

export default function About() {
  return (
    <main>
      <h1>About</h1>
      <p>
        Pages live in <code>pages/</code> and map to routes by file name. API routes live in{" "}
        <code>api/</code>, as Go files that register themselves.
      </p>
      <p>
        Intarsio, borgo's engine, drew this page on the server. The browser is given the code of{" "}
        <code>components/Counter.tsx</code>, which begins with <code>"use client"</code>, and not
        the code of this text.
      </p>
      <Counter />
      <p>
        <a href="/">← Back home</a>
      </p>
    </main>
  );
}
