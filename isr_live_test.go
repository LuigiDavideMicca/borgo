package borgo

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// a render service with one page that has live parts: what its shared render
// is framed with, and how it answers for the parts
type liveService struct {
	html  string
	frame string
	nonce string
	// what the shared render says of itself
	cacheControl string
	answer       func(w http.ResponseWriter, r *http.Request, line func(string))
	shared       atomic.Int32
	asked        atomic.Int32
	whole        atomic.Int32
	gone         chan struct{}
	lastAsk      atomic.Pointer[map[string]json.RawMessage]
}

const liveHTML = "<html><p>first é</p>FALLBACK-A<p>between</p>FALLBACK-B<p>end</p>TAIL</html>"

func liveFrame(html string, marks ...string) string {
	var parts []string
	for n, m := range marks {
		at := strings.Index(html, m)
		parts = append(parts, fmt.Sprintf(`{"at":%d,"to":%d,"ask":{"name":"part%d"}}`, at, at+len(m), n))
	}
	return fmt.Sprintf(`{"build":"b1","guarded":false,"parts":[%s],"tail":%d,"page":{"bound":false}}`, strings.Join(parts, ","), strings.Index(html, "TAIL"))
}

func (s *liveService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set(bootHeader, "1")
	if r.URL.Path == routesPath {
		io.WriteString(w, `{"boot":1,"routes":[{"pattern":"/","seconds":60,"tags":["t"]}]}`)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-store")
	switch {
	case r.Header.Get(sharedRenderHeader) == "1":
		s.shared.Add(1)
		if s.nonce != "" {
			w.Header().Set("Content-Security-Policy", "script-src 'nonce-"+s.nonce+"'")
		}
		if s.cacheControl != "" {
			w.Header().Set("Cache-Control", s.cacheControl)
		}
		if s.frame != "" {
			w.Header().Set(liveHeader, strconv.Itoa(len(s.frame)))
		}
		io.WriteString(w, s.frame+s.html)
	case r.Header.Get(liveHeader) != "":
		s.asked.Add(1)
		var ask map[string]json.RawMessage
		json.NewDecoder(r.Body).Decode(&ask)
		s.lastAsk.Store(&ask)
		s.answer(w, r, func(line string) {
			io.WriteString(w, line+"\n")
			http.NewResponseController(w).Flush()
		})
	default:
		s.whole.Add(1)
		w.Header().Set(liveHeader, "1")
		io.WriteString(w, "<html>whole for "+r.Header.Get("Cookie")+"</html>")
	}
}

func letIn(w http.ResponseWriter, line func(string)) {
	w.Header().Set(liveHeader, "1")
	line(`["v"]`)
}

func liveFront(t *testing.T, s *liveService) (*isr, *httptest.Server, func()) {
	t.Helper()
	renderer := httptest.NewServer(s)
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	pages := newIsr(nil, nil, func(string) {})
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll, isr: pages}, u, testInternalKey, 3*time.Second))
	t.Cleanup(front.Close)
	return pages, front, renderer.Close
}

