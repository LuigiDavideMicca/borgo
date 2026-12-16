package api

import "testing"

func TestGoMinorDropsThePatch(t *testing.T) {
	for in, want := range map[string]string{"go1.27.5": "go1.27", "go1.28": "go1.28", "devel go1.29-abc": "devel go1.29-abc", "": ""} {
		if got := goMinor(in); got != want {
			t.Errorf("goMinor(%q) = %q, want %q", in, got, want)
		}
	}
}
