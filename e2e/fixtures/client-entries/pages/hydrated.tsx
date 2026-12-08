import { useState } from "react";

// a page react hydrates, with an entry beside it: the entry draws into an
// element whose inside react neither renders nor hydrates
export const scripts = ["vanilla"];

export default function Hydrated() {
  const [count, setCount] = useState(0);
  return (
    <main>
      <h1>hydrated</h1>
      <button data-testid="react-button" onClick={() => setCount(count + 1)}>
        react {count}
      </button>
      <div data-vanilla dangerouslySetInnerHTML={{ __html: "" }} />
      <a href="/plain">plain</a>
    </main>
  );
}
