/** @jsxImportSource solid-js */
import { For, createSignal } from "solid-js";

export default function SaySolid(props: { text: string; rows?: string[] }) {
  const [n, set] = createSignal(0);
  return (
    <div class="say">
      <p title={props.text}>{props.text}</p>
      <For each={props.rows}>{(row) => <i>{row}</i>}</For>
      <button onClick={() => set(n() + 1)}>saysolid {n()}</button>
    </div>
  );
}
