import type { LoaderContext } from "borgo-framework/router";

export const tags = ["tasks"];

export async function loader({ params }: LoaderContext) {
  return { id: params.id };
}

export default function Pic({ id }: { id: string }) {
  return <h1>Pic {id}</h1>;
}
