import type { LayoutProps } from "borgo-framework";

export default function Blog({ children }: LayoutProps) {
  return <section data-frame="blog">{children}</section>;
}