func fetchLive(t *testing.T, base string, headers ...string) (*http.Response, string) {
	t.Helper()
	req, _ := http.NewRequest("GET", base+"/", nil)
	req.Header.Set("Accept-Encoding", "identity")
	for n := 0; n+1 < len(headers); n += 2 {
		req.Header.Set(headers[n], headers[n+1])
	}
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{DisableCompression: true, DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("%v after %q", err, body)
	}
	if res.Header.Get("Content-Encoding") == "gzip" {
		zr, err := gzip.NewReader(bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if body, err = io.ReadAll(zr); err != nil {
			t.Fatalf("the gzip is not whole: %v", err)
		}
	}
	return res, string(body)
}

func bothParts(w http.ResponseWriter, r *http.Request, line func(string)) {
	letIn(w, line)
	line(`["p",1,"<b>two ` + r.Header.Get("Cookie") + `</b>"]`)
	line(`["p",0,"<b>one</b>"]`)
}

func TestLivePiecesAreThePageWhereverItIsCut(t *testing.T) {
	const nonce, fresh = "0123456789abcdef0123456789abcdef", "ffffffffffffffffffffffffffffffff"
	page := `<script nonce="` + nonce + `">a()</script>` + strings.Repeat("<p>é words</p>", 12) + `<script nonce="` + nonce + `">b()</script>end`
	for cut := 0; cut <= len(page); cut++ {
		for _, coded := range []bool{true, false} {
			w := httptest.NewRecorder()
			out := &liveOut{w: w, gzip: coded, old: nonce, fresh: fresh}
			out.begin()
			// (a cut inside a nonce is not one the frame can make, and only leaves it unminted)
			out.piece(deflatePiece([]byte(page[:cut]), nonce))
			out.made.WriteString("[made]")
			if cut%3 == 0 {
				out.flush()
			}
			out.piece(deflatePiece([]byte(page[cut:]), nonce))
			out.end()
			got := w.Body.Bytes()
			if coded {
				zr, err := gzip.NewReader(bytes.NewReader(got))
				if err != nil {
					t.Fatalf("cut %d: %v", cut, err)
				}
				if got, err = io.ReadAll(zr); err != nil {
					t.Fatalf("cut %d: %v", cut, err)
				}
			}
			want := strings.ReplaceAll(page[:cut], nonce, fresh) + "[made]" + strings.ReplaceAll(page[cut:], nonce, fresh)
			if string(got) != want {
				t.Fatalf("cut %d, gzip %v:\n%s\n%s", cut, coded, got, want)
			}
		}
	}
}

func TestLiveFramesThatDoNotFitAreNotKept(t *testing.T) {
	for name, frame := range map[string]string{
		"not json":       `{"parts":`,
		"no parts":       `{"parts":[],"tail":3}`,
		"backwards":      `{"parts":[{"at":5,"to":2,"ask":{}}],"tail":9}`,
		"over another":   `{"parts":[{"at":1,"to":6,"ask":{}},{"at":4,"to":8,"ask":{}}],"tail":9}`,
		"below zero":     `{"parts":[{"at":-1,"to":2,"ask":{}}],"tail":9}`,
		"past the end":   `{"parts":[{"at":1,"to":2,"ask":{}}],"tail":9999}`,
		"tail too early": `{"parts":[{"at":1,"to":5,"ask":{}}],"tail":2}`,
		"nothing asked":  `{"parts":[{"at":1,"to":2}],"tail":9}`,
	} {
		// (a slice out of its page would be a panic, contained as any of a render's: it is refused before)
		if _, err := readLive([]byte(frame), len(liveHTML)); err == nil {
			t.Errorf("%s: taken for a frame", name)
		}
		s := &liveService{html: liveHTML, frame: frame, answer: bothParts}
		_, front, _ := liveFront(t, s)
		for range 2 {
			if res, body := fetchLive(t, front.URL, "Cookie", "a=1"); body != "<html>whole for a=1</html>" || res.Header.Get(cacheStateHeader) != "bypass" {
				t.Errorf("%s: %q %q", name, res.Header.Get(cacheStateHeader), body)
			}
		}
	}
}

func TestLivePartsStandInTheirPlaces(t *testing.T) {
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B"), answer: bothParts}
	_, front, _ := liveFront(t, s)
	for n, who := range []string{"a=1", "b=2", "a=1"} {
		for _, coding := range []string{"identity", "gzip"} {
			res, body := fetchLive(t, front.URL, "Cookie", who, "Accept-Encoding", coding, liveHeader, "1")
			if want := "<html><p>first é</p><b>one</b><p>between</p><b>two " + who + "</b><p>end</p>TAIL</html>"; body != want {
				t.Fatalf("visit %d: %q", n, body)
			}
			if res.Header.Get("Cache-Control") != "private, no-store" || res.Header.Get(liveHeader) != "" || res.Header.Get("Content-Encoding") != map[string]string{"gzip": "gzip"}[coding] {
				t.Fatalf("visit %d: %v", n, res.Header)
			}
		}
	}
	if s.shared.Load() != 1 || s.asked.Load() != 6 {
		t.Fatalf("%d shared renders, %d questions", s.shared.Load(), s.asked.Load())
	}
}

func TestOnlyTheFrontSaysThatPartsAreAskedFor(t *testing.T) {
	s := &liveService{html: liveHTML, answer: bothParts}
	_, front, _ := liveFront(t, s)
	req, _ := http.NewRequest("GET", front.URL+"/of-its-own", nil)
	req.Header.Set(liveHeader, "1")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if s.asked.Load() != 0 || s.whole.Load() != 1 {
		t.Errorf("a visitor's word was taken for the front's: %d questions, %d pages", s.asked.Load(), s.whole.Load())
	}
	if res.Header.Get(liveHeader) != "" {
		t.Error("what the two processes say to each other reached a visitor")
	}
}

func TestLivePartsArePrivateWhateverThePageSays(t *testing.T) {
	s := &liveService{html: liveHTML, cacheControl: "public, max-age=600", frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B"), answer: bothParts}
	_, front, _ := liveFront(t, s)
	for range 2 {
		res, body := fetchLive(t, front.URL)
		if got := res.Header.Values("Cache-Control"); !strings.Contains(body, "<b>one</b>") || len(got) != 1 || got[0] != "private, no-store" {
			t.Errorf("%v %q", got, body)
		}
	}
}

func TestLivePartsNeverReachASharedCache(t *testing.T) {
	for _, live := range []bool{true, false} {
		s := &liveService{html: liveHTML, answer: bothParts}
		if live {
			s.frame = liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")
		}
		renderer := httptest.NewServer(s)
		u, _ := url.Parse(renderer.URL)
		front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{cdn: true, trusted: trustAll, isr: newIsr(nil, nil, func(string) {})}, u, testInternalKey, time.Second))
		for range 2 {
			res, _ := fetchLive(t, front.URL)
			shared := false
			for name, values := range res.Header {
				shared = shared || strings.Contains(name, "Cache-Control") && strings.Contains(strings.Join(values, ","), "s-maxage") || strings.Contains(name, "Cache-Tag")
			}
			// (the page without a live part is: the cdn is on in this test)
			if shared == live {
				t.Errorf("live %v: %v", live, res.Header)
			}
		}
		front.Close()
		renderer.Close()
	}
}

