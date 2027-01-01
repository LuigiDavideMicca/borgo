import { trees } from "../lib/trees";

// the tree of s-cached without `revalidate`: a page `borgo export` writes as a file (it leaves out a page that is
// written again on a clock)
export const hydrate = false;

export default function Page() {
  return trees.cached();
}
