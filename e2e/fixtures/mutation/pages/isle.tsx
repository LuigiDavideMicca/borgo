import { Island } from "borgo-framework";
import type { LoaderContext } from "borgo-framework/router";

export const hydrate = false;
export const tags = ["tasks"];

export async function loader({ api }: LoaderContext) {
  return { tasks: (await api("GET /api/tasks")) as string[] };
}

export default function Isle({ tasks }: { tasks: string[] }) {
  return (
    <main>
      <h1>Isle</h1>
      <Island name="Board" props={{ tasks }} />
    </main>
  );
}
