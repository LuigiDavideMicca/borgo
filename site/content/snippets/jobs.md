---
title: Background jobs
---

```go
// every night at three
borgo.Cron("0 3 * * *",
  "report", send)
```
