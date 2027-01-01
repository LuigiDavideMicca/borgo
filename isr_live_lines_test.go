package borgo

import (
	"bufio"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// The answer to a navigation towards a kept page with live parts: the copy's
// lines, a line for each part, and the last one, which counts them.

const linesCopy = `["borgo",1,"abcdefgh","0123456789abcdef","index.tsx",{"tpl":"x"}]` + "\n" +
	`["d","abcdefgh","t1",[0,"é"]]` + "\n" +
	`["n","abcdefgh",["f",["w",1,"wait one"],"between",["w",2,"wait two"]]]` + "\n"

func linesFrame(guarded bool) string {
	page := strings.Index(linesCopy, `["n",`)
	return fmt.Sprintf(`{"build":"b1","guarded":%v,"parts":[{"at":%d,"to":%d,"number":1,"ask":{"name":"one"}},{"at":%d,"to":%d,"number":2,"ask":{"name":"two"}}],"tail":%d,"page":{"lines":{}},"lines":{"token":"abcdefgh","count":3}}`,
		guarded, page, page, len(linesCopy), len(linesCopy), len(linesCopy))
}

// a service whose page is asked for by a navigation alone
type linesService struct {
	liveService
}

func (s *linesService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == routesPath {
		w.Header().Set(bootHeader, "1")
		fmt.Fprintf(w, `{"boot":1,"navigation":true,"routes":[{"pattern":"/","seconds":60,"tags":["t"],"guarded":%v}]}`, s.guarded)
		return
	}
	s.liveService.ServeHTTP(&linesWriter{ResponseWriter: w}, r)
}

// what the service says is a document is an answer here
type linesWriter struct{ http.ResponseWriter }

func (w *linesWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *linesWriter) Write(p []byte) (int, error) {
	if w.Header().Get("Content-Type") == "text/html; charset=utf-8" {
		w.Header().Set("Content-Type", navigationType)
	}
	return w.ResponseWriter.Write(p)
}

func linesFront(t *testing.T, guarded bool, answer func(w http.ResponseWriter, r *http.Request, line func(string))) (*linesService, *isr, string, func()) {
	t.Helper()
	s := &linesService{liveService{html: linesCopy, frame: linesFrame(guarded), guarded: guarded, answer: answer}}
	renderer := httptest.NewServer(s)
	t.Cleanup(renderer.Close)
	pages, front, down := frontOf(t, renderer, testRenderWait)
	return s, pages, front.URL, down
}

func navLines(t *testing.T, base string, headers ...string) (*http.Response, []string) {
	t.Helper()
	res, body := fetchLiveAt(t, base+"/?__borgo=nav&__borgo_build=0123456789abcdef", append([]string{navigationHeader, "1"}, headers...)...)
	if strings.HasPrefix(body, "<html>whole") {
		return res, []string{body}
	}
	lines := strings.Split(body, "\n")
	if lines[len(lines)-1] != "" {
		t.Fatalf("the last line has no end: %q", body)
	}
	return res, lines[:len(lines)-1]
}

// navLinesAsTheyCome is navLines that hands each line over as soon as the
// browser has it
func navLinesAsTheyCome(t *testing.T, base string, came func(line string), headers ...string) (*http.Response, []string) {
	t.Helper()
	req, _ := http.NewRequest("GET", base+"/?__borgo=nav&__borgo_build=0123456789abcdef", nil)
	req.Header.Set(navigationHeader, "1")
	for n := 0; n+1 < len(headers); n += 2 {
		req.Header.Set(headers[n], headers[n+1])
	}
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{DisableCompression: true, DisableKeepAlives: true}}
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body := io.Reader(res.Body)
	if res.Header.Get("Content-Encoding") == "gzip" {
		if body, err = gzip.NewReader(res.Body); err != nil {
			t.Fatal(err)
		}
	}
	var lines []string
	for in := bufio.NewReader(body); ; {
		line, err := in.ReadString('\n')
		if err == io.EOF && line == "" {
			return res, lines
		}
		if err != nil {
			t.Fatalf("%v after %q and %q", err, lines, line)
		}
		line = strings.TrimSuffix(line, "\n")
		lines = append(lines, line)
		came(line)
	}
}

func partLine(n int, said string) string { return fmt.Sprintf(`["w","abcdefgh",%d,%q]`, n, said) }