func TestALatePartComesAtTheEndUnderThisAnswersNonce(t *testing.T) {
	nonce := strings.Repeat("ab", 16)
	html := strings.Replace(liveHTML, "TAIL", `TAIL<script nonce="`+nonce+`"></script>`, 1)
	release := make(chan struct{})
	s := &liveService{html: html, nonce: nonce, frame: liveFrame(html, "FALLBACK-A", "FALLBACK-B")}
	s.answer = func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		line(`["p",1,"<b>two</b>"]`)
		<-release
		line(`["p",0,"<b>one</b>"]`)
		line(`["z","NEW TAIL"]`)
	}
	_, front, _ := liveFront(t, s)
	time.AfterFunc(500*time.Millisecond, func() { close(release) })
	res, body := fetchLive(t, front.URL)
	csp := res.Header.Get("Content-Security-Policy")
	if strings.Contains(body+csp, nonce) {
		t.Fatalf("the nonce of the render left: %s %s", csp, body)
	}
	fresh := strings.TrimSuffix(strings.TrimPrefix(csp, "script-src 'nonce-"), "'")
	head, late, _ := strings.Cut(body, "<p>end</p>")
	if !strings.Contains(head, "-->FALLBACK-A<!--/bl:") || !strings.Contains(head, "<b>two</b>") {
		t.Fatalf("in place: %s", head)
	}
	if !strings.HasPrefix(late, `<template><b>one</b></template><script nonce="`+fresh+`">`) || !strings.HasSuffix(late, "</script>NEW TAIL") {
		t.Fatalf("late: %s", late)
	}
	var ask string
	json.Unmarshal((*s.lastAsk.Load())["nonce"], &ask)
	if ask != fresh {
		t.Errorf("the parts were asked with the nonce %q, the page has %q", ask, fresh)
	}
}

