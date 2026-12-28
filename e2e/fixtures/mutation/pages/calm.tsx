import type { LoaderContext } from "borgo-framework/router";

// one copy for everybody, until "weather" is invalidated
export const revalidate = "manual";
export const tags = ["weather"];

export async function loader({ api }: LoaderContext) {
  return { tasks: (await api("GET /api/tasks")) as string[], read: Date.now() };
}

export default function Calm({ tasks, read }: { tasks: string[]; read: number }) {
  return (
    <main>
      <h1>Calm</h1>
      <p id="kept">{tasks.join(",")}</p>
      <p id="read">{read}</p>
    </main>
  );
}
