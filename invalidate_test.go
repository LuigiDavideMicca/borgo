package borgo

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// a front whose pages are these, as the render service declares them
func pagesHeldBy(t *testing.T, table string) {
	t.Helper()
	_, entries, err := parsePolicyTable([]byte(table))
	if err != nil {
		t.Fatal(err)
	}
	was := frontPolicies.Swap(&policySource{loaded: true, entries: entries})
	t.Cleanup(func() { frontPolicies.Store(was) })
}

const mutationPages = `{"boot":"b","routes":[
	{"pattern":"/tasks","seconds":null,"tags":["tasks","people"]},
	{"pattern":"/tasks/:id","seconds":60,"tags":["tasks"]},
	{"pattern":"/about","seconds":60,"tags":[]},
	{"pattern":"/città/:x","seconds":null,"tags":["città"]},
	{"pattern":"/admin","seconds":null,"tags":["payroll:acme"]}]}`

func mutate(t *testing.T, held string, tags ...string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("POST", "/api/tasks", nil)
	if held != "" {
		r.Header.Set("X-Borgo-Held", held)
	}
	w := httptest.NewRecorder()
	if err := InvalidateTags(w, r, tags...); err != nil {
		t.Fatal(err)
	}
	return w
}

func TestInvalidateTagsSaysWhichPagesHeldAreStale(t *testing.T) {
	pagesHeldBy(t, mutationPages)
	for _, c := range []struct {
		name, held string
		tags       []string
		want       string
	}{
		{"the pages with the tag, cached or not", "/about /tasks /tasks/:id", []string{"tasks"}, "1 2"},
		{"one tag of several", "/tasks /tasks/:id", []string{"people"}, "0"},
		{"none", "/about", []string{"tasks"}, "-"},
		{"no tag: nothing changed", "/tasks", nil, "none"},
		{"spaces around the tag, as RevalidateTag takes it", "/tasks", []string{" tasks "}, "0"},
		{"a route the table does not have is stale", "/gone /about", []string{"tasks"}, "0"},
		{"a route that needs encoding", "/citt%C3%A0/:x", []string{"città"}, "0"},
		{"an address, for a page with no runtime", "=/tasks/7", []string{"tasks"}, "0"},
		{"an address of a page without the tag", "=/about", []string{"tasks"}, "-"},
		{"an address no page answers", "=/nowhere", []string{"tasks"}, "0"},
		{"an address beside another page, as no browser sends it", "=/about =/about", []string{"tasks"}, "*"},
		{"and after one", "/about =/about", []string{"tasks"}, "*"},
		{"an address longer than a page's is", "=/" + strings.Repeat("a", 2000), []string{"tasks"}, "*"},
		{"more pages than a browser holds", strings.Repeat("/about ", 33), []string{"tasks"}, "*"},
		{"a header longer than one could be", "/" + strings.Repeat("a", 9000), []string{"tasks"}, "*"},
	} {
		t.Run(c.name, func(t *testing.T) {
			if got := mutate(t, c.held, c.tags...).Header().Get("X-Borgo-Stale"); got != c.want {
				t.Fatalf("X-Borgo-Stale %q, want %q", got, c.want)
			}
		})
	}
}

func TestInvalidateTagsTellsTheBrowserNoTag(t *testing.T) {
	pagesHeldBy(t, mutationPages)
	w := mutate(t, "/admin", "payroll:acme")
	if got := w.Header(); len(got) != 1 || got.Get("X-Borgo-Stale") != "0" {
		t.Fatalf("the answer's headers are %v, want the one position and nothing else", got)
	}
	// and a caller that is not useMutation is told nothing at all
	if got := mutate(t, "", "payroll:acme").Header(); len(got) != 0 {
		t.Fatalf("a call without the header was answered %v", got)
	}
}

