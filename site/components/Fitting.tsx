"use client";

// not on the screen as the page opens: React waits until this is near
export const hydrate = "visible";

import { useState } from "react";
import { useMutation, useShown } from "borgo-framework/mutation";

const PIECES = ["wall", "roof", "door", "chimney"] as const;
type Piece = (typeof PIECES)[number];
type Line = { id: number; piece: Piece; answer?: { ok: boolean; ms: number; why?: string } };

// "The screen answers first": each piece is in its place at once, and Go
// (api/workshop.go) says yes or no most of a second later
export function Fitting() {
  const [fitted, setFitted] = useState<Piece[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const shown = useShown(fitted);
  const fit = useMutation("POST /api/fit", {
    on: shown,
    optimistic: (now: Piece[], { body }) => [...now, (body as { piece: Piece }).piece],
  });

  async function put(piece: Piece) {
    const started = performance.now();
    const id = started;
    setLines((all) => [{ id, piece }, ...all].slice(0, 4));
    const said = await fit.run({ body: { piece } });
    const ms = Math.round(performance.now() - started);
    if (said.ok) setFitted((now) => (now.includes(piece) ? now : [...now, piece]));
    const why = said.ok ? undefined : (said.error as { fields?: () => Record<string, string> }).fields?.().piece ?? "the server could not be reached";
    setLines((all) => all.map((line) => (line.id === id ? { ...line, answer: { ok: said.ok, ms, why } } : line)));
  }

  const has = (piece: Piece) => shown.value.includes(piece);
  const state = (piece: Piece) => (fitted.includes(piece) ? "in" : has(piece) ? "going" : "out");
  return (
    <div className="fit" data-live-piece="">
      <svg viewBox="0 0 320 270" role="img" aria-label={`A house, with these pieces in place: ${shown.value.join(", ") || "none"}`}>
        <g data-piece="wall" data-state={state("wall")}>
          <path className="f-w" d="M50 250V120h130v130z" />
          <path className="f-d" d="M180 250V120l62-18v130z" />
        </g>
        <g data-piece="roof" data-state={state("roof")}>
          <path className="f-w" d="M50 120l65-62 65 62z" />
          <path className="f-r" d="M113 56l70 67 64-18-70-67z" />
        </g>
        <g data-piece="door" data-state={state("door")}>
          <path className="f-i" d="M96 250v-62h38v62z" />
        </g>
        <g data-piece="chimney" data-state={state("chimney")}>
          <path className="f-q" d="M196 74V24h26v58z" />
        </g>
      </svg>
      <div className="fit-tray">
        {PIECES.map((piece) => (
          <button key={piece} type="button" className="btn" disabled={has(piece)} onClick={() => void put(piece)}>
            {piece[0]!.toUpperCase() + piece.slice(1)}
          </button>
        ))}
        <button type="button" className="btn ghost" disabled={fitted.length === 0 || shown.pending} onClick={() => (setFitted([]), setLines([]))}>
          Start again
        </button>
      </div>
      <ol className="fit-log" aria-live="polite">
        {lines.length === 0 && <li>Choose a piece. One of the four will be refused.</li>}
        {lines.map((line) => (
          <li key={line.id} data-ok={line.answer ? String(line.answer.ok) : undefined}>
            <b>{line.piece}</b> {!line.answer ? "is in its place. Go has not answered yet." : line.answer.ok ? `stays. Go said yes after ${line.answer.ms} ms.` : `was taken back after ${line.answer.ms} ms: ${line.answer.why}.`}
          </li>
        ))}
      </ol>
    </div>
  );
}
