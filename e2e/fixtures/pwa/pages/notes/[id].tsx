import type { LoaderContext } from "borgo-framework";

export const loader = ({ params }: LoaderContext) => ({ id: params.id as string });

export default function Note({ id }: { id: string }) {
  return <h1>Note {id}</h1>;
}
