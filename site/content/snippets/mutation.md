---
title: A change shown at once
---

```tsx
const shown = useShown(fitted);
const fit = useMutation("POST /api/fit", {
  on: shown,
  optimistic: (now, { body }) => [...now, body.piece],
});
```
