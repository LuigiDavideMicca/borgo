---
title: Pictures in a server component
---

```tsx
async function Harbours() {
  const all = await readHarbours();
  return all.map((h) => <Image
    key={h.id} src={h.photo}
    alt={h.name} />);
}
```
