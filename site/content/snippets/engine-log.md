---
title: A kept component that reads the session
---

```tsx
export const Greeting = keep(
  "greeting",
  // one copy for each visitor. Without "per" this does
  // not compile, and what it draws is never kept
  { revalidate: 60, per: ["visitor"] },
  (_: object, { session }) =>
    typeof session?.name === "string"
      ? <p>Hello, {session.name}</p>
      : <a href="/login">Sign in</a>,
);
```
