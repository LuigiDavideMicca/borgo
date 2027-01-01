import { useState } from "react";

export default function Word({ text }: { text: string }) {
  const [n, set] = useState(0);
  return <button className="word" onClick={() => set(n + 1)}>{`${text} ${n}`}</button>;
}
