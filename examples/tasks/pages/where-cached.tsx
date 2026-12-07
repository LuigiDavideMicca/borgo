import type { LoaderContext } from "borgo-framework";

// a cached copy is rendered for nobody: the country it reads is "" whoever
// asks, and the render service says so in its log, once
export const revalidate = 60;

export async function loader({ country }: LoaderContext) {
  return { country };
}

export default function WhereCached({ country }: { country: string }) {
  return (
    <main>
      <h1>Where, cached</h1>
      <p data-testid="cached-country">{country || "unknown"}</p>
    </main>
  );
}
