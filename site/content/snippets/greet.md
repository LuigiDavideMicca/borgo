---
title: api/greet.go, abridged
---

```go
// asked by borgo.BindValid, after the body is decoded
func (a Arrival) Validate() error {
	bad := borgo.Invalid{}
	if strings.TrimSpace(a.Name) == "" {
		bad["name"] = "the gatekeeper needs a name"
	}
	if strings.EqualFold(a.From, "vercel") {
		bad["from"] = "you can stay, but you host yourself here"
	}
	return bad.OrNil()
}

//borgo:route POST /api/greet
func Greet(w http.ResponseWriter, r *http.Request) {
	a, err := borgo.BindValid[Arrival](r)
	if err != nil {
		borgo.BindError(w, err) // 422 {error, fields}
		return
	}
	borgo.JSON(w, http.StatusOK, welcome(a))
}
```
