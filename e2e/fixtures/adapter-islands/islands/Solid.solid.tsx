/** @jsxImportSource solid-js */
import { createSignal, createUniqueId } from "solid-js";
import { shown, type Label } from "../lib/label";
import "./solid.css";

export default function Solid(props: { label: Label; start?: number }) {
  const [count, setCount] = createSignal(props.start ?? 0);
  const id = createUniqueId();
  return (
    <section class="solid" aria-labelledby={id}>
      <h2 id={id}>{shown(props.label)}</h2>
      <button onClick={() => setCount(count() + 1)}>solid {count()}</button>
    </section>
  );
}