// (a part may bring a template of its own)
func partOf(n int, said string) string {
	text, _ := json.Marshal(fmt.Sprintf(`["d","abcdefgh","p%d",[0]]`, n) + "\n" + partLine(n+1, said) + "\n")
	return fmt.Sprintf(`["p",%d,%s]`, n, text)
}

func wantLines(t *testing.T, got []string, rest ...string) {
	t.Helper()
	want := append(strings.Split(strings.TrimSuffix(linesCopy, "\n"), "\n"), rest...)
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestAnAnswerIsTheCopyThenItsPartsThenTheirCount(t *testing.T) {
	// a second and not a tenth: the first part, sent twenty milliseconds after
	// the word, is to be there in time on any machine
	partsWait(t, time.Second)
	// the second part is sent when the browser has read the first: after the
	// page, whatever the clock says
	read := make(chan struct{}, 1)
	s, _, base, _ := linesFront(t, false, func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		time.Sleep(20 * time.Millisecond)
		line(partOf(1, "two "+r.Header.Get("Cookie")))
		select {
		case <-read:
		case <-r.Context().Done():
		}
		line(partOf(0, "one"))
		line(`["z",""]`)
	})
	for _, coding := range []string{"identity", "gzip"} {
		for _, who := range []string{"ada", "bob"} {
			with, after := liveCounts.inPlace.Load(), liveCounts.late.Load()
			res, got := navLinesAsTheyCome(t, base, func(line string) {
				if line == partLine(2, "two "+who) {
					read <- struct{}{}
				}
			}, "Cookie", who, "Accept-Encoding", coding)
			// (the page waits a moment, and what is ready is drawn with it)
			if with, after = liveCounts.inPlace.Load()-with, liveCounts.late.Load()-after; with != 1 || after != 1 {
				t.Fatalf("%d parts came with the page, %d after it", with, after)
			}
			wantLines(t, got, `["d","abcdefgh","p1",[0]]`, partLine(2, "two "+who), `["d","abcdefgh","p0",[0]]`, partLine(1, "one"), `["z","abcdefgh",7]`)
			h := res.Header
			if res.StatusCode != 200 || h.Get("Cache-Control") != "private, no-store" || h.Get("Content-Type") != navigationType || h.Get(liveHeader) != "" || (h.Get("Content-Encoding") == "gzip") != (coding == "gzip") {
				t.Fatalf("%d %v", res.StatusCode, h)
			}
		}
	}
	if s.shared.Load() != 1 || s.whole.Load() != 0 {
		t.Fatalf("%d shared, %d whole", s.shared.Load(), s.whole.Load())
	}
}

func TestAPartOfAnAnswerThatDoesNotComeLeavesItsFallback(t *testing.T) {
	for name, answer := range map[string]func(w http.ResponseWriter, r *http.Request, line func(string)){
		"it failed": func(w http.ResponseWriter, r *http.Request, line func(string)) {
			letIn(w, line)
			line(partOf(1, "two"))
			line(`["x",0]`)
		},
		"it was cut": func(w http.ResponseWriter, r *http.Request, line func(string)) {
			letIn(w, line)
			line(partOf(1, "two"))
		},
		"it is no line": func(w http.ResponseWriter, r *http.Request, line func(string)) {
			letIn(w, line)
			line(partOf(1, "two"))
			line(`["p",0,"[\"w\""]`)
		},
		"it hangs": func(w http.ResponseWriter, r *http.Request, line func(string)) {
			letIn(w, line)
			line(partOf(1, "two"))
			<-r.Context().Done()
		},
	} {
		t.Run(name, func(t *testing.T) {
			_, pages, base, _ := linesFront(t, false, answer)
			pages.partsWait = 400 * time.Millisecond
			_, got := navLines(t, base)
			wantLines(t, got, `["d","abcdefgh","p1",[0]]`, partLine(2, "two"), `["x","abcdefgh",1,""]`, `["z","abcdefgh",6]`)
		})
	}
	// nobody draws them: the page as it is kept
	_, _, base, down := linesFront(t, false, func(w http.ResponseWriter, r *http.Request, line func(string)) {
		letIn(w, line)
		line(partOf(0, "one"))
		line(partOf(1, "two"))
	})
	navLines(t, base)
	down()
	_, got := navLines(t, base)
	wantLines(t, got, `["x","abcdefgh",1,""]`, `["x","abcdefgh",2,""]`, `["z","abcdefgh",5]`)
}

