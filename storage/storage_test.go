package storage

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

// One suite for every store: what the app relies on is the same whether the
// files are on this disk or in a bucket.
//
// The bucket half runs when a bucket is named for it, as a MinIO in docker -
// Chainguard's image of it, since minio/minio is no longer published; it
// runs as a user that is not root, hence /tmp:
//
//	docker run -d --rm -p 127.0.0.1:9100:9000 -e MINIO_ROOT_USER=borgo -e MINIO_ROOT_PASSWORD=borgo-secret-key cgr.dev/chainguard/minio server /tmp/data
//	BORGO_TEST_S3_ENDPOINT=http://127.0.0.1:9100 BORGO_TEST_S3_ACCESS_KEY=borgo BORGO_TEST_S3_SECRET_KEY=borgo-secret-key go test ./storage
//
// The bucket (BORGO_TEST_S3_BUCKET, borgo-test by default) is made if it is
// not there.
func TestDisk(t *testing.T) {
	suite(t, Disk{Dir: t.TempDir()})
}

func testS3(t *testing.T) *S3 {
	t.Helper()
	endpoint := os.Getenv("BORGO_TEST_S3_ENDPOINT")
	if endpoint == "" {
		if os.Getenv("BORGO_TEST_S3_REQUIRED") != "" {
			t.Fatal("BORGO_TEST_S3_REQUIRED is set and BORGO_TEST_S3_ENDPOINT is not")
		}
		t.Skip("no bucket to test against: BORGO_TEST_S3_ENDPOINT is not set")
	}
	bucket := os.Getenv("BORGO_TEST_S3_BUCKET")
	if bucket == "" {
		bucket = "borgo-test"
	}
	s, err := NewS3(S3Config{
		Endpoint: endpoint, Bucket: bucket,
		AccessKeyID: os.Getenv("BORGO_TEST_S3_ACCESS_KEY"), SecretAccessKey: os.Getenv("BORGO_TEST_S3_SECRET_KEY"),
		Prefix: "test-" + randomHex(4), PathStyle: true, SpoolDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Check(context.Background()); err != nil {
		// a fresh MinIO has no bucket: make it, signed like everything else
		req, _ := http.NewRequest(http.MethodPut, s.bucketURL().String(), nil)
		res, perr := s.do(req, emptyHash)
		if perr != nil {
			t.Fatal(perr)
		}
		drain(res)
		if err := s.Check(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

func TestS3(t *testing.T) {
	s := testS3(t)
	if s.Public(context.Background()) {
		t.Error("the test bucket lists its contents to anybody")
	}
	suite(t, s)

	ctx := context.Background()
	t.Run("a signed address reads the file until it expires", func(t *testing.T) {
		key := "signed/" + randomHex(16)
		if _, err := s.Put(ctx, key, strings.NewReader("<script>x</script>"), -1, PutOptions{ContentType: "text/html"}); err != nil {
			t.Fatal(err)
		}
		defer s.Delete(ctx, key)
		addr, err := s.SignedURL(ctx, key, time.Minute, SignOptions{ContentType: "text/plain", Disposition: `attachment; filename="x.txt"`})
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(addr, s.secretKey) {
			t.Fatal("the address carries the secret")
		}
		res, err := http.Get(addr)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != 200 || string(body) != "<script>x</script>" {
			t.Fatalf("signed GET: %d %q", res.StatusCode, body)
		}
		if got := res.Header.Get("Content-Type"); got != "text/plain" {
			t.Errorf("Content-Type %q, the address asked for text/plain", got)
		}
		if got := res.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "attachment") {
			t.Errorf("Content-Disposition %q", got)
		}
		// tampered: another key under the same signature
		u, _ := url.Parse(addr)
		u.Path = strings.Replace(u.Path, key, "signed/"+randomHex(16), 1)
		u.RawPath = ""
		if res, err := http.Get(u.String()); err == nil {
			res.Body.Close()
			if res.StatusCode != http.StatusForbidden {
				t.Errorf("another key under the signature answered %d", res.StatusCode)
			}
		}
		// expired: signed an hour ago for a minute
		old := *s
		old.now = func() time.Time { return time.Now().Add(-time.Hour) }
		stale, _ := old.SignedURL(ctx, key, time.Minute, SignOptions{})
		if res, err := http.Get(stale); err == nil {
			res.Body.Close()
			if res.StatusCode != http.StatusForbidden {
				t.Errorf("an expired address answered %d", res.StatusCode)
			}
		}
	})

	// a wrong secret is refused by the bucket, and the refusal does not carry
	// the secret, or the signature, into the error
	t.Run("a wrong secret writes nothing and leaks nothing", func(t *testing.T) {
		wrong := *s
		wrong.secretKey = "not-the-secret-not-the-secret-xx"
		_, err := wrong.Put(ctx, randomHex(16), strings.NewReader("x"), 1, PutOptions{})
		if err == nil {
			t.Fatal("a wrong secret wrote a file")
		}
		if strings.Contains(err.Error(), wrong.secretKey) || strings.Contains(err.Error(), "Signature=") {
			t.Errorf("the error carries a secret: %v", err)
		}
		if err := wrong.Check(ctx); err == nil {
			t.Error("a wrong secret passed the check")
		}
	})
}

func suite(t *testing.T, s Store) {
	ctx := context.Background()

	t.Run("a file goes in and comes out whole", func(t *testing.T) {
		for _, key := range []string{randomHex(16), "avatars/" + randomHex(16), "a/b/c/" + randomHex(16) + ".png"} {
			body := bytes.Repeat([]byte("borgo "), 3000)
			info, err := s.Put(ctx, key, bytes.NewReader(body), int64(len(body)), PutOptions{ContentType: "text/plain; charset=utf-8"})
			if err != nil {
				t.Fatalf("put %s: %v", key, err)
			}
			if info.Key != key || info.Size != int64(len(body)) || info.ETag == "" {
				t.Errorf("put said %+v", info)
			}
			obj, err := s.Open(ctx, key)
			if err != nil {
				t.Fatal(err)
			}
			got, err := io.ReadAll(obj)
			obj.Close()
			if err != nil || !bytes.Equal(got, body) {
				t.Fatalf("read back %d bytes, %v", len(got), err)
			}
			st, err := s.Stat(ctx, key)
			if err != nil {
				t.Fatal(err)
			}
			if st.Size != int64(len(body)) || !strings.HasPrefix(st.ContentType, "text/plain") || st.ModTime.IsZero() {
				t.Errorf("stat %+v", st)
			}
			if err := s.Delete(ctx, key); err != nil {
				t.Fatal(err)
			}
			if _, err := s.Open(ctx, key); !errors.Is(err, ErrNotFound) {
				t.Errorf("open after delete: %v", err)
			}
			if _, err := s.Stat(ctx, key); !errors.Is(err, ErrNotFound) {
				t.Errorf("stat after delete: %v", err)
			}
			// gone twice is not an error
			if err := s.Delete(ctx, key); err != nil {
				t.Errorf("a second delete: %v", err)
			}
		}
	})

	t.Run("a body of unknown size streams in, bounded", func(t *testing.T) {
		key := randomHex(16)
		body := bytes.Repeat([]byte{7}, 1<<20+3)
		// a reader that is not a seeker and hands out a byte at a time
		r := iotest.OneByteReader(bytes.NewReader(body[:200<<10]))
		info, err := s.Put(ctx, key, io.MultiReader(r, bytes.NewReader(body[200<<10:])), -1, PutOptions{Max: int64(len(body))})
		if err != nil {
			t.Fatal(err)
		}
		if info.Size != int64(len(body)) {
			t.Errorf("size %d", info.Size)
		}
		s.Delete(ctx, key)

		// one byte over: refused, and nothing is there
		_, err = s.Put(ctx, key, io.MultiReader(bytes.NewReader(body)), -1, PutOptions{Max: int64(len(body) - 1)})
		if !errors.Is(err, ErrTooLarge) {
			t.Fatalf("over the limit: %v", err)
		}
		if _, err := s.Stat(ctx, key); !errors.Is(err, ErrNotFound) {
			t.Errorf("a refused put left a file: %v", err)
		}
		// a size that says too much is refused before a byte is read
		_, err = s.Put(ctx, key, iotest.ErrReader(errors.New("read")), 100, PutOptions{Max: 10})
		if !errors.Is(err, ErrTooLarge) {
			t.Errorf("declared over the limit: %v", err)
		}
		// a body shorter or longer than it said is refused
		if _, err := s.Put(ctx, key, strings.NewReader("short"), 10, PutOptions{}); err == nil {
			t.Error("a short body was kept")
		}
		if _, err := s.Put(ctx, key, strings.NewReader("longer than five"), 5, PutOptions{}); err == nil {
			t.Error("a long body was kept")
		}
		if _, err := s.Stat(ctx, key); !errors.Is(err, ErrNotFound) {
			t.Errorf("a refused put left a file: %v", err)
		}
	})

	t.Run("a write that fails leaves the old file", func(t *testing.T) {
		key := randomHex(16)
		if _, err := s.Put(ctx, key, strings.NewReader("first"), 5, PutOptions{}); err != nil {
			t.Fatal(err)
		}
		defer s.Delete(ctx, key)
		_, err := s.Put(ctx, key, io.MultiReader(strings.NewReader("sec"), iotest.ErrReader(errors.New("the client went away"))), -1, PutOptions{})
		if err == nil {
			t.Fatal("a failed body was kept")
		}
		obj, err := s.Open(ctx, key)
		if err != nil {
			t.Fatal(err)
		}
		got, _ := io.ReadAll(obj)
		obj.Close()
		if string(got) != "first" {
			t.Errorf("after a failed put the file reads %q", got)
		}
	})

	t.Run("a cancelled context stops the write", func(t *testing.T) {
		cctx, cancel := context.WithCancel(ctx)
		cancel()
		key := randomHex(16)
		if _, err := s.Put(cctx, key, strings.NewReader("x"), -1, PutOptions{}); err == nil {
			t.Error("a cancelled put wrote")
		}
		if _, err := s.Stat(ctx, key); !errors.Is(err, ErrNotFound) {
			t.Errorf("a cancelled put left a file: %v", err)
		}
	})

	t.Run("seeks read the bytes asked for", func(t *testing.T) {
		key := randomHex(16)
		body := []byte("0123456789abcdefghij")
		if _, err := s.Put(ctx, key, bytes.NewReader(body), int64(len(body)), PutOptions{}); err != nil {
			t.Fatal(err)
		}
		defer s.Delete(ctx, key)
		obj, err := s.Open(ctx, key)
		if err != nil {
			t.Fatal(err)
		}
		defer obj.Close()
		buf := make([]byte, 4)
		obj.Seek(10, io.SeekStart)
		io.ReadFull(obj, buf)
		if string(buf) != "abcd" {
			t.Errorf("at 10: %q", buf)
		}
		obj.Seek(-3, io.SeekEnd)
		rest, _ := io.ReadAll(obj)
		if string(rest) != "hij" {
			t.Errorf("the last three: %q", rest)
		}
		if obj.Info().Size != int64(len(body)) {
			t.Errorf("info %+v", obj.Info())
		}
	})

	t.Run("no key outside the rules is read or written", func(t *testing.T) {
		for _, key := range badKeys {
			if _, err := s.Put(ctx, key, strings.NewReader("x"), 1, PutOptions{}); !errors.Is(err, ErrInvalidKey) {
				t.Errorf("put %q: %v", key, err)
			}
			if _, err := s.Open(ctx, key); !errors.Is(err, ErrInvalidKey) {
				t.Errorf("open %q: %v", key, err)
			}
			if _, err := s.Stat(ctx, key); !errors.Is(err, ErrInvalidKey) {
				t.Errorf("stat %q: %v", key, err)
			}
			if err := s.Delete(ctx, key); !errors.Is(err, ErrInvalidKey) {
				t.Errorf("delete %q: %v", key, err)
			}
		}
	})
}

var badKeys = []string{
	"", "/abs", "a//b", "a/", "../x", "a/../b", "./a", ".hidden", "a/.part-1", "x.", "a b", `a\b`,
	"a%2fb", "a:b", "con", "NUL.txt", "a/com1", "lpt9.log", "\x00", "é", strings.Repeat("a", 256),
	strings.Repeat("a/", 17) + "a", strings.Repeat("a", 1025),
}

func TestValidKey(t *testing.T) {
	for _, key := range badKeys {
		if ValidKey(key) {
			t.Errorf("%q is accepted", key)
		}
	}
	for _, key := range []string{"a", "0f3a", "avatars/0f3a.png", "A-b_c.d", "com", "com10", "console", "a/b/c/d", strings.Repeat("a", 255)} {
		if !ValidKey(key) {
			t.Errorf("%q is refused", key)
		}
	}
}

// a link inside the directory that leads out of it is never followed
func TestDiskRefusesLinksOut(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symbolic links need a privilege on windows")
	}
	outside := t.TempDir()
	os.WriteFile(filepath.Join(outside, "secret"), []byte("secret"), 0o600)
	dir := t.TempDir()
	d := Disk{Dir: dir}
	ctx := context.Background()
	// a link where a file would be
	os.Symlink(filepath.Join(outside, "secret"), filepath.Join(dir, "link"))
	if _, err := d.Open(ctx, "link"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a link to a file outside: %v", err)
	}
	// a link where a folder would be
	os.Symlink(outside, filepath.Join(dir, "folder"))
	if _, err := d.Open(ctx, "folder/secret"); err == nil {
		t.Error("a file through a folder link outside was opened")
	}
	if _, err := d.Put(ctx, "folder/planted", strings.NewReader("x"), 1, PutOptions{}); err == nil {
		t.Error("a put through a folder link outside wrote")
	}
	if _, err := os.Stat(filepath.Join(outside, "planted")); err == nil {
		t.Error("a file was planted outside the directory")
	}
	if err := d.Delete(ctx, "folder/secret"); err == nil {
		if _, err := os.Stat(filepath.Join(outside, "secret")); err != nil {
			t.Error("a delete through a folder link removed a file outside")
		}
	}
}

func TestDiskFilesArePrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no unix modes")
	}
	dir := filepath.Join(t.TempDir(), "files")
	d := Disk{Dir: dir}
	if _, err := d.Put(context.Background(), "a/b", strings.NewReader("x"), 1, PutOptions{}); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{dir, filepath.Join(dir, "a")} {
		if st, _ := os.Stat(p); st.Mode().Perm() != 0o700 {
			t.Errorf("%s is %v", p, st.Mode().Perm())
		}
	}
	if st, _ := os.Stat(filepath.Join(dir, "a", "b")); st.Mode().Perm() != 0o600 {
		t.Errorf("the file is %v", st.Mode().Perm())
	}
}

func TestNewS3RefusesWhatIsWrong(t *testing.T) {
	good := S3Config{Endpoint: "https://s3.example.com", Bucket: "files", AccessKeyID: "a", SecretAccessKey: "s"}
	for name, change := range map[string]func(*S3Config){
		"no endpoint":           func(c *S3Config) { c.Endpoint = "" },
		"no secret":             func(c *S3Config) { c.SecretAccessKey = "" },
		"endpoint with a path":  func(c *S3Config) { c.Endpoint = "https://s3.example.com/files" },
		"endpoint with a user":  func(c *S3Config) { c.Endpoint = "https://me@s3.example.com" },
		"endpoint not http":     func(c *S3Config) { c.Endpoint = "ftp://s3.example.com" },
		"bucket in upper case":  func(c *S3Config) { c.Bucket = "Files" },
		"bucket with dots, tls": func(c *S3Config) { c.Bucket = "my.files" },
		"prefix climbing":       func(c *S3Config) { c.Prefix = "a/../b" },
		"prefix with a space":   func(c *S3Config) { c.Prefix = "a b" },
	} {
		c := good
		change(&c)
		if _, err := NewS3(c); err == nil {
			t.Errorf("%s: accepted", name)
		} else if strings.Contains(err.Error(), "s3cr3t") {
			t.Errorf("%s: the error names the secret", name)
		}
	}
	if _, err := NewS3(good); err != nil {
		t.Fatal(err)
	}
}

func TestFromEnv(t *testing.T) {
	for _, name := range []string{"BORGO_STORAGE", "BORGO_STORAGE_DIR", "BORGO_S3_ENDPOINT", "BORGO_S3_BUCKET", "BORGO_S3_ACCESS_KEY_ID", "BORGO_S3_SECRET_ACCESS_KEY", "BORGO_S3_PATH_STYLE"} {
		t.Setenv(name, "")
	}
	if _, err := FromEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_STORAGE_DIR") {
		t.Errorf("disk without a directory: %v", err)
	}
	t.Setenv("BORGO_STORAGE_DIR", t.TempDir())
	if s, err := FromEnv(); err != nil {
		t.Fatal(err)
	} else if _, ok := s.(Disk); !ok {
		t.Errorf("%T", s)
	}
	t.Setenv("BORGO_STORAGE", "s3")
	if _, err := FromEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_S3_ENDPOINT") || !strings.Contains(err.Error(), "BORGO_S3_SECRET_ACCESS_KEY") {
		t.Errorf("s3 half set: %v", err)
	}
	t.Setenv("BORGO_S3_ENDPOINT", "http://127.0.0.1:9000")
	t.Setenv("BORGO_S3_BUCKET", "files")
	t.Setenv("BORGO_S3_ACCESS_KEY_ID", "a")
	t.Setenv("BORGO_S3_SECRET_ACCESS_KEY", "s")
	t.Setenv("BORGO_S3_PATH_STYLE", "maybe")
	if _, err := FromEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_S3_PATH_STYLE") {
		t.Errorf("a path style that is no boolean: %v", err)
	}
	t.Setenv("BORGO_S3_PATH_STYLE", "true")
	if s, err := FromEnv(); err != nil {
		t.Fatal(err)
	} else if _, ok := s.(Signer); !ok {
		t.Errorf("an s3 store signs no address")
	}
	t.Setenv("BORGO_STORAGE", "ftp")
	if _, err := FromEnv(); err == nil {
		t.Error("an unknown kind was accepted")
	}
}

