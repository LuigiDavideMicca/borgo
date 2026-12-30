---
title: A route in Go
---

```go
// api/photos.go
type Photo struct {
	Title string `json:"title"`
}

//borgo:route GET /api/photos/{id}
func GetPhoto(w http.ResponseWriter, r *http.Request) {
	title, err := titleOf(r.Context(), r.PathValue("id"))
	if err != nil {
		http.Error(w, "no such photo", http.StatusNotFound)
		return
	}
	borgo.JSON(w, http.StatusOK, Photo{Title: title})
}
```
