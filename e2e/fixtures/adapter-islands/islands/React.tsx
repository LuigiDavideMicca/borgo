import { useState } from "react";
import { Island } from "borgo-framework";

export default function React({ label }: { label: string }) {
  const [n, set] = useState(0);
  return (
    <div className="react">
      <button onClick={() => set(n + 1)}>react {n}</button>
      <Island name="Vue" props={{ label: { text: `${label} ${n}` } }} />
    </div>
  );
}
