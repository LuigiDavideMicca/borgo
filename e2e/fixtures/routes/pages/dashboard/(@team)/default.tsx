import type { LoaderContext } from "borgo-framework";

export async function loader({ request }: LoaderContext) {
  if (new URL(request.url).searchParams.has("teamdown")) throw new Error("the team service is down");
  return { online: 3 };
}

export function ErrorBoundary() {
  return <p id="team-text">team: resting</p>;
}

export default function Team({ online }: { online: number }) {
  return <p id="team-text">team: {online} online</p>;
}
