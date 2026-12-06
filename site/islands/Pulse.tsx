import { useEffect, useState } from "react";

type Beat = { here: number; up: number };

const span = (seconds: number) => {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${seconds % 60}s`;
  return `${seconds}s`;
};

// The strip under the village. What the server rendered is already true; once
// this hydrates it holds one event stream from the Go process and keeps it so.
export default function Pulse({ borgo, go, here, up }: { borgo: string; go: string; here: number; up: number }) {
  const [beat, setBeat] = useState<Beat>({ here, up });
  const [live, setLive] = useState(false);

  useEffect(() => {
    const source = new EventSource("/api/pulse");
    source.addEventListener("open", () => setLive(true));
    source.addEventListener("error", () => setLive(false));
    source.addEventListener("beat", (e) => {
      try {
        setBeat(JSON.parse((e as MessageEvent).data) as Beat);
        setLive(true);
      } catch {
        // a frame that is not a beat is not this strip's to show
      }
    });
    const tick = setInterval(() => setBeat((b) => ({ ...b, up: b.up + 1 })), 1000);
    return () => {
      source.close();
      clearInterval(tick);
    };
  }, []);

  // the stream this tab holds is one of the readers; before it opens, the
  // server's count did not include it
  const readers = Math.max(1, beat.here);
  return (
    <div className="pulse" data-live={live ? "" : undefined}>
      <span className="pulse-dot" aria-hidden="true" />
      <span className="pulse-item">
        <b>{live ? "Live" : "Rendered"}</b> from this server
      </span>
      <span className="pulse-item">
        borgo <b>{borgo}</b> on <b>{go.replace(/^go/, "Go ")}</b>
      </span>
      <span className="pulse-item">
        up <b>{span(beat.up)}</b>
      </span>
      <span className="pulse-item" aria-live="polite">
        <b>{readers}</b> {readers === 1 ? "reader" : "readers"} here now
      </span>
    </div>
  );
}
