import type { LayoutProps } from "borgo-framework";

export default function Root({ children }: LayoutProps) {
  return <div id="app-frame">{children}</div>;
}
