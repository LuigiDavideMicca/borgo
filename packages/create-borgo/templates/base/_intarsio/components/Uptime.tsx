"use client";

import { useEffect, useState } from "react";

// server-sent events, straight from the Go api through the front server
export function Uptime() {
  const [tick, setTick] = useState<string | null>(null);

  useEffect(() => {
    const source = new EventSource("/api/events");
    // what Go publishes arrives as JSON, a string too
    source.addEventListener("tick", (e) => setTick(JSON.parse((e as MessageEvent).data)));
    return () => source.close();
  }, []);

  return <p className="hint">{tick ? `Go api up for ${tick}` : "connecting…"}</p>;
}
