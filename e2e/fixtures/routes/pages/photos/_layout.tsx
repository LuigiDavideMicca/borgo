import type { LayoutProps } from "borgo-framework";

// one slot, which shows nothing until a page is opened over this one
export default function Photos({ children, modal }: LayoutProps<() => {}, "modal">) {
  return (
    <div id="photos-frame">
      {children}
      <div id="modal-slot">{modal}</div>
    </div>
  );
}
