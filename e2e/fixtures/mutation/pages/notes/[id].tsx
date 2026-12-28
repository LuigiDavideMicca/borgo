import type { LoaderContext } from "borgo-framework/router";
import { useMutation, useShown } from "borgo-framework/mutation";

// the second is no visitor's to read: it is in no file of the browser
export const tags = ["tasks", "customer:acme-secret"];

export async function loader({ params }: LoaderContext) {
  return { id: params.id, title: `title of ${params.id}` };
}

export default function Note({ id, title }: { id: string; title: string }) {
  const shown = useShown(title);
  const save = useMutation("POST /api/tasks", { on: shown, optimistic: (_, { body }) => (body as { title: string }).title });
  return (
    <main>
      <h1>Note {id}</h1>
      <p id="note-title">{shown.value}</p>
      <button id="save" onClick={() => void save.run({ body: { title: "edited" } })}>save</button>
      <a id="next" href="/notes/2">next</a>
    </main>
  );
}
