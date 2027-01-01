import type { LoaderContext } from "borgo-framework/router";

// one copy for everybody, until "tasks" is invalidated
export const revalidate = "manual";
export const tags = ["tasks"];

export async function loader({ api }: LoaderContext) {
  return { tasks: (await api("GET /api/tasks")) as string[], read: Date.now() };
}

export default function Archive({ tasks, read }: { tasks: string[]; read: number }) {
  return (
    <main>
      <h1>Archive</h1>
      <p id="kept">{tasks.join(",")}</p>
      <p id="read">{read}</p>
    </main>
  );
}
