---
title: A route in TypeScript
---

```ts
// api/photo-size.ts
import { refuse, route } from "borgo-framework/server";
import sharp from "sharp";
import { photoFile } from "@/lib/photos";

export const photoSize = route("GET /api/photos/{id}/size", {
  async handler({ params }) {
    const file = photoFile(params.id);
    if (!file) throw refuse(404, "no such photo");
    const { width, height } = await sharp(file).metadata();
    return { width, height };
  },
});
```
