---
title: Sign-in and permissions
---

```go
//borgo:permit
func Permit(
	ctx context.Context,
	who borgo.Subject,
	do borgo.Action,
	what string) (bool, error)
```
