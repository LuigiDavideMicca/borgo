# A route another origin may call

borgo sends no `Access-Control-*` header and answers no preflight. That is the stance, not an omission: a page from another origin cannot read a response from your api, and cannot send it a request a plain form could not send. The [CSRF check](security.md#csrf-protection) leans on exactly that — a cross-origin script cannot set the `X-CSRF-Token` header without an approval borgo does not give.

Some routes are meant for other origins: public data a partner's page fetches. Approve those routes and no others, by wrapping their handlers:

```go
// allowOrigin lets pages of one other origin read a route's answer
func allowOrigin(origin string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// the answer differs by who asks: a cache must not hand one to the other
		w.Header().Add("Vary", "Origin")
		if r.Header.Get("Origin") == origin {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			if r.Method == http.MethodOptions {
				// the preflight: what the real request may be
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
				w.Header().Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next(w, r)
	}
}

func listPrices(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, map[string]int{"basic": 9})
}

func init() {
	partner := func(h http.HandlerFunc) http.HandlerFunc { return allowOrigin("https://partner.example", h) }
	borgo.Handle("GET /api/public/prices", partner(listPrices))
	// a preflight is its own request, with its own method: without a route
	// for it the mux answers 405 and the browser stops there
	borgo.Handle("OPTIONS /api/public/prices", partner(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
}
```

- **Name origins; do not echo them.** Writing back whatever `Origin` arrived approves every site on the internet. `*` is the honest way to say "anyone" for data that is public.
- **Do not add `Access-Control-Allow-Credentials`.** The session cookie is `SameSite=Lax`, so a browser does not attach it to a cross-site `fetch` whatever the header says. From a sibling subdomain it would be attached, and that is the caller the CSRF check exists for: its unsafe requests carry your cookies and cannot produce the token, and they are answered `403` before your handler. A session does not cross origins in borgo. An api for other origins authenticates with a token of its own in a header, and then `Authorization` joins `Access-Control-Allow-Headers`.
- **A `POST` with a JSON body is always preflighted**, because `borgo.Bind` accepts no other content type and `application/json` is not one a form can send. Every route that takes one needs its `OPTIONS` twin.
- **The wrapper costs the route its generated types**, as any wrapper but `borgo.Authed` does. A route for other origins is not called through your own typed client, so that is seldom a loss.
- **This is about `fetch`.** A WebSocket is checked by its `Origin` against the server's own, with no list to add to: [realtime surface](security.md#realtime-surface).
