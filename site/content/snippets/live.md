---
title: A kept page with a live corner
---

```tsx
// pages/new-in-2.tsx
export const hydrate = false;
export const revalidate = 30;

// components/Kept.tsx
export const Corner = live(
  "corner",
  { fallback: <p>This part is on its way.</p> },
  ({ made }, { theme }) => { /* … */ },
);
```
