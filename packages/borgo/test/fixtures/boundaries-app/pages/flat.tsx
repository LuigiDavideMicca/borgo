// a server page whose one boundary holds no other: what a page that does not nest boundaries is sent
import { Counter } from "../components/Counter";
import { describe, team } from "../lib/team";

export const hydrate = false;

export default function Flat() {
  return (
    <main>
      <h1>team</h1>
      <p>{describe(team.length)}</p>
      <Counter start={team.length} label="members" />
    </main>
  );
}
