import { ApiError, defineCard, notFound, type Head, type LoaderContext } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";
import { sans } from "@/fonts";
import { CardFrame } from "@/lib/card";
import { pageHead } from "@/lib/head";

export const head = (props: { task: Task }): Head => pageHead(`${props.task.title} · borgo tasks`, `/tasks/${props.task.ID}`, { card: true });

export async function loader({ params, api }: LoaderContext) {
  try {
    const { task } = await api("GET /api/tasks/{id}", { params: { id: params.id } });
    return { task };
  } catch (error) {
    // the address has the shape of a task's and names none: the visitor gets
    // pages/_404.tsx and a 404, as for an address no route matches
    if (error instanceof ApiError && error.status === 404) return notFound();
    throw error;
  }
}

// the image a link to the task shows where it is shared, drawn from the
// loader's own props: /og/tasks/<id>.png, dropped when a task changes
export const card = defineCard<{ task: Task }>({
  render: ({ task }) => <CardFrame kicker="borgo tasks" title={task.title} />,
  alt: ({ task }) => `The task ${task.title}`,
  fonts: [sans],
  tags: ["news"],
});

export default function TaskDetail({ task }: { task: Task }) {
  return (
    <main>
      <h1>{task.title}</h1>
      <p>{task.body || "No details."}</p>
      <p>Created {task.CreatedAt.slice(0, 10)}</p>
      <a href="/">Back home</a>
    </main>
  );
}
