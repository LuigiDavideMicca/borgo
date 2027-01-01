import { trees } from "../lib/trees";

export const hydrate = false;

export default function Page() {
  return trees.values();
}
