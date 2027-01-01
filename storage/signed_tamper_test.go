package storage

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

// An address SignedURL made answers for the file it was made for, until it
// was made to, with the headers it was made with - and for nothing else. The
// bucket is the judge: every change to the address is refused by it.
func TestASignedAddressChangedIsRefusedByTheBucket(t *testing.T) {
	s := testS3(t)
	ctx := context.Background()
	for key, body := range map[string]string{"signed/mine.txt": "mine", "signed/other.txt": "another's"} {
		if _, err := s.Put(ctx, key, strings.NewReader(body), int64(len(body)), PutOptions{ContentType: "text/plain"}); err != nil {
			t.Fatal(err)
		}
		defer s.Delete(ctx, key)
	}
	addr, err := s.SignedURL(ctx, "signed/mine.txt", time.Minute, SignOptions{ContentType: "text/plain", Disposition: `attachment; filename="mine.txt"`})
	if err != nil {
		t.Fatal(err)
	}
	get := func(method, address string) (int, string, http.Header) {
		req, _ := http.NewRequest(method, address, nil)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return res.StatusCode, string(body), res.Header
	}
	if code, body, h := get("GET", addr); code != 200 || body != "mine" || !strings.HasPrefix(h.Get("Content-Disposition"), "attachment") {
		t.Fatalf("the address as made: %d %q %q", code, body, h.Get("Content-Disposition"))
	}
	u, _ := url.Parse(addr)
	with := func(change func(q url.Values, u *url.URL)) string {
		c := *u
		q := c.Query()
		change(q, &c)
		c.RawQuery = q.Encode()
		return c.String()
	}
	flip := func(sig string) string {
		last := sig[len(sig)-1]
		if last == '0' {
			return sig[:len(sig)-1] + "1"
		}
		return sig[:len(sig)-1] + "0"
	}
	for name, changed := range map[string]string{
		"another key":    with(func(_ url.Values, c *url.URL) { c.Path = strings.Replace(c.Path, "mine.txt", "other.txt", 1) }),
		"a folder above": with(func(_ url.Values, c *url.URL) { c.Path = strings.Replace(c.Path, "signed/mine.txt", "signed", 1) }),
		"a longer life":  with(func(q url.Values, _ *url.URL) { q.Set("X-Amz-Expires", "604800") }),
		"a later date": with(func(q url.Values, _ *url.URL) {
			q.Set("X-Amz-Date", time.Now().UTC().Add(time.Hour).Format("20060102T150405Z"))
		}),
		"a changed signature":    with(func(q url.Values, _ *url.URL) { q.Set("X-Amz-Signature", flip(q.Get("X-Amz-Signature"))) }),
		"no signature":           with(func(q url.Values, _ *url.URL) { q.Del("X-Amz-Signature") }),
		"another type":           with(func(q url.Values, _ *url.URL) { q.Set("response-content-type", "text/html") }),
		"shown, not downloaded":  with(func(q url.Values, _ *url.URL) { q.Set("response-content-disposition", "inline") }),
		"no disposition":         with(func(q url.Values, _ *url.URL) { q.Del("response-content-disposition") }),
		"a type added by a name": with(func(q url.Values, _ *url.URL) { q.Set("response-cache-control", "public, max-age=999999") }),
		"another access key": with(func(q url.Values, _ *url.URL) {
			q.Set("X-Amz-Credential", "someone"+q.Get("X-Amz-Credential")[strings.Index(q.Get("X-Amz-Credential"), "/"):])
		}),
	} {
		if code, body, _ := get("GET", changed); code == 200 || strings.Contains(body, "mine") && !strings.Contains(body, "<Error>") || strings.Contains(body, "another's") {
			t.Errorf("%s: answered %d %q", name, code, body)
		}
	}
	// made for a GET: it is no address to write or delete through
	for _, method := range []string{"PUT", "DELETE", "POST"} {
		if code, _, _ := get(method, addr); code < 400 {
			t.Errorf("%s through a signed GET: %d", method, code)
		}
	}
	if code, body, _ := get("GET", addr); code != 200 || body != "mine" {
		t.Errorf("the file after all that: %d %q", code, body)
	}
	// and it ends: five seconds, then nothing. Not one: the date it is signed
	// with has no fractions, and the one second could be over already
	brief, err := s.SignedURL(ctx, "signed/mine.txt", 5*time.Second, SignOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if code, _, _ := get("GET", brief); code != 200 {
		t.Fatalf("an address of five seconds, at once: %d", code)
	}
	time.Sleep(6500 * time.Millisecond)
	if code, body, _ := get("GET", brief); code == 200 {
		t.Errorf("an address of five seconds, after them: %d %q", code, body)
	}
}
