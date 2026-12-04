import { navigate, revalidate, type LoaderContext } from "borgo-framework";
import { useState } from "react";

export const head = { title: "Steps · borgo" };

// navigation from code: what no link expresses. The loader counts its own
// runs, so the page can show that revalidate() ran it again and nothing else
let runs = 0;

export async function loader(_: LoaderContext) {
  return { runs: ++runs };
}

export default function Steps({ runs }: { runs: number }) {
  // state that a reload would lose and a revalidation must keep
  const [clicks, setClicks] = useState(0);
  return (
    <main>
      <h1>Steps</h1>
      <p>
        The loader has run <strong data-testid="runs">{runs}</strong> times; you clicked{" "}
        <strong data-testid="clicks">{clicks}</strong> times.
      </p>
      <p>
        <button
          data-testid="again"
          onClick={() => {
            setClicks((n) => n + 1);
            revalidate();
          }}
        >
          Run the loader again
        </button>{" "}
        <button data-testid="go" onClick={() => navigate("/slow")}>
          Go to Streaming
        </button>{" "}
        <button data-testid="swap" onClick={() => navigate("/about", { replace: true })}>
          Replace with About
        </button>
      </p>
    </main>
  );
}
