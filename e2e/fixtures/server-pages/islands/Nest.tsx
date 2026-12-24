import { useId } from "react";
import { Island } from "borgo-framework";

// an island that draws an island: the inner one is a part of this one's tree
// in the browser, so on the server it must be a part of it too - no id scope
// of its own, and useId after it counts on as React counts
export default function Nest() {
  const before = useId();
  const after = useId();
  return (
    <div data-testid="nest" data-before={before}>
      <Island name="IdField" props={{ label: "inner" }} />
      <i data-testid="after" id={after} />
    </div>
  );
}
