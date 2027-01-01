import { useEffect, useRef } from "react";
import type { LoaderContext } from "borgo-framework/router";
import { useMutation, useShown } from "borgo-framework/mutation";

export const tags = ["tasks"];

export async function loader({ api }: LoaderContext) {
  const tasks = (await api("GET /api/tasks")) as string[];
  return { tasks, count: tasks.length };
}

export default function List({ tasks, count }: { tasks: string[]; count: number }) {
  const shown = useShown(count);
  const like = useMutation("POST /api/quiet", { on: shown, optimistic: (now: number) => now + 1 });
  // every number the visitor was shown
  const number = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const seen = ((window as unknown as { __numbers: string[] }).__numbers = [number.current!.textContent!]);
    const watch = new MutationObserver(() => seen.push(number.current!.textContent!));
    watch.observe(number.current!, { characterData: true, childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return (
    <main>
      <h1>Pics</h1>
      <p id="pics">{tasks.join(",")}</p>
      <p id="number" ref={number}>{shown.value}</p>
      <button id="like" onClick={() => void like.run()}>like</button>
      <a id="open" href="/pics/1">open</a>
    </main>
  );
}
