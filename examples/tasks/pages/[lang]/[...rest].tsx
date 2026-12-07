import { notFound } from "borgo-framework";

// an address under a language that names nothing: the 404, in that language
export async function loader() {
  return notFound();
}

export default function Unknown() {
  return null;
}
