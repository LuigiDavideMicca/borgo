package borgo

import (
	"net/http/httptest"
	"testing"
)

// X-Borgo-Strict asks the render service for a document as borgo export
// wants it: drained, and marked when it completed as a failure. It is a name
// the processes state to each other, like the mark of a shared render: a
// visitor who writes it is not asking the render service anything
func TestAClientCannotAskForAStrictRender(t *testing.T) {
	r := httptest.NewRequest("GET", "/dashboard", nil)
	r.Header.Set(strictRenderHeader, "1")
	r.Header.Set(sharedRenderHeader, "1")
	dropStatedNames(r)
	for _, name := range []string{strictRenderHeader, sharedRenderHeader} {
		if got := r.Header.Get(name); got != "" {
			t.Errorf("%s: a client's %q reaches the render service", name, got)
		}
	}
	held := false
	for _, name := range mirrorStatedNames {
		held = held || name == strictRenderHeader
	}
	if !held {
		t.Errorf("a mirror passes a client's %s on", strictRenderHeader)
	}
}
