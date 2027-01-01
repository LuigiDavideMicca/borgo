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

	"github.com/LuigiDavideMicca/borgo/v2/account"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
	"github.com/LuigiDavideMicca/borgo/v2/mail"
	"github.com/LuigiDavideMicca/borgo/v2/passkey"
	"github.com/LuigiDavideMicca/borgo/v2/passkey/passkeytest"
	"github.com/LuigiDavideMicca/borgo/v2/storage"
	"github.com/LuigiDavideMicca/borgo/v2/totp"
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

// plainStore is a table with no tenant_id: it is told no tenant at all
type plainStore struct{ tokens map[string]account.Token }

func (s plainStore) Put(_ context.Context, t account.Token) error { s.tokens[t.Hash] = t; return nil }
func (s plainStore) Take(_ context.Context, _, hash string) (account.Token, bool, error) {
	t, ok := s.tokens[hash]
	delete(s.tokens, hash)
	return t, ok, nil
}
func (s plainStore) Revoke(context.Context, string, string) error { return nil }

func TestAResetLinkIsItsTenantsInATableThatNamesNone(t *testing.T) {
	a, b := two(t)
	out := &box{}
	set := 0
	x := &account.Reset{
		Mailer: out, Store: plainStore{map[string]account.Token{}}, URL: "https://app.example/reset",
		Lookup:      func(context.Context, string) (string, string, bool, error) { return "1", "ada@example.com", true, nil },
		SetPassword: func(context.Context, string, string) error { set++; return nil },
	}
	if err := x.Request(a, "ada@example.com"); err != nil {
		t.Fatal(err)
	}
	_, link, _ := strings.Cut(out.letters[0].Text, "token=")
	for _, at := range []struct {
		ctx  context.Context
		want int
	}{{b, 400}, {a, 204}} {
		r := httptest.NewRequest("POST", "/api/reset", strings.NewReader(`{"token":"`+strings.Fields(link)[0]+`","password":"a long enough one"}`)).WithContext(at.ctx)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		x.CompleteHandler(w, r)
		if w.Code != at.want {
			t.Errorf("a's link at %s: %d, want %d", tenant.From(at.ctx).ID, w.Code, at.want)
		}
	}
	if set != 1 {
		t.Errorf("%d passwords set", set)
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

// Two tenants under one name - an origin that was moved, a table of
// ceremonies for the whole app - and still not each other's.
func TestACeremonyIsFinishedByTheTenantItWasBegunAt(t *testing.T) {
	two(t)
	at := func(id string) *passkey.Config {
		own, err := (&passkey.Config{RPName: "App"}).For(tenant.With(context.Background(), &tenant.T{ID: id, Origin: "https://app.example"}))
		if err != nil {
			t.Fatal(err)
		}
		return own
	}
	key := &passkeytest.Authenticator{Origin: "https://app.example", Alg: passkey.AlgES256, UserVerified: true}
	options, begun, err := at("a").BeginRegistration(passkey.User{ID: []byte("0123456789abcdef"), Name: "ada"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	answer, err := key.Create(options)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := at("b").FinishRegistration(begun, answer); err == nil {
		t.Error("a registration begun at a was finished at b")
	}
	stored, err := at("a").FinishRegistration(begun, answer)
	if err != nil {
		t.Fatal(err)
	}
	options, begun, err = at("a").BeginLogin(nil)
	if err != nil {
		t.Fatal(err)
	}
	if answer, err = key.Get(options); err != nil {
		t.Fatal(err)
	}
	if _, err := at("b").FinishLogin(begun, stored, answer); err == nil {
		t.Error("a sign-in begun at a was finished at b")
	}
	if _, err := at("a").FinishLogin(begun, stored, answer); err != nil {
		t.Error(err)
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
