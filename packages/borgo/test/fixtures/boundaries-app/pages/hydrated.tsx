// the same page as index.tsx, hydrated whole: what 1.7 ships for it when it has to answer a click
import { Disclosure } from "ui-kit";
import { Counter } from "../components/Counter";
import { describe, team } from "../lib/team";

export default function Hydrated() {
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
