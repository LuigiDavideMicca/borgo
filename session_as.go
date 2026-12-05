package borgo

import (
	"context"
	"encoding/json"
	"net/http"
)

// A session that did not come in a cookie. An api used by scripts and other
// services is opened with a token in a header, and its handlers are the
// ones the pages use: they ask GetSession who is calling. WithSession lets
// the app's middleware answer that for a request it has authenticated its
// own way.

type sessionAsKey struct{}

// WithSession returns r as a request made by v: GetSession on it, in every
// handler behind, reads v, whatever cookie the request carries.
//
//	func Middleware(next http.Handler) http.Handler {
//		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
//			if token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
//				bot, found := lookupToken(r.Context(), token)
//				if !found {
//					http.Error(w, "unknown token", http.StatusUnauthorized)
//					return
//				}
//				r = borgo.WithSession(r, bot)
//			}
//			next.ServeHTTP(w, r)
//		})
//	}
//
// The claim is the app's: borgo checks no signature and asks CheckSession
// nothing, so it is called only once the app knows who this is. It is the
// request's and nobody else's - no cookie is written, and the next request
// is asked again. A value json cannot carry is a session nobody has.
func WithSession(r *http.Request, v any) *http.Request {
	data, err := json.Marshal(v)
	if err != nil {
		data = nil
	}
	return r.WithContext(context.WithValue(r.Context(), sessionAsKey{}, json.RawMessage(data)))
}

func sessionAs(r *http.Request) (json.RawMessage, bool) {
	data, ok := r.Context().Value(sessionAsKey{}).(json.RawMessage)
	if !ok {
		return nil, false
	}
	return data, true
}
