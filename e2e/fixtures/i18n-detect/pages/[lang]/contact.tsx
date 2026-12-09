import { defineCsp, useT } from "borgo-framework";
import { useEffect, useRef, useState } from "react";

// Cal.com's booking embed, as luigimicca.com loads it: a queue shim that
// writes the embed's <script> into the head, and the embed's iframe. The
// policy stays nonce-only: the embed's origin is allowed by name, and the
// frames it opens - cal.eu sends the booking frame on to app.eu.cal.com
export const csp = defineCsp({
  "script-src": ["https://app.cal.com"],
  "frame-src": ["https://cal.eu", "https://app.eu.cal.com"],
  "connect-src": ["https://app.cal.com", "https://cal.eu"],
  "font-src": ["https://cal.com"],
});

type CalFn = ((...args: unknown[]) => void) & { q?: unknown[]; loaded?: boolean };

function ensureCalShim() {
  const w = window as unknown as { Cal?: CalFn };
  if (w.Cal) return;
  const cal: CalFn = (...args: unknown[]) => {
    if (!cal.loaded) {
      const script = document.createElement("script");
      script.src = "https://app.cal.com/embed/embed.js";
      document.head.appendChild(script);
      cal.loaded = true;
    }
    cal.q!.push(args);
  };
  cal.q = [];
  w.Cal = cal;
}

export default function Contact() {
  const t = useT("nav");
  const ref = useRef<HTMLDivElement>(null);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    ensureCalShim();
    (window as unknown as { Cal: CalFn }).Cal("inline", { elementOrSelector: "#cal", calLink: "luigi/intro" });
    setStarted(true);
  }, []);
  return (
    <main>
      <h1 id="contact">{t("contact")}</h1>
      <p id="started">{started ? "started" : "waiting"}</p>
      <div id="cal" ref={ref} />
    </main>
  );
}
