// the same counter the way 1.7 has it on a page that is not hydrated: an island
import { Island } from "borgo-framework";
import { describe, team } from "../lib/team";

export const hydrate = false;

export default function WithIsland() {
  return (
    <main>
      <h1>team</h1>
      <p>{describe(team.length)}</p>
      <Island name="Counter" props={{ start: team.length, label: "members" }} />
    </main>
  );
}
