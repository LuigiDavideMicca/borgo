"use client";
import { useId, useState } from "react";

export function Vote({ of, from = 0 }: { of: string; from?: number }) {
  const id = useId();
  const [n, set] = useState(from);
  return (
    <span data-testid={`vote-${of}`}>
      <label htmlFor={id}>{of}</label>
      <button id={id} type="button" onClick={() => set(n + 1)}>{n}</button>
    </span>
  );
}
