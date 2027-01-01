import { useEffect } from "react";

export const hydrate = false;

// a second page whose effect no browser is sent
export default function StillToo() {
  useEffect(() => {});
  return <p>still, too</p>;
}
