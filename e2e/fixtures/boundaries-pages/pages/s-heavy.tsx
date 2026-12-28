import { trees } from "../lib/trees";

export const hydrate = false;
// kept by the page cache, and written again after a second
export const revalidate = 1;

export default function Page() {
  return trees.heavy();
}
