import { notFound } from "borgo-framework";

// what no page answers, in the language of its address
export async function loader() {
  return notFound();
}

export default function Missing() {
  return <h1>not found</h1>;
}
