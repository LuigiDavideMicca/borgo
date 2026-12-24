import { use } from "react";

// suspends once per process, as a slow part of a page does: the slot waits, nothing else
let slow: Promise<string> | null = null;
const tip = () => (slow ??= new Promise((resolve) => setTimeout(() => resolve("help: settings"), 400)));

export function Loading() {
  return <p id="help-loading">help: loading</p>;
}

export default function Help() {
  return <p id="help-text">{use(tip())}</p>;
}
