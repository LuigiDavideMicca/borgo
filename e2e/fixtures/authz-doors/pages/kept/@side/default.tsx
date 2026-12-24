import { existsSync } from "node:fs";

// down while the spec says so: the file beside the log
export async function loader() {
  if (existsSync(`${process.env.DOORS_LOG}.down`)) throw new Error("the side service is down");
  return { online: 3 };
}

export function ErrorBoundary() {
  return <p id="side">side: resting</p>;
}

export default function Side({ online }: { online: number }) {
  return <p id="side">side: {online} online</p>;
}
