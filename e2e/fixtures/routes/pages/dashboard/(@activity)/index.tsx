import type { LoaderContext } from "borgo-framework";

// only the server reads this line: the browser's bundle must not hold it
const SOURCE = "ACTIVITY_LOADER_ONLY_e2e";

export async function loader(_: LoaderContext) {
  return { items: ["deploy", "signup"], from: SOURCE.length };
}

export default function Activity({ items }: { items: string[] }) {
  return <p id="activity-text">activity: {items.join(", ")}</p>;
}
