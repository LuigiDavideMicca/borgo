/** @jsxImportSource solid-js */
import { onCleanup } from "solid-js";

export default function Away() {
  const at = window.innerWidth;
  onCleanup(() => document.body.setAttribute("data-cleaned", "solid"));
  return <p class="away">wide {at}</p>;
}
