import type { LayoutProps } from "borgo-framework";

export default function Root({ children }: LayoutProps) {
  return (
    <div id="root-frame">
      <nav>
        <a id="to-home" href="/">Home</a> <a id="to-cart" href="/cart">Cart</a> <a id="to-posts" href="/posts">Posts</a>{" "}
        <a id="to-dash" href="/dashboard">Dashboard</a> <a id="to-reports" href="/dashboard/reports">Reports</a>{" "}
        <a id="to-settings" href="/dashboard/settings">Settings</a> <a id="to-plain" href="/dashboard/plain">Plain</a>{" "}
        <a id="to-account" href="/account">Account</a> <a id="to-probe" href="/probe">Probe</a>{" "}
        <a id="to-photos" href="/photos">Photos</a>
      </nav>
      <input id="root-note" />
      {children}
    </div>
  );
}
