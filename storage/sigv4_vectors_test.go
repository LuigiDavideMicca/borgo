package storage

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// The Authorization header every Put, Get, Stat and Delete carries is
// AWS's own Signature Version 4: checked here byte for byte against the
// examples AWS publishes for it in "Signature Calculations for the
// Authorization Header: Transferring Payload in a Single Chunk" (Amazon S3
// API Reference) - the example credentials, the bucket examplebucket in
// us-east-1, at 20130524T000000Z. A run against a MinIO says a bucket took
// the signature; these say it is the one AWS computes.
//
// The fourth example of that page, a PUT, signs a Date and an
// x-amz-storage-class header that this client never sends, so it cannot
// be reproduced here; the three that sign only what this client signs are.
func TestTheAuthorizationHeaderIsAWSsPublishedExample(t *testing.T) {
	s, err := NewS3(S3Config{
		Endpoint: "https://s3.amazonaws.com", Bucket: "examplebucket",
		AccessKeyID: "AKIAIOSFODNN7EXAMPLE", SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
	})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC)
	const scope = "Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request"
	for _, c := range []struct {
		name, target, rangeHeader, signed, signature string
	}{
		{
			name:        "GET Object, with a range",
			target:      s.objectURL("test.txt").String(),
			rangeHeader: "bytes=0-9",
			signed:      "host;range;x-amz-content-sha256;x-amz-date",
			signature:   "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
		},
		{
			name:      "GET Bucket Lifecycle, a query of one key with no value",
			target:    s.bucketURL().String() + "?lifecycle",
			signed:    "host;x-amz-content-sha256;x-amz-date",
			signature: "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
		},
		{
			name:      "GET Bucket (List Objects), a query of two keys",
			target:    s.bucketURL().String() + "?max-keys=2&prefix=J",
			signed:    "host;x-amz-content-sha256;x-amz-date",
			signature: "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
		},
	} {
		req, err := http.NewRequest(http.MethodGet, c.target, nil)
		if err != nil {
			t.Fatal(err)
		}
		if c.rangeHeader != "" {
			req.Header.Set("Range", c.rangeHeader)
		}
		s.sign(req, emptyHash, at)
		want := "AWS4-HMAC-SHA256 " + scope + ", SignedHeaders=" + c.signed + ", Signature=" + c.signature
		if got := req.Header.Get("Authorization"); got != want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, want)
		}
		if req.Header.Get("X-Amz-Date") != "20130524T000000Z" || req.Header.Get("X-Amz-Content-Sha256") != emptyHash {
			t.Errorf("%s: the signed headers are not on the request: %v", c.name, req.Header)
		}
		if req.Host != "examplebucket.s3.amazonaws.com" {
			t.Errorf("%s: signed for the host %q", c.name, req.Host)
		}
	}
}

// A bucket that answers with a redirect is a misconfigured one, or one
// somebody has put in the way: the request is not carried there, with its
// signature and its body, whatever the redirect says.
func TestARedirectFromTheBucketIsNotFollowed(t *testing.T) {
	var elsewhere atomic.Int64
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		elsewhere.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer other.Close()
	bucket := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+r.URL.Path, http.StatusTemporaryRedirect)
	}))
	defer bucket.Close()
	s, err := NewS3(S3Config{
		Endpoint: bucket.URL, Bucket: "files", PathStyle: true,
		AccessKeyID: "AKIAIOSFODNN7EXAMPLE", SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := s.Put(ctx, "a.txt", strings.NewReader("hello"), 5, PutOptions{ContentType: "text/plain"}); err == nil {
		t.Error("a Put answered with a redirect succeeded")
	}
	if _, err := s.Stat(ctx, "a.txt"); err == nil {
		t.Error("a Stat answered with a redirect succeeded")
	}
	if o, err := s.Open(ctx, "a.txt"); err == nil {
		buf := make([]byte, 8)
		if _, err := o.Read(buf); err == nil {
			t.Error("a read answered with a redirect succeeded")
		}
		o.Close()
	}
	s.Delete(ctx, "a.txt")
	if n := elsewhere.Load(); n != 0 {
		t.Errorf("the redirect was followed %d times", n)
	}
}
