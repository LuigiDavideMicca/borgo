package borgo

import (
	"crypto/sha256"
	"encoding/base64"
	"strings"
	"testing"
)

func TestScanHTMLTagsReadsWhatTheBrowserReads(t *testing.T) {
	html := `<!-- <script nonce="c">x</script> --><p title='a>b' NONCE = v data-x=y>` +
		`<script>if (a<b) document.write("<script nonce=z>")</script><textarea><b nonce=q></textarea><i nonce>`
	var got []string
	scanHTMLTags(html, func(tag htmlTag) bool {
		for _, a := range tag.attrs {
			if a.name == "nonce" {
				got = append(got, tag.name+"="+a.value)
			}
		}
		return true
	})
	want := []string{"p=v", "i="}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Errorf("got %q, want %q", got, want)
	}
	values, bare := nonceValues(html)
	if len(values) != 2 || !bare {
		t.Errorf("%q %v", values, bare)
	}
}

// the tokenizer's own corners, each read as a browser reads it
func TestScanHTMLTagsFollowsTheTokenizer(t *testing.T) {
	names := func(html string) (string, bool) {
		var out []string
		ok := scanHTMLTags(html, func(tag htmlTag) bool {
			out = append(out, tag.name+":"+tag.text)
			return true
		})
		return strings.Join(out, " "), ok
	}
	for _, c := range []struct{ html, want string }{
		// a comment that closes at once, and one closed by --!>
		{`<!--><b>`, "b:"},
		{`<!---><b>`, "b:"},
		{`<!-- x --!><b>`, "b:"},
		// bogus comments, to the first '>'
		{`<!doctype html><b>`, "b:"},
		{`<?xml x?><b>`, "b:"},
		{`<![CDATA[<i>]]><b>`, "b:"},
		{`</3 <i>><b>`, "b:"},
		// a script's text ends at </script and a space, a slash or '>' only
		{`<script>a</scriptx>b</script>`, "script:a</scriptx>b"},
		{`<script>a</SCRIPT/>`, "script:a"},
		// ascii case alone: İ is no letter to the tokenizer, so <İframe> is
		// text and no raw-text iframe, and ſ folds to nothing a browser knows
		{"<İframe><b>", "b:"},
		{"<aİframe><b>", "aİframe: b:"},
		{"<script>a</ſcript>b</script>", "script:a</ſcript>b"},
		// noscript is raw text where scripts run
		{`<noscript><i nonce=x></noscript><b>`, "noscript:<i nonce=x> b:"},
		// an end tag's quoted attribute does not end it early
		{`</p title=">"><b>`, "b:"},
	} {
		got, ok := names(c.html)
		if got != c.want || !ok {
			t.Errorf("%q: got %q (understood %v), want %q", c.html, got, ok, c.want)
		}
	}
	for _, html := range []string{`<svg><script>x</script></svg>`, `<math><mi>x</mi></math>`, `<script>a<!--<script>b</script>c</script>`} {
		if _, ok := names(html); ok {
			t.Errorf("%q: understood", html)
		}
	}
}

const adversaryNonce = "Nq7Zk3render"

var legitScript = `<script nonce="` + adversaryNonce + `">ok()</script>`

func hashOf(text string) string {
	sum := sha256.Sum256([]byte(text))
	return "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
}

// edgeSafe is the property the cdn's csp rests on: either the page is not
// shared at the edge, or every hash allowed is the hash of the one script
// the render nonced itself
func edgeSafe(t *testing.T, body string) {
	t.Helper()
	page := &cachedPage{nonce: adversaryNonce, body: []byte(body)}
	hashes, ok := page.scriptHashes("")
	if !ok || hashes == "" {
		return
	}
	for _, h := range strings.Fields(hashes) {
		if h != hashOf("ok()") {
			t.Errorf("%q: allows %s, which the render did not nonce", body, h)
		}
	}
}

func TestNoInjectedScriptIsHashed(t *testing.T) {
	for _, injected := range []string{
		`<script/nonce=x>evil()</script>`,
		"<script\nnonce=x>evil()</script>",
		`<script nonce=&#x78;>evil()</script>`,
		`<script nonce="&#78;q7Zk3render">evil()</script>`,
		"<script nonce=\"x\x00\">evil()</script>",
		"<scr\x00ipt nonce=x>evil()</script>",
		`<scrIpt nonce=x>evil()</scrIpt>`,
		`<svg><script nonce=x>evil()</script></svg>`,
		`<svg><script>evil()</script></svg>`,
		`<noscript><script nonce=x>evil()</script></noscript>`,
		`<template><script nonce=x>evil()</script></template>`,
		`<math><script nonce=x>evil()</script></math>`,
		`<![CDATA[<script nonce=x>evil()</script>]]>`,
		`<!-- x --!><script nonce=x>evil()</script>`,
		`<!--><script nonce=x>evil()</script>`,
		`<!---><script nonce=x>evil()</script>`,
		`<script nonce=x>a="</scriptx>";evil()</script>`,
		`<script>a="<!--<script>";evil()</script>`,
		`<script nonce="x">`,
		`<textarea>`,
		`<p title="`,
	} {
		edgeSafe(t, legitScript+injected)
		edgeSafe(t, injected+legitScript)
		edgeSafe(t, injected+legitScript+injected)
	}
}

// a src a browser reads as another host is not this one's
func TestASrcThatIsAnotherHostIsNotOwn(t *testing.T) {
	for _, src := range []string{`/\evil.example/x.js`, "/\t/evil.example/x.js", "//evil.example/x.js", "https://evil.example/x.js"} {
		page := &cachedPage{nonce: adversaryNonce, body: []byte(`<script nonce="` + adversaryNonce + `" src="` + src + `"></script>`)}
		if _, ok := page.scriptHashes(""); ok {
			t.Errorf("%q: read as this host's", src)
		}
	}
	page := &cachedPage{nonce: adversaryNonce, body: []byte(`<script nonce="` + adversaryNonce + `" src="/assets/client.js"></script>`)}
	if _, ok := page.scriptHashes(""); !ok {
		t.Error("the app's own entry refused")
	}
}

// it ends, does not panic, and never hashes a script the render did not
// nonce, whatever is put before or after the one it did
func FuzzScanHTMLTags(f *testing.F) {
	for _, seed := range []string{
		"", "<", "<a", "<a b", "<a b=", `<a b="`, "<script>", "<!--", "<a b=c>d</a>", `<script nonce='x'>y</SCRIPT >`,
		`<svg><script>evil()</script>`, `<!--><script nonce=x>evil()</script>`, `<script>a</scriptx>evil()</script>`,
		`<noscript><script>evil()</script></noscript>`, `<![CDATA[<script>]]>evil()</script>`,
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, html string) {
		scanHTMLTags(html, func(htmlTag) bool { return true })
		nonceValues(html)
		// the adversary does not know the nonce: it is minted per render
		if strings.Contains(html, adversaryNonce) {
			return
		}
		edgeSafe(t, legitScript+html)
		edgeSafe(t, html+legitScript)
	})
}
