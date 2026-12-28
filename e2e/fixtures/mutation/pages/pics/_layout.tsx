import type { LayoutProps } from "borgo-framework";

// one slot, which shows nothing until a page is opened over this one
export default function Pics({ children, modal }: LayoutProps<() => {}, "modal">) {
  return (
    <div>
      {children}
      <div id="slot">{modal}</div>
    </div>
  );
}
