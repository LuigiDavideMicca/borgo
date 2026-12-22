import type { LoaderContext } from "borgo-framework";

export async function loader({ theme }: LoaderContext) {
  return { theme };
}

export default function Other({ theme }: { theme?: string }) {
  return (
    <main>
      <h1>Other</h1>
      <p id="loader">{theme}</p>
      <a href="/">Home</a>
    </main>
  );
}
