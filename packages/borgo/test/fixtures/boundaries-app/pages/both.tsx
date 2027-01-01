// an island and a boundary on one page: the islands' entry and the page's boundary entry, side by side
import { Island } from "borgo-framework";
import { Counter } from "../components/Counter";
import { describe, team } from "../lib/team";

export const hydrate = false;

export default function Both() {
  return (
    <main>
      <h1>team</h1>
      <p>{describe(team.length)}</p>
      <Island name="Counter" props={{ start: team.length, label: "island" }} />
      <Counter start={team.length} label="boundary" />
    </main>
  );
}
