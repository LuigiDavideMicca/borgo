import type { ReactNode } from "react";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <>
      <nav>
        <a id="to-board" href="/">board</a> <a id="to-archive" href="/archive">archive</a> <a id="to-calm" href="/calm">calm</a>
      </nav>
      {/* what is typed here is gone only when the document is loaded again */}
      <input id="note" aria-label="note" />
      {children}
    </>
  );
}
