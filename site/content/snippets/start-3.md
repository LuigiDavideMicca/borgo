---
title: Write a page
---

```tsx
// pages/hello.tsx
export const hydrate = false;

async function Name() {
  const file = Bun.file("package.json");
  const { name } = await file.json();
  return <p>This is {name}.</p>;
}

export default () => (
  <main>
    <h1>Hello, village</h1>
    <Name />
  </main>
);
```
