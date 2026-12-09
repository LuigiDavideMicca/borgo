package borgo

import (
	"io"
	"net/http"
	"strings"
)

// renderHeadLimit is the most request head the render service reads: bun's
// server refuses a head - request line, headers and the blank line - over
// 16 KiB. The public port reads up to Go's 1 MiB, which /api/* handlers keep,
// so a page request with a head between the two crossed the hop to be
// refused there - and bun answers 431 and closes while the transport is
// still writing, so past some 40 KiB the write failed instead, and the
// visitor read "the page service is unavailable", a 503 with Retry-After, and
// the log a line per request saying the render service did not answer: one
// client with a fat cookie or a long query could write an outage into the
// log at will (found by the 1.4 stability soak).
const renderHeadLimit = 16 << 10

// renderHeadSlack is what the transport writes that the request does not
// hold: a Content-Length or Transfer-Encoding line, and the slack of the
// spelling of names Go canonicalises.
const renderHeadSlack = 128

// headLimited refuses on the front, with the status bun would have given, a
// request whose head the render service would not read.
type headLimited struct{ next http.RoundTripper }

func (t headLimited) RoundTrip(r *http.Request) (*http.Response, error) {
	if requestHeadSize(r)+renderHeadSlack <= renderHeadLimit {
		return t.next.RoundTrip(r)
	}
	// a RoundTripper closes the body it was handed, on every path
	if r.Body != nil {
		r.Body.Close()
	}
	const body = "request header fields too large\n"
	h := http.Header{}
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	return &http.Response{
		Status:        "431 Request Header Fields Too Large",
		StatusCode:    http.StatusRequestHeaderFieldsTooLarge,
		Proto:         "HTTP/1.1",
		ProtoMajor:    1,
		ProtoMinor:    1,
		Header:        h,
		Body:          io.NopCloser(strings.NewReader(body)),
		ContentLength: int64(len(body)),
		Request:       r,
	}, nil
}

// requestHeadSize is the head of r as an HTTP/1.1 client writes it: the
// request line, Host, every header, and the blank line.
func requestHeadSize(r *http.Request) int {
	host := r.Host
	if host == "" && r.URL != nil {
		host = r.URL.Host
	}
	uri := "/"
	if r.URL != nil {
		uri = r.URL.RequestURI()
	}
	n := len(r.Method) + 1 + len(uri) + len(" HTTP/1.1\r\n") + len("Host: \r\n") + len(host) + len("\r\n")
	for name, values := range r.Header {
		for _, v := range values {
			n += len(name) + len(": ") + len(v) + len("\r\n")
		}
	}
	return n
}
