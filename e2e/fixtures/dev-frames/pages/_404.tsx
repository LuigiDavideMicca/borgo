import { useEffect, useState } from "react";

export default function NotFound() {
  const [ready, setReady] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => setReady(true), []);
  return (
    <main data-ready={ready ? "yes" : "no"}>
      <h1>GONE-0</h1>
      <button data-testid="miss" onClick={() => setN((m) => m + 1)}>
        missed {n}
      </button>
    </main>
  );
}
