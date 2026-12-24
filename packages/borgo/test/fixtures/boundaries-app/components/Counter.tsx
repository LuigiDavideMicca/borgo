"use client";
import { useId, useState } from "react";

export function Counter({ start = 0, label = "count" }: { start?: number; label?: string }) {
  const id = useId();
  const [n, setN] = useState(start);
  return (
    <p>
      <label htmlFor={id}>{label}</label>
      <output id={id}>{n}</output>
      <button onClick={() => setN(n + 1)}>+1</button>
    </p>
  );
}
