import { useId } from "react";
import { Island } from "borgo-framework";

// a page that hydrates as a whole: its island is a part of the page's tree,
// with the page's ids, as in 1.x - the switch changes nothing here
export default function Hydrated() {
  const id = useId();
  return (
    <main>
      <h1 id={id}>Hydrated</h1>
      <Island name="IdField" props={{ label: "in the page" }} />
    </main>
  );
}
