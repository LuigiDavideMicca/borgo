package borgo_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/account"
	"github.com/LuigiDavideMicca/borgo/internal/tenant"
	"github.com/LuigiDavideMicca/borgo/mail"
	"github.com/LuigiDavideMicca/borgo/passkey"
	"github.com/LuigiDavideMicca/borgo/storage"
	"github.com/LuigiDavideMicca/borgo/totp"
)

func two(t *testing.T) (a, b context.Context) {
	t.Helper()
	tenant.Set(true)
	t.Cleanup(func() { tenant.Set(false) })
	in := func(id string) context.Context {
		return tenant.With(context.Background(), &tenant.T{ID: id, Origin: "https://" + id + ".example", MailFrom: "hello@" + id + ".example"})
	}
	return in("a"), in("b")
}

type box struct{ letters []mail.Message }

func (b *box) Send(_ context.Context, m mail.Message) error {
	b.letters = append(b.letters, m)
	return nil
}

func TestAResetLinkIsItsTenants(t *testing.T) {
	a, b := two(t)
	out := &box{}
	store := account.NewMemoryStore()
	var set []string
	x := &account.Reset{
		Mailer: out, Store: store, URL: "https://app.example/reset?from=mail",
		Lookup: func(context.Context, string) (string, string, bool, error) { return "1", "ada@example.com", true, nil },
		SetPassword: func(ctx context.Context, id, _ string) error {
			set = append(set, tenant.From(ctx).ID+"/"+id)
			return nil
		},
	}
	// the same address and the same account id in both: neither ends the other's link
	for _, ctx := range []context.Context{a, b} {
		for range 3 {
			if err := x.Request(ctx, "ada@example.com"); err != nil {
				t.Fatal(err)
			}
		}
	}
	if len(out.letters) != 6 {
		t.Fatalf("%d letters: the limit of one tenant counted the other's", len(out.letters))
	}
	token := func(m mail.Message, origin string) string {
		_, link, ok := strings.Cut(m.Text, origin+"/reset?from=mail&token=")
		if !ok {
			t.Fatalf("the link is not under %s: %s", origin, m.Text)
		}
		return strings.Fields(link)[0]
	}
	ofA, ofB := token(out.letters[2], "https://a.example"), token(out.letters[5], "https://b.example")
	use := func(ctx context.Context, token string) int {
		r := httptest.NewRequest("POST", "/api/reset", strings.NewReader(`{"token":"`+token+`","password":"a long enough one"}`)).WithContext(ctx)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		x.CompleteHandler(w, r)
		return w.Code
	}
	if code := use(b, ofA); code != 400 {
		t.Errorf("a's link at b: %d", code)
	}
	if code := use(a, ofA); code != 204 {
		t.Errorf("a's link at a: %d", code)
	}
	if code := use(b, ofB); code != 204 {
		t.Errorf("b's link at b: %d", code)
	}
	if strings.Join(set, " ") != "a/1 b/1" {
		t.Errorf("passwords set: %q", set)
	}
	if err := x.Request(context.Background(), "ada@example.com"); !errors.Is(err, tenant.ErrNone) {
		t.Errorf("for no tenant: %v", err)
	}
}

func TestAPasskeyIsOfTheTenantsOwnName(t *testing.T) {
	a, _ := two(t)
	c := &passkey.Config{RPID: "example.com", RPName: "App", Origins: []string{"https://example.com"}}
	if _, _, err := c.BeginLogin(nil); err == nil {
		t.Error("a Config of no tenant began a sign-in")
	}
	own, err := c.For(a)
	if err != nil {
		t.Fatal(err)
	}
	options, _, err := own.BeginLogin(nil)
	if err != nil || !strings.Contains(string(options), `"a.example"`) {
		t.Errorf("%v %s", err, options)
	}
	if _, err := c.For(context.Background()); err == nil {
		t.Error("For with no tenant did not fail")
	}
}

func TestATotpStepIsSpentInItsTenant(t *testing.T) {
	a, b := two(t)
	s := totp.NewMemoryStore()
	for _, ctx := range []context.Context{a, b} {
		if ok, err := s.Advance(ctx, "1", 7); !ok || err != nil {
			t.Errorf("the first time: %v %v", ok, err)
		}
		if ok, _ := s.Advance(ctx, "1", 7); ok {
			t.Error("twice")
		}
	}
	if _, err := s.Advance(context.Background(), "1", 9); err == nil {
		t.Error("for no tenant")
	}
	s.ForgetContext(a, "1")
	if ok, _ := s.Advance(b, "1", 7); ok {
		t.Error("b's step was forgotten with a's")
	}
}

func TestALetterIsFromItsTenant(t *testing.T) {
	a, _ := two(t)
	dir := t.TempDir()
	d := mail.Dir{Path: dir, From: "app@example.com"}
	if err := d.Send(a, mail.Message{To: []string{"x@example.com"}, Subject: "s", Text: "t"}); err != nil {
		t.Fatal(err)
	}
	files, _ := filepath.Glob(dir + "/*.eml")
	raw, _ := os.ReadFile(files[0])
	if !strings.Contains(string(raw), "hello@a.example") {
		t.Errorf("%s", raw)
	}
}

func TestAStoreReadOnItsOwnIsATenantsFolder(t *testing.T) {
	a, b := two(t)
	d := storage.Disk{Dir: t.TempDir()}
	info, err := d.Put(a, "reports/q3", strings.NewReader("of a"), 4, storage.PutOptions{})
	if err != nil || info.Key != "reports/q3" {
		t.Fatalf("%+v %v", info, err)
	}
	if _, err := d.Open(b, "reports/q3"); !errors.Is(err, storage.ErrNotFound) {
		t.Errorf("b opened a's: %v", err)
	}
	if _, err := d.Open(b, "../a/reports/q3"); err == nil {
		t.Error("a key climbed out")
	}
	if o, err := d.Open(a, "reports/q3"); err != nil || o.Info().Key != "reports/q3" {
		t.Errorf("its own: %v", err)
	} else {
		o.Close()
	}
	if _, err := d.Stat(context.Background(), "reports/q3"); !errors.Is(err, tenant.ErrNone) {
		t.Errorf("for no tenant: %v", err)
	}
	// an operator sees the folders by their names
	if _, err := d.Stat(tenant.Across(context.Background(), "a backup"), "tenants/a/reports/q3"); err != nil {
		t.Error(err)
	}
	if err := d.Delete(b, "reports/q3"); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Stat(a, "reports/q3"); err != nil {
		t.Errorf("b deleted a's: %v", err)
	}
	s, err := storage.NewS3(storage.S3Config{Endpoint: "https://s3.example", Region: "x", Bucket: "bucket", AccessKeyID: "k", SecretAccessKey: "s"})
	if err != nil {
		t.Fatal(err)
	}
	signed, err := s.SignedURL(a, "reports/q3", time.Minute, storage.SignOptions{})
	if err != nil || !strings.Contains(signed, "/tenants/a/reports/q3?") {
		t.Errorf("%s %v", signed, err)
	}
	if _, err := s.SignedURL(context.Background(), "reports/q3", time.Minute, storage.SignOptions{}); err == nil {
		t.Error("an address was signed for no tenant")
	}
}
