import type { LayoutProps } from "borgo-framework";

// a layout under a layout with slots, with a slot of its own
export default function Settings({ children, help }: LayoutProps<() => {}, "help">) {
  return (
    <div id="settings-frame">
      {children}
      <div id="help">{help}</div>
    </div>
  );
}
