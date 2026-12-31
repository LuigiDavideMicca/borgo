import { useApi } from "borgo-framework";
import { Search } from "@/components/TeamSearch";

// The example of the home page, running: a server component asks Go for the
// rows (api/team.go) and hands them to a client one. Search reads its rows, so
// they are written here: what a component that calls a hook has drawn reaches
// a client component as one piece it cannot look into.
// scripts/home.test.ts holds the code shown beside it to this file.

async function Members() {
  const api = useApi();
  const { team } = await api("GET /api/team");
  return (
    <Search label="Search by name or role">
      <ul>
        {team?.map((one) => (
          <li key={one.id}>
            <b>{one.name}</b> <span>{one.role}</span>
          </li>
        ))}
      </ul>
    </Search>
  );
}

export const Team = () => (
  <div className="app">
    <h3 data-piece="page">The team</h3>
    <Members />
  </div>
);
