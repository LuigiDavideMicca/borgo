import { useEffect, useRef, useState } from "react";
import type { LoaderContext } from "borgo-framework/router";
import { useMutation, useShown } from "borgo-framework/mutation";

// one visitor's page, never kept: `tags` is for the browser alone
export const tags = ["tasks"];

export async function loader({ api }: LoaderContext) {
  return { tasks: (await api("GET /api/tasks")) as string[], read: Date.now() };
}

export default function Board({ tasks, read }: { tasks: string[]; read: number }) {
  const list = useShown(tasks);
  const add = useMutation("POST /api/tasks", {
    on: list,
    optimistic: (now, { body }) => {
      const { title } = body as { title: string };
      return now.includes(title) ? now : [...now, title];
    },
  });
  const remove = useMutation("DELETE /api/tasks/{title}", { on: list, optimistic: (now, { params }) => now.filter((one) => one !== params!.title) });
  const [title, setTitle] = useState("");
  const text = list.value.join(",");

  // every list the visitor was shown, for the spec: read off the document
  const shown = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const seen = ((window as unknown as { __seen: string[] }).__seen = [shown.current!.textContent!]);
    const watch = new MutationObserver(() => seen.push(shown.current!.textContent!));
    watch.observe(shown.current!, { characterData: true, childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);

  return (
    <main>
      <h1>Board</h1>
      <p id="list" ref={shown}>{text}</p>
      <p id="state">{list.pending ? "saving" : "saved"}</p>
      <p id="read">{read}</p>
      <input id="title" aria-label="title" value={title} onChange={(event) => setTitle(event.target.value)} />
      <button id="add" onClick={() => void add.run({ body: { title } })}>add</button>
      <button id="stop" onClick={add.abort}>stop</button>
      {tasks.map((one) => (
        <button key={one} data-remove={one} onClick={() => void remove.run({ params: { title: one } })}>remove {one}</button>
      ))}
      {add.fields.title && <p id="field">{add.fields.title}</p>}
      {(add.error ?? remove.error) && <p id="error">{String(add.error ?? remove.error)}</p>}
    </main>
  );
}
