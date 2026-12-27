import type { LayoutProps } from "borgo-framework";

// two slots beside the page: pages/dashboard/(@activity) and (@team)
export default function Dashboard({ children, activity, team }: LayoutProps<() => {}, "activity" | "team">) {
  return (
    <div id="dashboard-frame">
      <input id="frame-note" />
      <main>{children}</main>
      <aside id="activity">{activity}</aside>
      <aside id="team">{team}</aside>
    </div>
  );
}
