import type { LayoutProps } from "borgo-framework";

export default function Kept({ children, side }: LayoutProps<() => {}, "side">) {
  return (
    <div>
      {children}
      <aside>{side}</aside>
    </div>
  );
}
