---
title: One permission function
---

```go
//borgo:permit
func Permit(ctx context.Context, who borgo.Subject,
	action borgo.Action, resource string) (bool, error) {
	me, signedIn := borgo.SubjectAs[Me](who)
	if !signedIn {
		return false, nil
	}
	owner, err := ownerOf(ctx, resource)
	return owner == me.UserID, err
}
```
