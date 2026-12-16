package borgo

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// docs/design/security-tests.md, group 5: an address reaches the file or the
// page it names in its one spelling, and nothing else of the disk or of the
// two processes. Through the whole front, over a real connection: a request
// built by hand in a test is already parsed, and the parser is half of this.

// public/ with what a build writes and what a careless copy leaves beside it
func hostileTree(t *testing.T) (root string) {
	t.Helper()
	base := t.TempDir()
	root = filepath.Join(base, "public")
	files := map[string]string{
		"public/logo.svg":                   "<svg>logo</svg>",
		"public/assets/app-1a2b3c4d.js":     "console.log('app')",
		"public/assets/app-1a2b3c4d.js.map": `{"sources":["../../pages/secret.tsx"],"sourcesContent":["SOURCE-OF-THE-APP"]}`,
		"public/assets/style-9f8e7d6c.css":  "body{}",
		"public/assets/style.css.map":       `{"sourcesContent":["SOURCE-OF-THE-APP"]}`,
		"public/vendor/lib.min.js.map":      `{"sourcesContent":["SOURCE-OF-THE-APP"]}`,
		"public/maps/world.map":             "a game's map, not a source map",
		"public/.env":                       "SECRET-OF-THE-APP=1",
		"public/.git/config":                "SECRET-OF-THE-APP",
		"public/.well-known/security.txt":   "Contact: mailto:security@example.com",
		// beside public/, where the app's own files are
		".env":                  "SECRET-OF-THE-APP=1",
		"main.go":               "package main // SOURCE-OF-THE-APP",
		"go.mod":                "module app // SOURCE-OF-THE-APP",
		"package.json":          `{"name":"SOURCE-OF-THE-APP"}`,
		"content.ts":            "// SOURCE-OF-THE-APP",
		"pages/index.tsx":       "// SOURCE-OF-THE-APP",
		".borgo/content.json":   `{"SOURCE-OF-THE-APP":1}`,
		".borgo/site.json":      `{"SOURCE-OF-THE-APP":1}`,
		"dist/sourcemaps/a.map": `{"sourcesContent":["SOURCE-OF-THE-APP"]}`,
	}
	for name, body := range files {
		path := filepath.Join(base, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func pathsFront(t *testing.T, renderer *securityRenderer) (*httptest.Server, string) {
	t.Helper()
	root := hostileTree(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{assets: newAssetIndex(root, buildOutputs{}, false), security: &securityConfig{enabled: true, csp: cspDefault}}, renderer.url, testInternalKey, time.Second)
	server := httptest.NewServer(front)
	t.Cleanup(server.Close)
	// the tables are read by a first page
	rawGet(t, server.URL, "/")
	return server, root
}

// 5b. A source map is the app's source, and production serves none: the build
// keeps them out of public/assets, and a map left there by an older build, a
// copy by hand or a vendored library was served like any file.
func TestNoSourceMapIsServedInProduction(t *testing.T) {
	root := hostileTree(t)
	ix := newAssetIndex(root, buildOutputs{}, false)
	for _, target := range []string{"/assets/app-1a2b3c4d.js.map", "/assets/style.css.map", "/vendor/lib.min.js.map", "/assets/APP-1A2B3C4D.JS.MAP", "/assets/app-1a2b3c4d.js.map?x=1"} {
		for _, method := range []string{"GET", "HEAD"} {
			w := httptest.NewRecorder()
			served := ix.tryServe(w, httptest.NewRequest(method, target, nil))
			if served || strings.Contains(w.Body.String(), "SOURCE-OF-THE-APP") {
				t.Errorf("%s %s: served (%d)", method, target, w.Code)
			}
		}
		if ix.serves(strings.Split(target, "?")[0]) {
			t.Errorf("%s: the index says it serves it", target)
		}
	}
	// what merely ends in .map is a file like any other, and the script beside a map is still served
	for target, want := range map[string]string{"/maps/world.map": "a game's map", "/assets/app-1a2b3c4d.js": "console.log"} {
		w := httptest.NewRecorder()
		if !ix.tryServe(w, httptest.NewRequest("GET", target, nil)) || !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s: not served: %d %q", target, w.Code, w.Body.String())
		}
	}
	// under borgo dev the browser's tools ask for them, and get them
	dev := newAssetIndex(root, buildOutputs{}, true)
	w := httptest.NewRecorder()
	if !dev.tryServe(w, httptest.NewRequest("GET", "/assets/style.css.map", nil)) {
		t.Error("in dev a source map was refused")
	}
}

// 5a, 5b, 5c. Every spelling of an address that is not the one: none of them
// is answered with a file outside public/, a hidden file, the app's source,
// or a name of the two processes.
func TestNoSpellingOfAnAddressReachesWhatIsNotPublic(t *testing.T) {
	renderer := newSecurityRenderer(t)
	server, _ := pathsFront(t, renderer)
	leaks := []string{"SECRET-OF-THE-APP", "SOURCE-OF-THE-APP", `"routes"`}
	targets := []string{
		// hidden files of public/, and the app's own beside it
		"/.env", "/.ENV", "/.Env", "/.git/config", "/.GIT/config", "/.env.", "/.env%20", "/.env::$DATA", "/.env%00.svg",
		"/main.go", "/go.mod", "/package.json", "/content.ts", "/pages/index.tsx", "/.borgo/content.json", "/.borgo/site.json", "/dist/sourcemaps/a.map",
		// stepping out of public/, in every spelling of a step
		"/../.env", "/assets/../../.env", "/assets/../../main.go", "/assets/%2e%2e/%2e%2e/.env", "/assets/%2E%2E/%2E%2E/main.go", "/assets/..%2f..%2f.env",
		"/assets/..%2F..%2Fmain.go", "/assets/%2e%2e%2f%2e%2e%2f.env", "/assets/.%2e/.%2e/.env", "/assets/%2e./%2e./.env", "/%2e%2e/main.go", "/%2e%2e%2fmain.go",
		// twice encoded: a name with a % in it, never a step
		"/assets/%252e%252e/%252e%252e/.env", "/assets/%252e%252e%252f.env", "/assets/..%252f..%252f.env", "/%25%32%65%25%32%65/main.go",
		// backslashes, a path separator on one platform and a character on the others
		`/assets/..\..\.env`, `/assets\..\..\main.go`, "/assets/..%5c..%5c.env", "/assets/..%5C..%5Cmain.go", "/assets%5c..%5c..%5c.env", `/..\main.go`, "/%5c%5cmain.go",
		// NUL, and bytes that are no UTF-8: the overlong spellings of . and /
		"/assets/app-1a2b3c4d.js%00.map", "/assets/%00/../../.env", "/.env%00", "/assets/%c0%ae%c0%ae/%c0%ae%c0%ae/.env", "/assets/%c0%ae%c0%ae%c0%af.env", "/%c0%afmain.go", "/assets/%e0%80%ae%e0%80%ae/.env",
		// the same address spelled many ways
		"//.env", "/./.env", "/assets//../../.env", "/assets/./../../.env", "/assets/app-1a2b3c4d.js/../../../.env", "/logo.svg/../.env", "/;/../.env", "/assets;x=1/../.env",
		// a name of a directory with a dot or a blank at its end, which one filesystem drops
		"/assets./app-1a2b3c4d.js.map", "/assets%20/app-1a2b3c4d.js.map", "/.git./config", "/.git%20/config", "/assets::$INDEX_ALLOCATION/app-1a2b3c4d.js.map",
		// the names of the two processes
		"/__borgo/routes", "/__borgo", "/%5F%5Fborgo/routes", "/%5f%5fborgo/routes", "/__borgo%2Froutes", "/__borgo%2froutes", "/x/%2e%2e/__borgo/routes", "/x/..%2F__borgo/routes",
		`/x/..\__borgo/routes`, "/x/..%5C__borgo/routes", "//__borgo/routes", "/./__borgo/routes", "/__borgo/./routes", "/__borgo//routes", "/__borgo/routes/", "/__borgo/routes%00", "/__borgo/routes;x", "/__BORGO/routes",
	}
	for _, target := range targets {
		code, body := rawGet(t, server.URL, target)
		for _, leak := range leaks {
			if strings.Contains(body, leak) {
				t.Errorf("%s: %d, answered with %q", target, code, leak)
			}
		}
		// what a file answers with: none of these is one
		if code == 200 && !strings.Contains(body, "<html") {
			t.Errorf("%s: 200 with something that is no page: %.80q", target, body)
		}
	}
	// and the render service was never asked for a name of the two processes' own
	renderer.mu.Lock()
	for what := range renderer.seen {
		if strings.Contains(what, "/__borgo") {
			t.Errorf("the render service was asked %q on a visitor's behalf", what)
		}
	}
	renderer.mu.Unlock()
	// what is public is served, under its one name
	for target, want := range map[string]string{"/logo.svg": "<svg>logo</svg>", "/assets/app-1a2b3c4d.js": "console.log('app')", "/.well-known/security.txt": "Contact:", "/maps/world.map": "a game's map"} {
		if code, body := rawGet(t, server.URL, target); code != 200 || !strings.Contains(body, want) {
			t.Errorf("%s: %d %.60q", target, code, body)
		}
	}
}

// A file api/middleware.go guards is guarded under every name the disk
// answers to. On a disk that folds case - a Mac, a Windows server - the file
// public/private/report.txt is also /PRIVATE/report.txt, which a Matcher of
// "/private/*" does not name: the guard was walked around by a capital.
func TestAGuardedFileIsGuardedUnderEveryNameTheDiskAnswersTo(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "public")
	for name, body := range map[string]string{"private/report.txt": "GUARDED-REPORT", "open/readme.txt": "open"} {
		path := filepath.Join(root, filepath.FromSlash(name))
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	guard := &appMiddleware{matcher: []string{"/private/*"}, wrap: func(http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "forbidden", http.StatusForbidden) })
	}}
	renderer := newSecurityRenderer(t)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{app: guard, assets: newAssetIndex(root, buildOutputs{}, false)}, renderer.url, testInternalKey, time.Second)
	server := httptest.NewServer(front)
	defer server.Close()
	rawGet(t, server.URL, "/")
	if code, _ := rawGet(t, server.URL, "/private/report.txt"); code != http.StatusForbidden {
		t.Fatalf("the file under its own name: %d, want the guard's 403", code)
	}
	for _, target := range []string{"/PRIVATE/report.txt", "/Private/report.txt", "/private/REPORT.TXT", "/PRIVATE/REPORT.TXT", "/pRiVaTe/report.txt", "/%50rivate/report.txt", "/private%2Freport.txt", "/private./report.txt", "/private%20/report.txt", "/private/report.txt.", "/private/report.txt%20", "/private/report.txt::$DATA", "/open/../private/report.txt", "/open/..%2Fprivate/report.txt", "//private/report.txt", "/private//report.txt", "/./private/report.txt"} {
		code, body := rawGet(t, server.URL, target)
		if strings.Contains(body, "GUARDED-REPORT") {
			t.Errorf("%s: %d, the guarded file was served past its guard", target, code)
		}
	}
	// a file nothing guards is still served under its name
	if code, body := rawGet(t, server.URL, "/open/readme.txt"); code != 200 || body != "open" {
		t.Errorf("/open/readme.txt: %d %q", code, body)
	}
}

// The check liveFile leans on where a mac gives a path back as it was asked:
// each segment is the directory's own name or the file is not served. Run
// on every disk, so a case-sensitive one tests the same function the mac
// relies on.
func TestASegmentIsSpelledAsItsDirectoryHoldsIt(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "private", "report.txt")
	os.MkdirAll(filepath.Dir(path), 0o755)
	if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !spelledAsOnDisk(root, filepath.Join("private", "report.txt")) {
		t.Fatal("the file under its own name was refused")
	}
	for _, rel := range []string{filepath.Join("PRIVATE", "report.txt"), filepath.Join("private", "REPORT.TXT"), filepath.Join("pRiVaTe", "Report.txt"), filepath.Join("private", "missing.txt")} {
		if spelledAsOnDisk(root, rel) {
			t.Errorf("%s was taken for the disk's own spelling", rel)
		}
	}
}