func TestALineThatIsNoneOfItsPartsEndsTheAnswer(t *testing.T) {
	for _, line := range []string{`["p",2,"x"]`, `["p",-1,"x"]`, `["x",9]`, `["b",-1]`, `["p",1.5,"x"]`, `["p","0","x"]`, `["p",0]`, `["p",0,1]`, `["q"]`, `[]`, `{}`, `x`, `["z"]`} {
		a := &liveAsk{events: make(chan liveEvent, 3), seen: make([]bool, 2)}
		a.lines([]byte(line + "\n" + `["p",0,"after"]` + "\n"))
		if !a.broken || len(a.events) != 0 {
			t.Errorf("%s: broken %v, %d parts taken", line, a.broken, len(a.events))
		}
	}
}

func TestAPartThatDoesNotComeLeavesItsFallback(t *testing.T) {
	plain := "<html><p>first é</p>FALLBACK-A<p>between</p>%s<p>end</p>TAIL</html>"
	for name, one := range map[string]struct {
		answer func(w http.ResponseWriter, r *http.Request, line func(string))
		second string
	}{
		"failed": {func(w http.ResponseWriter, _ *http.Request, line func(string)) {
			letIn(w, line)
			line(`["x",0]`)
			line(`["p",1,"two"]`)
		}, "two"},
		"cut short": {func(w http.ResponseWriter, _ *http.Request, line func(string)) {
			letIn(w, line)
			line(`["p",1,"two"]`)
			io.WriteString(w, `["p",0,"on`)
		}, "two"},
		"not a number": {func(w http.ResponseWriter, _ *http.Request, line func(string)) {
			letIn(w, line)
			line(`["p",7,"<b>x</b>"]`)
		}, "FALLBACK-B"},
		"below zero": {func(w http.ResponseWriter, _ *http.Request, line func(string)) {
			letIn(w, line)
			line(`["p",-1,"<b>x</b>"]`)
		}, "FALLBACK-B"},
		"twice": {func(w http.ResponseWriter, _ *http.Request, line func(string)) {
			letIn(w, line)
			line(`["p",1,"two"]`)
			line(`["p",1,"three"]`)
		}, "two"},
		"an error": {func(w http.ResponseWriter, _ *http.Request, _ func(string)) { http.Error(w, "SECRET", 500) }, "FALLBACK-B"},
		"a redirect": {func(w http.ResponseWriter, _ *http.Request, _ func(string)) {
			w.Header().Set("Location", "/x")
			w.Header().Set("Set-Cookie", "x=1")
			w.WriteHeader(302)
		}, "FALLBACK-B"},
		"not a copy": {func(w http.ResponseWriter, _ *http.Request, _ func(string)) {
			io.WriteString(w, `["p",0,"<b>x</b>"]`+"\n")
		}, "FALLBACK-B"},
	} {
		s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B"), answer: one.answer}
		_, front, _ := liveFront(t, s)
		for range 2 {
			res, body := fetchLive(t, front.URL)
			if want := fmt.Sprintf(plain, one.second); res.StatusCode != 200 || body != want || res.Header.Get("Set-Cookie") != "" {
				t.Errorf("%s: %d %q", name, res.StatusCode, body)
			}
		}
	}
}

// a refusal that takes longer than the page waits for its parts in place: they were late by then
var lateMarks = regexp.MustCompile(`<!--/?bl:[^>]*-->`)

func TestLivePartsWithTheRenderServiceDown(t *testing.T) {
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B"), answer: bothParts}
	_, front, down := liveFront(t, s)
	fetchLive(t, front.URL)
	down()
	failed := liveCounts.failed.Load()
	if res, body := fetchLive(t, front.URL, "Accept-Encoding", "gzip"); res.StatusCode != 200 || lateMarks.ReplaceAllString(body, "") != liveHTML {
		t.Fatalf("%d %q", res.StatusCode, body)
	}
	if liveCounts.failed.Load() != failed+2 {
		t.Errorf("%d counted", liveCounts.failed.Load()-failed)
	}
}

