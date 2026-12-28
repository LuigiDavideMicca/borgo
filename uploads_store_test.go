package borgo

import (
	"bytes"
	"context"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

var pngUpload = append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{0}, 600)...)

// the stores Uploads is tested over: a directory always, a bucket when one
// is named (storage's tests say how to start a MinIO)
func uploadStores(t *testing.T) map[string]storage.Store {
	stores := map[string]storage.Store{"disk": storage.Disk{Dir: t.TempDir()}}
	if endpoint := os.Getenv("BORGO_TEST_S3_ENDPOINT"); endpoint != "" {
		bucket := os.Getenv("BORGO_TEST_S3_BUCKET")
		if bucket == "" {
			bucket = "borgo-test"
		}
		s3, err := storage.NewS3(storage.S3Config{
			Endpoint: endpoint, Bucket: bucket, PathStyle: true, Prefix: "uploads-" + newUploadKey()[:8],
			AccessKeyID: os.Getenv("BORGO_TEST_S3_ACCESS_KEY"), SecretAccessKey: os.Getenv("BORGO_TEST_S3_SECRET_KEY"),
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := s3.Check(context.Background()); err != nil {
			t.Fatalf("the test bucket (run storage's tests first, which make it): %v", err)
		}
		stores["s3"] = s3
	}
	return stores
}

func TestUploadsThroughAStore(t *testing.T) {
	for name, store := range uploadStores(t) {
		t.Run(name, func(t *testing.T) {
			u := &Uploads{Store: store, Types: []string{"image/png"}}
			// Dir is never read when Store is set
			u.Dir = "/nonexistent/should/not/be/written"
			s, err := u.SaveReader("../../photo.png", bytes.NewReader(pngUpload), 1<<20)
			if err != nil {
				t.Fatal(err)
			}
			if !validUploadKey(s.Key) || s.Name != "photo.png" || s.Type != "image/png" || s.Size != int64(len(pngUpload)) {
				t.Fatalf("stored %+v", s)
			}
			if _, err := store.Stat(context.Background(), s.Key); err != nil {
				t.Fatalf("not in the store: %v", err)
			}
			// the headers are Serve's whatever holds the bytes, ranges included
			req := httptest.NewRequest("GET", "/f", nil)
			req.Header.Set("Range", "bytes=0-7")
			rec := httptest.NewRecorder()
			u.Serve(rec, req, s)
			if rec.Code != http.StatusPartialContent || rec.Body.String() != "\x89PNG\r\n\x1a\n" {
				t.Errorf("range: %d %q", rec.Code, rec.Body.String())
			}
			h := rec.Header()
			if h.Get("Content-Type") != "image/png" || h.Get("X-Content-Type-Options") != "nosniff" ||
				h.Get("Cache-Control") != "private, no-cache" || !strings.Contains(h.Get("Content-Security-Policy"), "sandbox") ||
				!strings.HasPrefix(h.Get("Content-Disposition"), "inline") {
				t.Errorf("headers %v", h)
			}
			// a type Types does not list is refused before a byte is kept
			if _, err := u.SaveReader("x.txt", strings.NewReader("hello"), 100); !errors.Is(err, ErrUploadType) {
				t.Errorf("a text file: %v", err)
			}
			// over the limit: refused, and nothing is kept
			big := append(append([]byte{}, pngUpload...), bytes.Repeat([]byte{1}, 2000)...)
			if _, err := u.SaveReader("big.png", bytes.NewReader(big), int64(len(big)-1)); !errors.Is(err, ErrUploadTooLarge) {
				t.Errorf("one byte over: %v", err)
			}
			if err := u.Remove(s.Key); err != nil {
				t.Fatal(err)
			}
			rec = httptest.NewRecorder()
			u.Serve(rec, httptest.NewRequest("GET", "/f", nil), s)
			if rec.Code != http.StatusNotFound {
				t.Errorf("served after Remove: %d", rec.Code)
			}
			if err := u.Remove(s.Key); err != nil {
				t.Errorf("a second Remove: %v", err)
			}
		})
	}
}

func TestUploadsSaveAFormFileIntoAStore(t *testing.T) {
	for name, store := range uploadStores(t) {
		t.Run(name, func(t *testing.T) {
			type form struct {
				Photo File `json:"photo"`
			}
			req := multipartRequest(nil, [][2]string{{"photo", "p.png"}})
			// multipartRequest writes "content of p.png" as the file: a text file
			got, err := BindMultipart[form](req)
			if err != nil {
				t.Fatal(err)
			}
			u := &Uploads{Store: store}
			s, err := u.Save(got.Photo)
			if err != nil {
				t.Fatal(err)
			}
			obj, err := store.Open(context.Background(), s.Key)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(obj)
			obj.Close()
			if s.Size != int64(len(body)) || len(body) == 0 {
				t.Errorf("stored %+v, read %q", s, body)
			}
			u.Remove(s.Key)
		})
	}
}

func TestUploadsSignedURL(t *testing.T) {
	u := &Uploads{Dir: t.TempDir()}
	if _, err := u.SignedURL(context.Background(), Stored{Key: newUploadKey()}, time.Minute); !errors.Is(err, storage.ErrUnsupported) {
		t.Errorf("a directory signed: %v", err)
	}
	u = &Uploads{Store: storage.Disk{Dir: t.TempDir()}}
	if _, err := u.SignedURL(context.Background(), Stored{Key: newUploadKey()}, time.Minute); !errors.Is(err, storage.ErrUnsupported) {
		t.Errorf("a disk store signed: %v", err)
	}
	s3, err := storage.NewS3(storage.S3Config{Endpoint: "https://s3.example.com", Bucket: "files", AccessKeyID: "a", SecretAccessKey: "s"})
	if err != nil {
		t.Fatal(err)
	}
	u = &Uploads{Store: s3}
	if _, err := u.SignedURL(context.Background(), Stored{Key: "../x"}, time.Minute); err == nil {
		t.Error("a key Save never made was signed")
	}
	addr, err := u.SignedURL(context.Background(), Stored{Key: newUploadKey(), Name: "report.html", Type: "text/html; charset=utf-8"}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	// what the bucket answers with: the sniffed type, and an html file as an attachment
	if !strings.Contains(addr, "response-content-disposition=attachment") || !strings.Contains(addr, "response-content-type=text%2Fhtml") {
		t.Errorf("signed %s", addr)
	}
	addr, _ = u.SignedURL(context.Background(), Stored{Key: newUploadKey(), Name: "a.png", Type: "image/png"}, time.Minute)
	if !strings.Contains(addr, "response-content-disposition=inline") {
		t.Errorf("an image is not inline: %s", addr)
	}
}

type receivePart struct {
	field, filename string
	body            []byte
}

func receiveRequest(t *testing.T, parts ...receivePart) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, p := range parts {
		var w io.Writer
		var err error
		if p.filename == "\x00" {
			w, err = mw.CreateFormField(p.field)
		} else {
			w, err = mw.CreateFormFile(p.field, p.filename)
		}
		if err != nil {
			t.Fatal(err)
		}
		w.Write(p.body)
	}
	mw.Close()
	req := httptest.NewRequest("POST", "/api/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return req
}

func TestUploadsReceiveStreamsEveryFileIntoTheStore(t *testing.T) {
	t.Setenv("BORGO_MAX_BODY", "")
	for name, store := range uploadStores(t) {
		t.Run(name, func(t *testing.T) {
			u := &Uploads{Store: store}
			req := receiveRequest(t,
				receivePart{"title", "\x00", []byte("holiday")},
				receivePart{"photo", "one.png", pngUpload},
				receivePart{"photo", "two.png", pngUpload},
				receivePart{"empty", "", nil},
				receivePart{"tag", "\x00", []byte("sea")},
				receivePart{"tag", "\x00", []byte("sun")},
			)
			got, err := u.Receive(httptest.NewRecorder(), req)
			if err != nil {
				t.Fatal(err)
			}
			if got.Values.Get("title") != "holiday" || len(got.Values["tag"]) != 2 {
				t.Errorf("values %v", got.Values)
			}
			if len(got.Files["photo"]) != 2 || len(got.Files["empty"]) != 0 {
				t.Fatalf("files %+v", got.Files)
			}
			first, ok := got.File("photo")
			if !ok || first.Name != "one.png" || first.Type != "image/png" || first.Size != int64(len(pngUpload)) {
				t.Errorf("first photo %+v", first)
			}
			for _, f := range got.Files["photo"] {
				if _, err := store.Stat(context.Background(), f.Key); err != nil {
					t.Errorf("%s not stored: %v", f.Name, err)
				}
				u.Remove(f.Key)
			}
		})
	}
}

// a refusal part-way through takes back what the call had stored
func TestUploadsReceiveLeavesNothingWhenItRefuses(t *testing.T) {
	t.Setenv("BORGO_MAX_BODY", "")
	dir := t.TempDir()
	u := &Uploads{Store: storage.Disk{Dir: dir}, Types: []string{"image/png"}, MaxSize: int64(len(pngUpload))}
	cases := map[string]struct {
		parts  []receivePart
		status int
	}{
		"a type Types does not list, after a good file": {
			[]receivePart{{"photo", "a.png", pngUpload}, {"photo", "b.txt", []byte("hello there")}}, 415},
		"one byte over MaxSize, after a good file": {
			[]receivePart{{"photo", "a.png", pngUpload}, {"photo", "b.png", append(append([]byte{}, pngUpload...), 0)}}, 413},
		"text over a megabyte": {
			[]receivePart{{"photo", "a.png", pngUpload}, {"note", "\x00", bytes.Repeat([]byte("a"), 1<<20+1)}}, 413},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := u.Receive(httptest.NewRecorder(), receiveRequest(t, tc.parts...))
			if err == nil {
				t.Fatal("accepted")
			}
			rec := httptest.NewRecorder()
			BindError(rec, err)
			if rec.Code != tc.status {
				t.Errorf("BindError answered %d, want %d (%v)", rec.Code, tc.status, err)
			}
			if names := dirEntries(t, dir); len(names) != 0 {
				t.Errorf("left behind: %v", names)
			}
		})
	}
	// too many files
	var parts []receivePart
	for i := 0; i < receiveMaxFiles+1; i++ {
		parts = append(parts, receivePart{"photo", "a.png", pngUpload})
	}
	u.MaxSize = 0
	if _, err := u.Receive(httptest.NewRecorder(), receiveRequest(t, parts...)); err == nil {
		t.Error("65 files were taken")
	} else if code := bindErrorStatus(err); code != 413 {
		t.Errorf("too many files: %d", code)
	}
	if names := dirEntries(t, dir); len(names) != 0 {
		t.Errorf("left behind: %v", names)
	}
	// not multipart
	req := httptest.NewRequest("POST", "/api/upload", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	if _, err := u.Receive(httptest.NewRecorder(), req); err == nil {
		t.Error("json was received")
	} else if code := bindErrorStatus(err); code != 415 {
		t.Errorf("json: %d", code)
	}
}

// BORGO_MAX_BODY bounds the body Receive reads, as it bounds every body of
// the public port, and a file within it but past MaxSize is still refused
func TestUploadsReceiveHonoursBorgoMaxBody(t *testing.T) {
	t.Setenv("BORGO_MAX_BODY", "2000")
	dir := t.TempDir()
	u := &Uploads{Dir: dir}
	big := append(append([]byte{}, pngUpload...), bytes.Repeat([]byte{1}, 3000)...)
	_, err := u.Receive(httptest.NewRecorder(), receiveRequest(t, receivePart{"photo", "a.png", big}))
	if err == nil {
		t.Fatal("a body over BORGO_MAX_BODY was received")
	}
	rec := httptest.NewRecorder()
	BindError(rec, err)
	if rec.Code != 413 {
		t.Errorf("BindError answered %d: %v", rec.Code, err)
	}
	if names := dirEntries(t, dir); len(names) != 0 {
		t.Errorf("left behind: %v", names)
	}
	// within it: taken
	got, err := u.Receive(httptest.NewRecorder(), receiveRequest(t, receivePart{"photo", "a.png", pngUpload}))
	if err != nil || len(got.Files["photo"]) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
}
