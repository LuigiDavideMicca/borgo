import { useEffect, useState } from "react";

export default function Click() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <main>
      <h1>click</h1>
      <button
        data-testid="break"
        data-hydrated={hydrated ? "yes" : "no"}
        onClick={() => {
          throw new Error("the click broke");
        }}
      >
        break
      </button>
    </main>
  );
}
