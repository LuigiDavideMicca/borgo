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
