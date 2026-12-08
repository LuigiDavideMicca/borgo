import { notFound, type LoaderContext } from "borgo-framework";

// a page of the family's site alone: the framework sites answer 404 here
export async function loader({ site }: LoaderContext) {
  if (site!.id !== "family") return notFound();
  return {};
}

export default function ReactPage() {
  return <h1>React, on the family's site</h1>;
}
