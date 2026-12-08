import type { ReactNode } from "react";
import { href } from "borgo-framework";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div>
      <nav>
        <a id="to-home" href={href("/")}>Home</a> <a id="to-post" href={href("/posts/[slug]", { slug: "hello" })}>Post</a>{" "}
        <a id="to-still" href={href("/still")}>Still</a> <a id="to-plain" href={href("/plain")}>Plain</a>
      </nav>
      {children}
    </div>
  );
}
