import { useState } from "react";
import { Island } from "borgo-framework";

export default function Hydrated() {
  const [n, set] = useState(0);
  const label = { text: `n${n}`, tags: ["<b>&\"'", "é"] };
  return (
    <main>
      <h1>hydrated</h1>
      <button id="more" onClick={() => set(n + 1)}>more</button>
      <Island name="Svelte" props={{ label, start: 1 }} />
      <Island name="Vue" props={{ label, start: 2 }} />
      <Island name="Solid" props={{ label, start: 3 }} />
      <Island name="Away" client="only" />
      <a href="/">home</a>
    </main>
  );
}
