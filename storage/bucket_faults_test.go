package storage

import (
	"bufio"
	"compress/gzip"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func fakeBucket(t *testing.T, address string) *S3 {
	t.Helper()
	s, err := NewS3(S3Config{Endpoint: address, Bucket: "bucket", PathStyle: true, AccessKeyID: "id", SecretAccessKey: "secret", SpoolDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s.client = &http.Client{Transport: &http.Transport{}}
	return s
}

// a bucket closes a connection it finds idle whenever it likes, and a request
// may be on its way as it does: every request a store makes can be sent again
func TestARequestOnAConnectionTheBucketClosedIsSentAgain(t *testing.T) {
	// more than a socket holds: the connection goes while the bytes are being
	// written, which net/http does not send again by itself
	large := strings.Repeat("0123456789abcdef", 1<<18)
	want := map[string]string{"put": "the bytes", "put of unknown size": "the bytes", "large put": large, "large put of unknown size": large}
	for name, act := range map[string]func(*S3) error{
		"large put": func(s *S3) error {
			_, err := s.Put(context.Background(), "k", strings.NewReader(large), int64(len(large)), PutOptions{})
			return err
		},
		"large put of unknown size": func(s *S3) error {
			_, err := s.Put(context.Background(), "k", io.MultiReader(strings.NewReader(large)), -1, PutOptions{})
			return err
		},
		"put": func(s *S3) error {
			_, err := s.Put(context.Background(), "k", strings.NewReader("the bytes"), 9, PutOptions{})
			return err
		},
		"put of unknown size": func(s *S3) error {
			_, err := s.Put(context.Background(), "k", io.MultiReader(strings.NewReader("the bytes")), -1, PutOptions{})
			return err
		},
		"put of nothing": func(s *S3) error {
			_, err := s.Put(context.Background(), "k", strings.NewReader(""), 0, PutOptions{})
			return err
		},
		"delete": func(s *S3) error { return s.Delete(context.Background(), "k") },
	} {
		t.Run(name, func(t *testing.T) {
			ln, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer ln.Close()
			var conns atomic.Int32
			var stored atomic.Value
			go func() {
				for {
					c, err := ln.Accept()
					if err != nil {
						return
					}
					first := conns.Add(1) == 1
					go func() {
						defer c.Close()
						br := bufio.NewReader(c)
						for {
							r, err := http.ReadRequest(br)
							if err != nil {
								return
							}
							if first && r.Method != http.MethodHead {
								return // closed as the request came
							}
							body, _ := io.ReadAll(r.Body)
							if r.Method == http.MethodPut {
								stored.Store(string(body))
							}
							io.WriteString(c, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
						}
					}()
				}
			}()
			s := fakeBucket(t, "http://"+ln.Addr().String())
			if err := s.Check(context.Background()); err != nil {
				t.Fatal(err)
			}
			if err := act(s); err != nil {
				t.Fatalf("not sent again: %v", err)
			}
			if w, ok := want[name]; ok {
				if got, _ := stored.Load().(string); got != w {
					t.Errorf("the bucket was given %d bytes of the %d", len(got), len(w))
				}
			}
		})
	}
}

// a file kept with a Content-Encoding is read as it is kept: unpacked on the
// way it is more bytes than its Size, and was cut there
func TestAFileKeptCompressedIsReadAsItIs(t *testing.T) {
	var packed strings.Builder
	zw := gzip.NewWriter(&packed)
	io.WriteString(zw, strings.Repeat("a line of a log\n", 400))
	zw.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"one"`)
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.Itoa(packed.Len()))
		http.ServeContent(w, r, "", time.Unix(1e9, 0), strings.NewReader(packed.String()))
	}))
	defer srv.Close()
	obj, err := fakeBucket(t, srv.URL).Open(context.Background(), "k")
	if err != nil {
		t.Fatal(err)
	}
	defer obj.Close()
	got, err := io.ReadAll(obj)
	if err != nil || string(got) != packed.String() {
		t.Errorf("read %d bytes of the %d kept, %v", len(got), packed.Len(), err)
	}
}
