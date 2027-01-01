import { useTenant } from "borgo-framework";
import { useState } from "react";

export default function Badge() {
  const { id, data } = useTenant();
  const [n, setN] = useState(0);
  return (
    <button id="badge" onClick={() => setN(n + 1)}>
      {id} {data.plan} {n}
    </button>
  );
}
