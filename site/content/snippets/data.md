---
title: A change that shows at once
---

```tsx
useMutation("PUT /api/notes/{id}", {
  on: note, // shown before Go answers
  optimistic: (now, { body }) => ({
    title: body.title ?? now.title,
  }),
});
```
