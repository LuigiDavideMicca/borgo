import { useEffect } from "react";
import { revalidate, subscribe } from "borgo-framework";
import type { LoaderContext } from "borgo-framework/router";
import { useMutation, useShown } from "borgo-framework/mutation";

export const tags = ["tasks"];

export async function loader({ api }: LoaderContext) {
  return { count: ((await api("GET /api/tasks")) as string[]).length };
}

// read again at each change, its own included: the event of a write comes before the write's answer
export default function Live({ count }: { count: number }) {
  const shown = useShown(count);
  const add = useMutation("POST /api/pushed", { on: shown, optimistic: (now: number) => now + 1 });
  useEffect(() => {
    const channel = subscribe("tasks", (event: string) => void (event === "changed" && revalidate()), { onOpen: () => void (document.body.dataset.live = "open") });
    return () => channel.close();
  }, []);
  return (
    <main>
      <h1>Live</h1>
      <p id="number">{shown.value}</p>
      <p id="state">{add.pending ? "saving" : "at rest"}</p>
      <button id="push" onClick={() => void add.run({ body: { title: "p" } })}>push</button>
    </main>
  );
}
