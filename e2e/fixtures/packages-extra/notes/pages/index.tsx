import { useEffect, useState } from "react";
// what this is in the browser's bundle is the package's plugin's to say
import motto from "../lib/line.motto";

export const head = { title: "notes" };

export default function Notes() {
  const [line, setLine] = useState("");
  // after hydration: the server read the module as written, the browser got what the plugin compiled
  useEffect(() => setLine(motto), []);
  return (
    <main>
      <h1 id="notes">Notes</h1>
      <p id="motto">{line}</p>
    </main>
  );
}
