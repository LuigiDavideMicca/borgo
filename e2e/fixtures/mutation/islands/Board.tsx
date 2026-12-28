import { useMutation, useShown } from "borgo-framework/mutation";

export default function Board({ tasks }: { tasks: string[] }) {
  const list = useShown(tasks);
  const add = useMutation("POST /api/tasks", { on: list, optimistic: (now: string[], { body }) => [...now, (body as { title: string }).title] });
  return (
    <div>
      <p id="list">{list.value.join(",")}</p>
      {["a", "b"].map((title) => (
        <button key={title} id={`add-${title}`} onClick={() => void add.run({ body: { title } })}>add {title}</button>
      ))}
    </div>
  );
}
