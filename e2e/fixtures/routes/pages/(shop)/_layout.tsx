import type { LayoutProps } from "borgo-framework";

export default function Shop({ children }: LayoutProps) {
  return <section data-frame="shop">{children}</section>;
}
