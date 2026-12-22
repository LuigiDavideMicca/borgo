import type { LoaderContext } from "borgo-framework";

export const loader = ({ request }: LoaderContext) => ({ text: new URL(request.url).searchParams.get("text") ?? "" });

export default function Share({ text }: { text: string }) {
  return <h1>Shared: {text}</h1>;
}
