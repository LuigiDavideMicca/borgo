---
title: A job that waits for another
---

```go
queue.EnqueueGraph(ctx, tx,
  []jobs.Step{
  {Name: "resize", Kind: "resize",
    Key: id},
  {Name: "publish", Kind: "publish",
    Key: id,
    After: []string{"resize"}},
})
```
