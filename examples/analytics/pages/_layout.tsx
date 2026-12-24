import type { LayoutProps } from "borgo-framework";

// the package's own frame, around its own pages alone
export default function AnalyticsFrame({ children }: LayoutProps) {
  return <section id="analytics-frame">{children}</section>;
}
