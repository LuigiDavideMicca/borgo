import { useState } from "react";
import { revalidate } from "borgo-framework";

// a custom element defined by an entry of client/, on a page react hydrates
export const scripts = ["elements"];
export const loader = () => ({ at: Date.now() });

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "x-counter": React.HTMLAttributes<HTMLElement> & { label?: string };
    }
  }
}

export default function Element({ at }: { at: number }) {
  const [count, setCount] = useState(0);
  return (
    <main>
      <h1>element</h1>
      <x-counter label="clicks" />
      <button data-testid="react-button" onClick={() => setCount(count + 1)}>
        react {count}
      </button>
      <button data-testid="again" onClick={() => void revalidate()}>
        again
      </button>
      <output data-testid="at">{at}</output>
      <a href="/plain">plain</a>
    </main>
  );
}