// a browser leaves a scheme's own port out of Host, which is signed: an
// Endpoint that spells it signs for the host without it
func TestSignedURLLeavesOutTheSchemesOwnPort(t *testing.T) {
	signed := func(endpoint string) string {
		s, err := NewS3(S3Config{Endpoint: endpoint, Bucket: "files", AccessKeyID: "id", SecretAccessKey: "s", PathStyle: true})
		if err != nil {
			t.Fatal(err)
		}
		s.now = func() time.Time { return time.Unix(1766000000, 0) }
		addr, err := s.SignedURL(context.Background(), "a.txt", time.Minute, SignOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return addr
	}
	for spelled, plain := range map[string]string{
		"https://s3.example.com:443": "https://s3.example.com",
		"http://s3.example.com:80":   "http://s3.example.com",
		"https://[2001:db8::1]:443":  "https://[2001:db8::1]",
	} {
		if a, b := signed(spelled), signed(plain); a != b {
			t.Errorf("%s: %s, and %s without the port", spelled, a, b)
		}
	}
	for _, own := range []string{"http://127.0.0.1:9000", "https://s3.example.com:8443", "https://s3.example.com:80", "http://s3.example.com:443"} {
		if !strings.HasPrefix(signed(own), own+"/") {
			t.Errorf("%s: %s", own, signed(own))
		}
	}
}

// a signed address is the documented AWS example, byte for byte: the
// signature of "examplebucket/test.txt" at 20130524T000000Z for a day
func TestSignedURLMatchesAWS(t *testing.T) {
	s, err := NewS3(S3Config{
		Endpoint: "https://s3.amazonaws.com", Bucket: "examplebucket",
		AccessKeyID: "AKIAIOSFODNN7EXAMPLE", SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
	})
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC) }
	addr, err := s.SignedURL(context.Background(), "test.txt", 86400*time.Second, SignOptions{})
	if err != nil {
		t.Fatal(err)
	}
	const want = "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
	if !strings.Contains(addr, "X-Amz-Signature="+want) {
		t.Errorf("signature of the AWS example: %s", addr)
	}
	if _, err := s.SignedURL(context.Background(), "test.txt", 8*24*time.Hour, SignOptions{}); err == nil {
		t.Error("a ttl past seven days was signed")
	}
	if _, err := s.SignedURL(context.Background(), "test.txt", time.Hour, SignOptions{Disposition: "attachment\r\nX: y"}); err == nil {
		t.Error("a line break was signed into an answer header")
	}
}

func TestDiskIsNoSigner(t *testing.T) {
	var s Store = Disk{Dir: t.TempDir()}
	if _, ok := s.(Signer); ok {
		t.Error("a directory says it can sign an address")
	}
}
