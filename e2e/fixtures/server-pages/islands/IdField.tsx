import { useId, useState } from "react";

// useId on both sides: the label points at the input only if the id the
// server wrote is the id the hook returns in the browser
export default function IdField({ label }: { label: string }) {
  const id = useId();
  const [text, setText] = useState("");
  return (
    <p>
      <label htmlFor={id}>{label}</label>
      <input id={id} value={text} onChange={(e) => setText(e.target.value)} />
      <output data-testid="echo">{text}</output>
    </p>
  );
}
