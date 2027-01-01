"use client";

// not on the screen as the page opens: React waits until this is near
export const hydrate = "visible";

import { useEffect, useRef, useState } from "react";
import { subscribe } from "borgo-framework";

type Piece = { n: number; wood: string; late: boolean };
type State = "opening" | "open" | "cut" | "back";
const KEPT = 16;
const HELD = 4500;

// The browser's own socket, with a switch: while it is off, a new one is not
// dialled but fails when the switch goes on again, as in a tunnel. borgo is
// told nothing: it finds the line dead, dials again, and asks for what it missed
function switchable() {
  const Real = window.WebSocket;
  const open = new Set<WebSocket>();
  let waiting: Array<() => void> | null = null;
  class Switched extends Real {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      open.add(this);
      this.addEventListener("close", () => open.delete(this));
    }
  }
  window.WebSocket = new Proxy(Switched, {
    construct(target, args) {
      if (!waiting) return Reflect.construct(target, args);
      const dead = { onclose: null as null | ((e: CloseEvent) => void), readyState: Real.CONNECTING, close() {}, send() {} };
      waiting.push(() => dead.onclose?.(new CloseEvent("close", { code: 1006 })));
      return dead;
    },
  });
  return {
    cut() {
      waiting = [];
      for (const socket of open) socket.close();
    },
    mend() {
      const failed = waiting ?? [];
      waiting = null;
      for (const fail of failed) fail();
    },
    remove() {
      window.WebSocket = Real;
    },
  };
}

// "Nothing missed": a numbered piece comes off the bench every 0.9 seconds
// (api/workshop.go), and the topic keeps the last minute of them
export function Bench() {
  const [pieces, setPieces] = useState<Piece[]>([]);
  const [state, setState] = useState<State>("opening");
  const [caught, setCaught] = useState(0);
  const line = useRef<ReturnType<typeof switchable> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    line.current = switchable();
    // what comes at once after the line is back was missed: it is told apart
    // by the clock here, since borgo hands it over as any other event
    let backAt = 0;
    const channel = subscribe(
      "bench",
      (event, cut) => {
        // the relay also says how many are listening, as "__count"
        if (event !== "cut") return;
        const late = performance.now() - backAt < 250;
        if (late) setCaught((n) => n + 1);
        setPieces((all) => [...all, { ...(cut as { n: number; wood: string }), late }].slice(-KEPT));
      },
      {
        resume: true,
        onOpen({ reconnected, recovered }) {
          setState(reconnected ? "back" : "open");
          if (recovered) backAt = performance.now();
          else setPieces([]);
        },
      },
    );
    return () => {
      clearTimeout(timer.current);
      channel.close();
      line.current?.remove();
    };
  }, []);

  function cut() {
    setState("cut");
    setCaught(0);
    line.current?.cut();
    timer.current = setTimeout(() => line.current?.mend(), HELD);
  }

  const last = pieces.at(-1)?.n;
  const words = {
    opening: "Opening the line.",
    open: "The line is open. A piece comes off the bench every 0.9 seconds.",
    cut: `The line is cut. The last piece you have is ${last ?? "none"}. The bench goes on without you.`,
    back: caught ? `Back. The ${caught} pieces you missed came first, in order.` : "Back.",
  }[state];
  return (
    <div className="line" data-live-piece="" data-state={state}>
      <ol className="strip" aria-label="The last pieces that reached this page">
        {pieces.map((piece) => (
          <li key={piece.n} data-wood={piece.wood} data-late={piece.late ? "" : undefined}>
            {piece.n}
            {piece.late && <span className="sr">, missed and sent again</span>}
          </li>
        ))}
        {state === "cut" && <li className="gap">cut</li>}
      </ol>
      <div className="line-foot">
        <button type="button" className="btn primary" disabled={state === "opening" || state === "cut" || pieces.length === 0} onClick={cut}>
          Cut my line
        </button>
        <p aria-live="polite">{words}</p>
      </div>
    </div>
  );
}
