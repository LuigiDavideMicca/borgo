import { useId, useState } from "react";

export default function Tick({ start = 0 }: { start?: number }) {
  const [n, setN] = useState(start);
  return (
    <button type="button" id={useId()} data-testid="tick" onClick={() => setN(n + 1)}>
      tick {n}
    </button>
  );
}
