import { trees } from "../lib/trees";

export const hydrate = false;
// kept by the page cache: the second visitor is served the copy
export const revalidate = 60;

export default function Page() {
  return trees.cached();
}
