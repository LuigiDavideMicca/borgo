import { Uptime } from "@/components/Uptime";
import { pageHead } from "@/lib/head";

export const head = pageHead("Live · {{name}}", "/live");
export const hydrate = false;

export default function Live() {
  return (
    <main>
      <h1>Live</h1>
      <p>
        A goroutine in <code>api/events.go</code> publishes to an SSE hub every second;{" "}
        <code>components/Uptime.tsx</code> subscribes with a plain <code>EventSource</code>. No
        polling, no websocket setup.
      </p>
      <Uptime />
      <a href="/">← Back home</a>
    </main>
  );
}
