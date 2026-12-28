import type { LayoutProps } from "borgo-framework";

export default function Photos({ children, modal }: LayoutProps<() => {}, "modal">) {
  return (
    <div>
      {children}
      <div id="modal-slot">{modal}</div>
    </div>
  );
}
