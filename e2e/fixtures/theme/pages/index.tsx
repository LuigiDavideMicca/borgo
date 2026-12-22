import type { LoaderContext } from "borgo-framework";
import Toggle from "../islands/Toggle";

export async function loader({ theme }: LoaderContext) {
  return { theme };
}

export default function Home({ theme }: { theme?: string }) {
  return (
    <main>
      <h1>Home</h1>
      <p id="loader">{theme}</p>
      <Toggle />
      <a href="/other">Other</a>
      <a id="sign" href="/api/sign">
        Sign in
      </a>
    </main>
  );
}
