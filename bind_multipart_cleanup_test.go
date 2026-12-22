package borgo

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func spilled(t *testing.T, dir string) int {
	t.Helper()
	left, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	return len(left)
}

func TestAFormBehindABrokenQueryLeavesNoTemporaryFile(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, dir)
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, _ := mw.CreateFormFile("file", "big.bin")
	part.Write(make([]byte, multipartMemory+1<<20))
	mw.Close()
	type form struct {
		File File `json:"file"`
	}
	during := 0
	h := withFormCleanup(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, err := BindMultipart[form](r)
		during = spilled(t, dir)
		if err == nil {
			t.Error("a broken query was accepted")
		}
		BindError(w, err)
	}))
	r := httptest.NewRequest("POST", "/api/files", &body)
	r.URL.RawQuery = "a=%zz"
	r.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("answered %d", rec.Code)
	}
	if during == 0 {
		t.Fatal("nothing was spilled: the test proves nothing")
	}
	if n := spilled(t, dir); n != 0 {
		t.Errorf("%d temporary file(s) left behind", n)
	}
}

// an app that parses the form itself does it on a copy of the request, whose
// files net/http does not know of
func TestAFormTheAppParsesItselfLeavesNoTemporaryFile(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, dir)
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, _ := mw.CreateFormFile("file", "big.bin")
	part.Write(make([]byte, multipartMemory+1<<20))
	mw.Close()
	during := 0
	parse := func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
		}
		during = spilled(t, dir)
	}
	nothing := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})
	refusing := &appMiddleware{wrap: func(http.Handler) http.Handler { return http.HandlerFunc(parse) }}
	for name, h := range map[string]http.Handler{
		"a handler":                 apiOnlyHandler(nil, 64<<20, nil, http.HandlerFunc(parse), nil),
		"a handler that panics":     apiOnlyHandler(nil, 64<<20, nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { parse(w, r); panic("x") }), nil),
		"the app's own middleware":  apiOnlyHandler(nil, 64<<20, refusing, nothing, nil),
		"a server of the app's own": Middleware(http.HandlerFunc(parse)),
	} {
		during = 0
		r := httptest.NewRequest("POST", "/api/files", bytes.NewReader(body.Bytes()))
		r.Header.Set("Content-Type", mw.FormDataContentType())
		h.ServeHTTP(httptest.NewRecorder(), r)
		if during == 0 {
			t.Fatalf("%s: nothing was spilled: the test proves nothing", name)
		}
		if n := spilled(t, dir); n != 0 {
			t.Errorf("%s: %d temporary file(s) left behind", name, n)
			files, _ := os.ReadDir(dir)
			for _, f := range files {
				os.Remove(dir + "/" + f.Name())
			}
		}
	}
}
