// a server page with boundaries: an app's client component, a package's, and server children inside one
import { Disclosure } from "ui-kit";
import { Counter } from "../components/Counter";
import { describe, team } from "../lib/team";

export const hydrate = false;

export default function Home() {
  return (
    <main>
      <h1>team</h1>
      <p>{describe(team.length)}</p>
      <Counter start={team.length} label="members" />
      <Disclosure title="who">
        <ul>
          {team.map((person) => (
            <li key={person.id}>
              {person.name}, {person.role}
            </li>
          ))}
        </ul>
        <Counter label="inside" />
      </Disclosure>
    </main>
  );
}
