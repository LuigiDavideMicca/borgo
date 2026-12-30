---
title: One permission, asked twice
---

```go
//borgo:route DELETE /api/notes/{id} permit=DeleteNote on=id
```

```tsx
const { can } = usePermissions();
const may = await can("notes.delete", id);
```
