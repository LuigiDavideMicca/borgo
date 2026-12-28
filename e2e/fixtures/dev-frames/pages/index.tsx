import { useEffect, useState } from "react";
import { Island } from "borgo-framework";
import Badge from "../components/Badge";

export default function Home() {
  const [ready, setReady] = useState(false);
  const [text, setText] = useState("");
  useEffect(() => setReady(true), []);
  return (
    <main data-ready={ready ? "yes" : "no"}>
      <h1>HOME-0</h1>
      <input value={text} onChange={(e) => setText(e.target.value)} />
      <Badge where="page" />
      <Island name="Tick" />
    </main>
  );
}
