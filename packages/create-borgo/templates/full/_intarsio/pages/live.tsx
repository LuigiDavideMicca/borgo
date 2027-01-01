import { Chat } from "@/components/chat";
import { pageHead } from "@/lib/head";

export const head = pageHead("Live · {{name}}", "/live");
export const hydrate = false;

export default function Live() {
  return (
    <main>
      <h1>Live</h1>
      <p>
        A WebSocket channel on the front server. Open this page in two tabs: messages relay between
        browsers, and adding a note on the home page arrives here from Go via{" "}
        <code>borgo.Push</code>.
      </p>
      <Chat />
    </main>
  );
}
