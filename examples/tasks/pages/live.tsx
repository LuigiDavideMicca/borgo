import { useEffect, useRef, useState } from "react";
import { subscribe, type Channel } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const head = pageHead("Live · borgo tasks", "/live");

export default function Live() {
  const [log, setLog] = useState<string[]>([]);
  const [present, setPresent] = useState(0);
  const [text, setText] = useState("");
  const channel = useRef<Channel<"live"> | null>(null);

  useEffect(() => {
    // the events are typed: "task-created" comes from borgo.Push in go via
    // borgogen, "message" from ws-events.d.ts - checking event narrows data
    const ch = subscribe("live", (event, data) => {
      if (event === "__count") setPresent(data);
      else if (event === "message") setLog((l) => [...l, `chat · ${data}`]);
      else if (event === "task-created") setLog((l) => [...l, `go · task "${data}" created`]);
    });
    channel.current = ch;
    return () => ch.close();
  }, []);

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    channel.current?.publish("message", text.trim());
    setText("");
  };

  return (
    <main>
      <h1>Live</h1>
      <p>
        A WebSocket topic on the Go front. Open this page in two tabs: messages relay between
        browsers, and creating a task on the home page arrives here from Go via{" "}
        <code>borgo.Push</code>.
      </p>
      <p data-testid="presence">
        {present} {present === 1 ? "tab" : "tabs"} connected
      </p>
      <form onSubmit={send}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Say something"
        />
        <button>Send</button>
      </form>
      <ul data-testid="log">
        {log.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </main>
  );
}
