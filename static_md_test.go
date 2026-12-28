package borgo

import "testing"

// Markdown among the public files is text a browser shows and a program
// reads, whatever the machine's own table says of .md, and worth compressing
func TestMarkdownIsText(t *testing.T) {
	if got := assetType("/docs/deploy.md"); got != "text/markdown; charset=utf-8" {
		t.Errorf("type %q", got)
	}
	if !isCompressiblePath("/docs/deploy.md") {
		t.Error("not compressed")
	}
}
