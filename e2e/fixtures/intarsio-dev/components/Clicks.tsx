"use client";
import { useId, useState } from "react";

export function Clicks({ label, children }: { label: string; children?: React.ReactNode }) {
  const [n, setN] = useState(0);
  const id = useId();
  return (
    <section>
      <button type="button" id={id} data-testid="clicks" onClick={() => setN(n + 1)}>
        {label} {n}
      </button>
      {children}
    </section>
  );
}
