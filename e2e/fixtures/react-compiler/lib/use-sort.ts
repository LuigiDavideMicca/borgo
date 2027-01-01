import { useState } from "react";

export type SortKey = "id" | "name";

export function useSort() {
  const [key, setKey] = useState<SortKey>("id");
  const [up, setUp] = useState(true);
  const toggle = (next: SortKey) => {
    if (next === key) setUp((was) => !was);
    else {
      setKey(next);
      setUp(true);
    }
  };
  return { key, up, toggle };
}
