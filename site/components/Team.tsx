import { Search } from "@/components/TeamSearch";
import { readTeam } from "@/lib/team";

// The example of the home page, running: a server component inside a client
// one. scripts/home.test.ts holds the code shown beside it to this file.

async function Members() {
  const team = await readTeam();
  return (
    <ul>
      {team.map((one) => (
        <li key={one.id}>
          <b>{one.name}</b> <span>{one.role}</span>
        </li>
      ))}
    </ul>
  );
}

export const Team = () => (
  <div className="app">
    <h3 data-piece="page">The team</h3>
    <Search label="Search by name or role">
      <Members />
    </Search>
  </div>
);
