"use client";
import { useState, type ReactNode } from "react";

// draws its children only once opened: what it is given and does not draw is sent hidden all the same
export function Gate({ open = false, children }: { open?: boolean; children?: ReactNode }) {
  const [shown, setShown] = useState(open);
  return (
    <section>
      <button onClick={() => setShown(true)}>open</button>
      {shown ? children : null}
    </section>
  );
}
