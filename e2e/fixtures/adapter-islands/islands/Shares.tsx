import { useSyncExternalStore } from "react";
import { add, listen, read } from "../lib/store";

export default function Shares() {
  return <button id="ours" onClick={add}>ours {useSyncExternalStore(listen, read, () => 0)}</button>;
}
