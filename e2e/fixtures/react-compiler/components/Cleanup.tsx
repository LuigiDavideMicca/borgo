"use client";
import { useState } from "react";

// the compiler does not take a try with a finally and no catch: it stays as it is written
export function Cleanup() {
  const [n, setN] = useState(0);
  const add = () => {
    try {
      setN(n + 1);
    } finally {
      document.body.dataset.added = "yes";
    }
  };
  return (
    <button className="cleanup" onClick={add}>
      added {n}
    </button>
  );
}