func TestACopyOfAnotherBuildIsDropped(t *testing.T) {
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")}
	s.answer = func(w http.ResponseWriter, _ *http.Request, _ func(string)) {
		w.Header().Set(liveHeader, "no")
		w.WriteHeader(http.StatusConflict)
	}
	pages, front, _ := liveFront(t, s)
	if _, body := fetchLive(t, front.URL); body != liveHTML {
		t.Fatalf("%q", body)
	}
	if n := cachedPages(pages); n != 0 {
		t.Errorf("%d copies are kept", n)
	}
}

func TestAPartThatNeedsItsPageEndsTheCopy(t *testing.T) {
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")}
	s.answer = func(w http.ResponseWriter, _ *http.Request, line func(string)) { letIn(w, line); line(`["b",0]`) }
	_, front, _ := liveFront(t, s)
	fetchLive(t, front.URL)
	if _, body := fetchLive(t, front.URL, "Cookie", "a=1"); body != "<html>whole for a=1</html>" {
		t.Fatalf("%q", body)
	}
	if s.shared.Load() != 1 {
		t.Errorf("rendered %d times for everybody", s.shared.Load())
	}
}

func TestAVisitorWhoLeavesEndsTheQuestion(t *testing.T) {
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B"), gone: make(chan struct{})}
	s.answer = func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		<-r.Context().Done()
		close(s.gone)
	}
	_, front, _ := liveFront(t, s)
	ctx, leave := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", front.URL+"/", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	leave()
	res.Body.Close()
	select {
	case <-s.gone:
	case <-time.After(2 * time.Second):
		t.Fatal("the render service is still drawing for a visitor who left")
	}
}

func TestAPartSlowerThanTheRenderLimitLeavesItsFallback(t *testing.T) {
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")}
	s.answer = func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		line(`["p",1,"two"]`)
		<-r.Context().Done()
	}
	pages, front, _ := liveFront(t, s)
	pages.partsWait = 400 * time.Millisecond
	began := time.Now()
	_, body := fetchLive(t, front.URL)
	if !strings.Contains(body, "FALLBACK-A") || !strings.Contains(body, "<p>between</p>two<p>end</p>TAIL</html>") || time.Since(began) > 2*time.Second {
		t.Fatalf("after %v: %q", time.Since(began), body)
	}
}

func TestHeadAsksForNoPart(t *testing.T) {
	s := &liveService{html: liveHTML, frame: liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B"), answer: bothParts}
	_, front, _ := liveFront(t, s)
	fetchLive(t, front.URL)
	res, err := http.Head(front.URL + "/")
	if err != nil || res.StatusCode != 200 || res.Header.Get(cacheStateHeader) != "hit" || s.asked.Load() != 1 {
		t.Fatalf("%v %v, asked %d times", err, res, s.asked.Load())
	}
}

func TestALivePageComesBackFromDiskWithItsFrame(t *testing.T) {
	dir := t.TempDir()
	frame := liveFrame(liveHTML, "FALLBACK-A", "FALLBACK-B")
	render, count := countingRenderer(func(*http.Request) (int, http.Header, string) {
		return 200, http.Header{"Content-Type": {"text/html"}, liveHeader: {strconv.Itoa(len(frame))}}, frame + liveHTML
	})
	policy := &isrPolicy{manual: true, pattern: "/"}
	first := newIsr(render, &isrPersist{dir: dir, buildID: "one"}, func(string) {})
	first.parts = func(w http.ResponseWriter, r *http.Request) {}
	serve(t, first, policy, "/")
	waitForPairs(t, dir, 2)
	again := newIsr(render, &isrPersist{dir: dir, buildID: "one"}, func(string) {})
	again.parts = func(w http.ResponseWriter, r *http.Request) {
		letIn(w, func(line string) { io.WriteString(w, line+"\n") })
		io.WriteString(w, `["p",0,"one"]`+"\n")
	}
	w, _ := serve(t, again, policy, "/")
	if got := w.Body.String(); *count != 1 || got != strings.Replace(liveHTML, "FALLBACK-A", "one", 1) {
		t.Fatalf("%d renders: %q", *count, got)
	}
}
