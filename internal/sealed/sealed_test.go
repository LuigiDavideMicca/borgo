package sealed

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

func TestWhatIsSealedOpensForWhoItWasSealedFor(t *testing.T) {
	now, before := strings.Repeat("n", 32), []string{}
	Secrets = func() (string, []string) { return now, before }
	tenant.Set(true)
	t.Cleanup(func() { tenant.Set(false) })
	at := func(id string) context.Context { return tenant.With(context.Background(), &tenant.T{ID: id}) }
	t0 := time.Now()
	v, err := Seal(at("a"), "sign-in", "x", t0.Add(time.Minute), "idp", "app")
	if err != nil {
		t.Fatal(err)
	}
	open := func(ctx context.Context, purpose, v string, when time.Time, of ...string) bool {
		var got string
		return Open(ctx, purpose, v, &got, when, of...) && got == "x"
	}
	if !open(at("a"), "sign-in", v, t0, "idp", "app") {
		t.Fatal("not opened by its own")
	}
	body, tag, _ := strings.Cut(v, ".")
	for name, ok := range map[string]bool{
		"another tenant":     open(at("b"), "sign-in", v, t0, "idp", "app"),
		"no tenant":          open(context.Background(), "sign-in", v, t0, "idp", "app"),
		"another purpose":    open(at("a"), "sign-out", v, t0, "idp", "app"),
		"another provider":   open(at("a"), "sign-in", v, t0, "idp2", "app"),
		"parts moved over":   open(at("a"), "sign-in", v, t0, "idpa", "pp"),
		"one part less":      open(at("a"), "sign-in", v, t0, "idp"),
		"past its time":      open(at("a"), "sign-in", v, t0.Add(time.Minute), "idp", "app"),
		"no signature":       open(at("a"), "sign-in", body, t0, "idp", "app"),
		"an empty signature": open(at("a"), "sign-in", body+".", t0, "idp", "app"),
		"another's body":     open(at("a"), "sign-in", body+"A."+tag, t0, "idp", "app"),
		"nothing":            open(at("a"), "sign-in", "", t0, "idp", "app"),
	} {
		if ok {
			t.Error("opened with " + name)
		}
	}
	if _, err := Seal(context.Background(), "sign-in", "x", t0); err == nil {
		t.Error("sealed for no tenant")
	}
	before, now = []string{now}, strings.Repeat("m", 32)
	if !open(at("a"), "sign-in", v, t0, "idp", "app") {
		t.Error("the secret before this one no longer opens")
	}
	now = ""
	if _, err := Seal(at("a"), "sign-in", "x", t0); err == nil || open(at("a"), "sign-in", v, t0, "idp", "app") {
		t.Error("worked with no secret")
	}
}
