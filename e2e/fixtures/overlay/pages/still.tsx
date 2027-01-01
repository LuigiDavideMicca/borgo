import { useState } from "react";

export const hydrate = false;

export default function Still() {
  const [n, setN] = useState(0);
  return (
    <main>
      <h1>still</h1>
      <button onClick={() => setN(n + 1)}>clicks {n}</button>
    </main>
  );
}
