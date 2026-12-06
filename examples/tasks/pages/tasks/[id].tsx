import { ApiError, notFound, type Head, type LoaderContext } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";

export const head = (props: { task: Task }): Head => ({ title: `${props.task.title} · borgo tasks` });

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
