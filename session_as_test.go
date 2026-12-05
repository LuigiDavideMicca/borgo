package borgo

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

type caller struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

func TestWithSessionIsWhoTheRequestIsWhateverCookieItCarries(t *testing.T) {
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	// a browser's request, signed in as somebody
	w := httptest.NewRecorder()
	if err := SetSession(w, caller{ID: 1, Name: "ada"}, time.Hour); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/x", nil)
	for _, c := range w.Result().Cookies() {
		r.AddCookie(c)
	}
	if me, ok := GetSession[caller](r); !ok || me.Name != "ada" {
		t.Fatalf("the cookie's session: %+v %v", me, ok)
	}
	// the same request, said by the app to be a bot's
	as := WithSession(r, caller{ID: 9, Name: "bot"})
	if me, ok := GetSession[caller](as); !ok || me.ID != 9 || me.Name != "bot" {
		t.Fatalf("with a session given: %+v %v", me, ok)
	}
	// and the request it was made from is who it was
	if me, _ := GetSession[caller](r); me.Name != "ada" {
		t.Errorf("WithSession changed the request it was given: %+v", me)
	}
	// with no cookie at all
	bare := WithSession(httptest.NewRequest(http.MethodPost, "/api/x", nil), caller{ID: 9})
	if me, ok := GetSession[caller](bare); !ok || me.ID != 9 {
		t.Fatalf("a request with no cookie: %+v %v", me, ok)
	}
	// CheckSession is not asked: the app has already answered
	before := sessionCheck.Load()
	asked := false
	CheckSession(func(*http.Request, SessionInfo) bool { asked = true; return false })
	t.Cleanup(func() { sessionCheck.Store(before) })
	if _, ok := GetSession[caller](WithSession(r, caller{ID: 9})); !ok || asked {
		t.Errorf("CheckSession was asked about a session the app gave: asked=%v ok=%v", asked, ok)
	}
	// what json cannot carry is nobody, and does not fall back to the cookie
	if _, ok := GetSession[caller](WithSession(r, make(chan int))); ok {
		t.Error("a value that does not encode signed somebody in")
	}
}
