---
title: Write a page
---

```tsx
// pages/hello.tsx
import { useApi } from "borgo-framework";

export const hydrate = false;

async function Greeting() {
  const api = useApi();
  const { message } =
    await api("GET /api/hello");
  return <h1>{message}</h1>;
}

export default () => <Greeting />;
```
