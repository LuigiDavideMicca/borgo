package borgo

import "testing"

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

// it ends, and does not panic, on anything
func FuzzScanHTMLTags(f *testing.F) {
	for _, seed := range []string{"", "<", "<a", "<a b", "<a b=", `<a b="`, "<script>", "<!--", "<a b=c>d</a>", `<script nonce='x'>y</SCRIPT >`} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, html string) {
		scanHTMLTags(html, func(htmlTag) bool { return true })
		nonceValues(html)
	})
}
