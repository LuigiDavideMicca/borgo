package borgo

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
)

type queryReading struct {
	Raw  string
	ID   *string
	Page *string
}

func queryReadings(t *testing.T) (all []queryReading) {
	t.Helper()
	raw, err := os.ReadFile("testdata/query-readings.json")
	if err == nil {
		err = json.Unmarshal(raw, &all)
	}
	if err != nil || len(all) < 1000 {
		t.Fatalf("%d readings: %v", len(all), err)
	}
	return all
}

func readAs(s *string) string {
	if s == nil {
		return "(none)"
	}
	return "=" + *s
}

// The guard reads the address with URLSearchParams, and the copy was made with
// the pairs this side took out of it: over what Bun read of the same queries,
// the two agree wherever a copy may be used.
func TestAPlainQueryIsReadAlikeByBothHalves(t *testing.T) {
	plain := 0
	for _, q := range queryReadings(t) {
		if !plainQuery(q.Raw) {
			continue
		}
		plain++
		for name, bun := range map[string]*string{"id": q.ID, "page": q.Page} {
			var ours *string
			if kept := keyQuery(q.Raw, &isrPolicy{queryDeclared: true, query: []string{name}}); kept != "" {
				_, value, _ := strings.Cut(kept, "=")
				value, err := url.PathUnescape(value)
				if err != nil || strings.Contains(kept, "&") {
					t.Errorf("%q: %q kept for %s", q.Raw, kept, name)
				}
				ours = &value
			}
			if readAs(ours) != readAs(bun) {
				t.Errorf("%q: the copy is made with %s%s, and a guard reads %s", q.Raw, name, readAs(ours), readAs(bun))
			}
		}
	}
	if plain < 100 {
		t.Errorf("only %d of them are plain", plain)
	}
	for _, raw := range []string{"id=ada", "id", "id=", "id=a%20b", "id=caf%C3%A9&page=2", "utm_source=x&id=ada", "a[]=1", "at=2026-12-30T10:00", "next=/a/b,c"} {
		if !plainQuery(raw) {
			t.Errorf("%q is as a browser writes it, and is drawn whole", raw)
		}
	}
	for _, raw := range []string{"%69d=bob&id=ada", "id=bob&id=ada", "id=a+b", "id=a;b", "id=%", "id=%zz", "id=%ff", "id=\u00e9", "id=ada&", "&id=ada", "id=ada&&x=1", "=ada", "id='a'", "id=a\\b", "+id=ada", "id=ada&x;y"} {
		if plainQuery(raw) {
			t.Errorf("%q is taken for one that both read alike", raw)
		}
	}
}

func guardedCopyOf(t *testing.T) (*isr, *int32, *isrPolicy) {
	t.Helper()
	frame := strings.Replace(liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B"), `"guarded":false`, `"guarded":true`, 1)
	render, n := countingRenderer(func(*http.Request) (int, http.Header, string) {
		return 200, http.Header{"Content-Type": {"text/html"}, liveHeader: {itoa(len(frame))}}, frame + liveHTML
	})
	i := newIsr(render, nil, func(string) {})
	i.parts = func(w http.ResponseWriter, r *http.Request) { bothParts(w, r, lineOf(w)) }
	return i, n, &isrPolicy{manual: true, pattern: "/q", guarded: true, queryDeclared: true, query: []string{"id"}}
}

func TestAGuardedPageIsAnsweredFromACopyForAPlainQueryAlone(t *testing.T) {
	i, n, policy := guardedCopyOf(t)
	if w, out := serve(t, i, policy, "/q?id=ada"); out != isrServed || w.Code != 200 {
		t.Fatalf("%v %d %s", out, w.Code, w.Body)
	}
	if w, out := serve(t, i, policy, "/q?id=ada&utm_source=x"); out != isrServed || w.Header().Get(cacheStateHeader) != "hit" {
		t.Errorf("a parameter the page does not name: %v %v", out, w.Header())
	}
	ask := func(raw, path string) isrOutcome {
		r := httptest.NewRequest("GET", "/q", nil)
		r.URL.RawQuery = raw
		if path != "" {
			r.URL.Path, r.URL.RawPath = path, ""
		}
		return i.handle(httptest.NewRecorder(), r, policy)
	}
	before, kept := *n, cachedPages(i)
	for _, q := range queryReadings(t) {
		if !plainQuery(q.Raw) {
			if out := ask(q.Raw, ""); out != isrBypass {
				t.Errorf("%q: %v", q.Raw, out)
			}
		}
	}
	// and a path that is not the one its copy is named by, whoever wrote it so
	for _, path := range []string{"/x/../q", "/./q", "//q"} {
		if out := ask("id=ada", path); out != isrBypass {
			t.Errorf("%s: %v", path, out)
		}
	}
	if *n != before || cachedPages(i) != kept {
		t.Errorf("%d renders and %d copies were made of them", *n-before, cachedPages(i)-kept)
	}
}

// a mirror that knew the names would leave the others out, and the guard at
// the origin would not be asked the address its visitor wrote
func TestAMirrorIsNotToldTheNamesOfAGuardedPage(t *testing.T) {
	i, _, policy := guardedCopyOf(t)
	for _, guarded := range []bool{true, false} {
		p := *policy
		p.guarded = guarded
		r := httptest.NewRequest("GET", "/q?id=ada", nil)
		r = r.WithContext(contextWithMirror(r))
		w := httptest.NewRecorder()
		i.handle(w, r, &p)
		if told := w.Header().Get(mirrorQueryHeader) != ""; told == guarded {
			t.Errorf("guarded %v: %v", guarded, w.Header())
		}
	}
}