func TestAnAnswerWhoseCopyIsOfNoUseHasTheDocumentLoaded(t *testing.T) {
	for _, late := range []time.Duration{0, 250 * time.Millisecond} {
		s, _, base, _ := linesFront(t, false, func(w http.ResponseWriter, r *http.Request, line func(string)) {
			letIn(w, line)
			line(partOf(1, "two"))
			time.Sleep(late)
			line(`["b",0]`)
		})
		_, got := navLines(t, base)
		if last := got[len(got)-1]; last != `["load","abcdefgh","error"]` {
			t.Fatalf("after %v: %q", late, got)
		}
		// and the page is drawn whole meanwhile
		if _, got = navLines(t, base, "Cookie", "ada"); s.whole.Load() != 1 || !strings.Contains(got[0], "whole for ada") {
			t.Fatalf("%d drawn whole: %q", s.whole.Load(), got)
		}
	}
	s, _, base, _ := linesFront(t, false, func(w http.ResponseWriter, r *http.Request, line func(string)) {
		w.Header().Set(liveHeader, "old")
		w.WriteHeader(http.StatusConflict)
	})
	_, got := navLines(t, base)
	if last := got[len(got)-1]; last != `["load","abcdefgh","build"]` {
		t.Fatalf("%q", got)
	}
	if navLines(t, base); s.shared.Load() != 2 {
		t.Fatalf("the copy of another build was kept: %d shared renders", s.shared.Load())
	}
}

func TestNotALineOfTheCopyBeforeTheVerdict(t *testing.T) {
	_, _, base, _ := linesFront(t, true, func(w http.ResponseWriter, r *http.Request, line func(string)) {
		time.Sleep(300 * time.Millisecond)
		if r.Header.Get("Cookie") == "ada" {
			letIn(w, line)
			line(partOf(0, "one"))
			line(partOf(1, "two"))
			return
		}
		w.Header().Set("Content-Type", navigationType)
		io.WriteString(w, `["borgo",1,"zzzzzzzz","","",{}]`+"\n"+`["go","zzzzzzzz","/login"]`+"\n")
	})
	const path, asks = "/?__borgo=nav&__borgo_build=0123456789abcdef", "X-Borgo-Nav: 1\r\n"
	all, first := socketOf(t, base, path, asks+"Cookie: ada\r\n")
	if first < 280*time.Millisecond || !strings.Contains(all, "between") || !strings.Contains(all, `["z","abcdefgh",7]`) {
		t.Fatalf("after %v: %s", first, all)
	}
	for _, method := range []string{"", "Cookie: bob\r\n"} {
		all, _ := socketOf(t, base, path, asks+method)
		noneOfTheCopy(t, method, all)
		if strings.Contains(all, "abcdefgh") || !strings.Contains(all, `["go","zzzzzzzz","/login"]`) {
			t.Fatal(all)
		}
	}
	// a copy that says it has no guard, of a page that has one
	s, _, base, _ := linesFront(t, true, func(w http.ResponseWriter, r *http.Request, line func(string)) { t.Error("asked for its parts") })
	s.frame = linesFrame(false)
	if navLines(t, base); s.whole.Load() != 1 {
		t.Fatal("it was not drawn for who asks")
	}
}

func TestAFrameThatNamesNoPlaceIsNotKept(t *testing.T) {
	s, _, base, _ := linesFront(t, false, func(w http.ResponseWriter, r *http.Request, line func(string)) { t.Error("asked for its parts") })
	s.frame = strings.Replace(linesFrame(false), `"number":2,`, "", 1)
	navLines(t, base)
	if _, got := navLines(t, base); s.whole.Load() != 2 {
		t.Fatalf("%d drawn whole: %q", s.whole.Load(), got)
	}
}

func TestAnAnswerComesBackFromDiskWithItsFrame(t *testing.T) {
	live, err := readLive([]byte(linesFrame(false)), len(linesCopy))
	if err != nil || live.Lines == nil || live.Lines.Token != "abcdefgh" || live.Lines.Count != 3 || live.Parts[1].Number != 2 {
		t.Fatalf("%v %+v", err, live)
	}
	if string(live.raw) != linesFrame(false) {
		t.Fatal("the frame is not written as it was read")
	}
}