// what the browser says chooses its answer, and invalidates nothing
func TestInvalidateTagsDropsOnlyWhatTheHandlerNames(t *testing.T) {
	pagesHeldBy(t, mutationPages)
	i := newIsr(nil, nil, func(string) {})
	setFrontIsr(i)
	t.Cleanup(func() { setFrontIsr(nil) })
	for _, tag := range []string{"tasks", "payroll:acme"} {
		i.cache.store("/"+tag, &cachedPage{tags: []string{tag}, body: []byte("x")})
	}
	mutate(t, "payroll:acme /admin =/admin payroll%3Aacme", "tasks")
	if i.cache.get("/tasks") != nil {
		t.Error("the copy with the tag the handler named is still kept")
	}
	if i.cache.get("/payroll:acme") == nil {
		t.Error("a tag only the browser named was invalidated")
	}
}

func TestInvalidateTagsTwiceSaysBoth(t *testing.T) {
	pagesHeldBy(t, mutationPages)
	r := httptest.NewRequest("POST", "/api/tasks", nil)
	r.Header.Set("X-Borgo-Held", "/tasks /admin /about")
	w := httptest.NewRecorder()
	for _, tags := range [][]string{{"payroll:acme"}, {}, {"people"}, {"people"}} {
		if err := InvalidateTags(w, r, tags...); err != nil {
			t.Fatal(err)
		}
	}
	if got := strings.Fields(w.Header().Get("X-Borgo-Stale")); !slices.Equal(got, []string{"1", "0"}) {
		t.Fatalf("X-Borgo-Stale %q, want both positions", got)
	}
}

func TestInvalidateTagsRefusesAnEmptyTagAndDropsNone(t *testing.T) {
	i := newIsr(nil, nil, func(string) {})
	setFrontIsr(i)
	t.Cleanup(func() { setFrontIsr(nil) })
	i.cache.store("/tasks", &cachedPage{tags: []string{"tasks"}, body: []byte("x")})
	if err := InvalidateTags(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/tasks", nil), "tasks", " "); err == nil {
		t.Fatal("an empty tag was taken")
	}
	if i.cache.get("/tasks") == nil {
		t.Fatal("a refused call invalidated a tag")
	}
}

// a table that cannot be read says every page is stale: read once too often
func TestInvalidateTagsWithoutATableSaysAll(t *testing.T) {
	was := frontPolicies.Swap(nil)
	t.Cleanup(func() { frontPolicies.Store(was) })
	if got := mutate(t, "/tasks", "tasks").Header().Get("X-Borgo-Stale"); got != "*" {
		t.Fatalf("no front: %q, want *", got)
	}
	frontPolicies.Store(&policySource{fetch: func() (string, []policyEntry, []redirectRule, error) { return "", nil, nil, fmt.Errorf("down") }})
	if got := mutate(t, "/tasks", "tasks").Header().Get("X-Borgo-Stale"); got != "*" {
		t.Fatalf("a render service that is down: %q, want *", got)
	}
	if got := mutate(t, "/tasks").Header().Get("X-Borgo-Stale"); got != "none" {
		t.Fatalf("no tag: %q, want none", got)
	}
}

// a handler that calls twice is answered for both, whatever each said
func TestJoinStale(t *testing.T) {
	for _, c := range [][3]string{
		{"", "0", "0"}, {"", "none", "none"},
		{"none", "-", "-"}, {"-", "none", "-"}, {"none", "1", "1"}, {"1", "none", "1"},
		{"-", "1", "1"}, {"1", "-", "1"}, {"0 1", "1 2", "0 1 2"},
		{"*", "1", "*"}, {"1", "*", "*"}, {"*", "-", "*"}, {"none", "*", "*"},
	} {
		if got := joinStale(c[0], c[1]); got != c[2] {
			t.Errorf("joinStale(%q, %q) = %q, want %q", c[0], c[1], got, c[2])
		}
	}
}

// the csrf check is asked of the call like of any other
func TestAMutationWithoutItsCsrfHeaderIsRefusedAsBefore(t *testing.T) {
	r := httptest.NewRequest("POST", "/api/tasks", nil)
	r.Header.Set("X-Borgo-Held", "/tasks")
	r.AddCookie(&http.Cookie{Name: "borgo_csrf", Value: "0123456789abcdef0123456789abcdef"})
	if !apiCsrfRejects(r) {
		t.Fatal("X-Borgo-Held let a call without the csrf header through")
	}
}
