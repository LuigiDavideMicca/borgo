import { createSignal } from "solid-js";

export function Counter() {
  const [count, setCount] = createSignal(0);
  return (
    <button data-testid="solid-button" onClick={() => setCount(count() + 1)}>
      solid {count()}
    </button>
  );
}
