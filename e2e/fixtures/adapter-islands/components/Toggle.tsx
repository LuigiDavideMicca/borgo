"use client";
import { useState, type ReactNode } from "react";

export default function Toggle({ first, second }: { first: ReactNode; second: ReactNode }) {
  const [open, set] = useState(false);
  return (
    <div>
      <button id="toggle" onClick={() => set(!open)}>{open ? "close" : "open"}</button>
      {first}
      {open ? <div id="second">{second}</div> : null}
    </div>
  );
}
