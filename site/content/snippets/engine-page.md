---
title: A server page with a client component
---

```tsx
// pages/team.tsx
import { useApi } from "borgo-framework";
import { Search } from "@/components/search"; // begins with "use client"

export const hydrate = false; // a server page

async function Members() {
  const api = useApi();
  const { team } = await api("GET /api/team");
  return (
    <Search label="Search by name or role">
      <ul>{team?.map((one) => <li key={one.id}>{one.name}</li>)}</ul>
    </Search>
  );
}

export default () => (
  <main>
    <h1>The team</h1>
    <Members />
  </main>
);
```
