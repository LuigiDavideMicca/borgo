---
title: A server page with a client component
---

```tsx
// pages/team.tsx
import { Search } from "@/components/search"; // begins with "use client"
import { readTeam } from "@/lib/team";

export const hydrate = false; // a server page

async function Members() {
  const team = await readTeam();
  return <ul>{team.map((one) => <li key={one.id}>{one.name}</li>)}</ul>;
}

export default () => (
  <main>
    <h1>The team</h1>
    <Search label="Search by name or role">
      <Members />
    </Search>
  </main>
);
```
