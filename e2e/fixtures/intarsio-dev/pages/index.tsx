import { useEffect, useState } from "react";

export default function Home() {
  const [n, setN] = useState(0);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <main data-ready={ready ? "yes" : "no"}>
      <h1>hydrated</h1>
      <button type="button" data-testid="home" onClick={() => setN(n + 1)}>
        home {n}
      </button>
    </main>
  );
}
