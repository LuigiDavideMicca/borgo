"use client";

// not on the screen as the page opens: React waits until this is near
export const hydrate = "visible";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "borgo-framework";

type Answer = { status: number; body: unknown };

// A form whose rules live in Go. The page knows nothing about them: it sends
// what was typed, and shows each field what the server said of it.
export function Gate() {
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  // this code may arrive after the visitor has begun to type: until it is here
  // the button waits, and what was typed is kept
  const [ready, setReady] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const typed = form.current!.querySelectorAll("input");
    setName(typed[0]!.value);
    setFrom(typed[1]!.value);
    setReady(true);
  }, []);

  async function knock(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const welcome = await api("POST /api/greet", { body: { name, from } });
      setFields({});
      setAnswer({ status: 200, body: welcome });
    } catch (err) {
      if (err instanceof ApiError) {
        const bad = err.fields();
        setFields(bad);
        let body: unknown = err.message;
        try {
          body = JSON.parse(err.body);
        } catch {
          // not json: shown as it came
        }
        setAnswer({ status: err.status, body });
      } else {
        setFields({});
        setAnswer({ status: 0, body: { error: "the server could not be reached" } });
      }
    } finally {
      setBusy(false);
    }
  }

  const ok = answer?.status === 200;
  return (
    <div className="gate" data-live-piece="">
      <form ref={form} onSubmit={knock} noValidate className="gate-form">
        <label>
          <span>Your name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} aria-invalid={fields.name ? true : undefined} aria-describedby={fields.name ? "gate-name" : undefined} autoComplete="off" placeholder="Olga" />
          {fields.name && (
            <small id="gate-name" role="alert">
              {fields.name}
            </small>
          )}
        </label>
        <label>
          <span>Where you come from</span>
          <input value={from} onChange={(e) => setFrom(e.target.value)} aria-invalid={fields.from ? true : undefined} aria-describedby={fields.from ? "gate-from" : undefined} autoComplete="off" placeholder="the next valley" />
          {fields.from && (
            <small id="gate-from" role="alert">
              {fields.from}
            </small>
          )}
        </label>
        <button type="submit" className="btn primary" disabled={busy || !ready} data-busy={busy ? "" : undefined}>
          {busy ? "Knocking…" : "Knock at the gate"}
        </button>
        <p className="gate-hint">Leave a field empty, or say you come from Vercel, and see what Go answers.</p>
      </form>
      <div className="gate-answer" data-state={answer ? (ok ? "ok" : "bad") : "idle"} aria-live="polite">
        <div className="gate-bar">
          <span>POST /api/greet</span>
          <span className="gate-status">{answer ? (answer.status || "—") : "waiting"}</span>
        </div>
        <pre>
          <code>{answer ? JSON.stringify(answer.body, null, 2) : "// what the Go handler answers\n// will appear here"}</code>
        </pre>
      </div>
    </div>
  );
}
