import { useState } from "react";

export default function Tick() {
  const [n, setN] = useState(0);
  return (
    <button data-testid="tick" onClick={() => setN((m) => m + 1)}>
      TICK-0 {n}
    </button>
  );
}
