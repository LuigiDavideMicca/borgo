import type { ReactNode } from "react";
import { Island } from "borgo-framework";

// the bar of pages/framed/: a component of a component of a layout, which is
// where a site's theme toggle usually lives. The island two levels down is
// found by what the render drew, not by reading the page's source:
// e2e/islands.e2e.ts asserts the page under it gets the islands entry
function FrameBar() {
  return (
    <div className="frame-bar">
      <Island name="Counter" props={{ label: "Island in the layout's component", start: 2 }} />
    </div>
  );
}

export function Frame({ children }: { children: ReactNode }) {
  return (
    <section>
      <FrameBar />
      {children}
    </section>
  );
}
