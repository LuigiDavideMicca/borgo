import { useEffect, useState, useSyncExternalStore } from "react";
import { add, instance, read, subscribe } from "@/lib/store";

// the React side of the store: rendered on the server at 0, and the
// browser's module from the first effect on
export default function Counter() {
  const count = useSyncExternalStore(subscribe, read, () => 0);
  const [id, setId] = useState("");
  useEffect(() => setId(instance), []);
  return (
    <button type="button" id="island" data-instance={id} onClick={add}>
      island: <span id="island-count">{count}</span>
    </button>
  );
}
