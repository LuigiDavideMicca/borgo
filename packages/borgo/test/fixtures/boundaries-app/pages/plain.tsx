// a server page with no boundary: no script at all, with the switch or without
import { describe, team } from "../lib/team";

export const hydrate = false;

export default function Plain() {
  return (
    <main>
      <h1>team</h1>
      <p>{describe(team.length)}</p>
    </main>
  );
}
