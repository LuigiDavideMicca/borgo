package borgo

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type taggedForm struct {
	Email string `json:"email" check:"required,email"`
	Name  string `json:"name" check:"max=1"`
	Plan  string `json:"plan" check:"oneof=free pro"`
	Age   int    `json:"age" check:"min=13"`
	Again string `json:"again"`
}

// what Validate was given, for the tests that say when it runs
var validated []taggedForm

func (f taggedForm) Validate() error {
	validated = append(validated, f)
	if f.Again == "" {
		return Invalid{"again": "say it again"}
	}
	return nil
}

func answerTo[T any](t *testing.T, bind func(*http.Request) (T, error), body string) (int, string) {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/form/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, err := bind(r); err != nil {
			BindError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	r := httptest.NewRequest("POST", "/api/form/7", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w.Code, strings.TrimSpace(w.Body.String())
}

func TestTagsAreEnforcedBeforeValidate(t *testing.T) {
	validated = nil
	status, body := answerTo(t, BindValid[taggedForm], `{"email":"<b>\"&","name":"<i>","plan":"<img>","age":3}`)
	if status != 422 || len(validated) != 0 {
		t.Fatalf("%d %s, and Validate ran %d times on a form the tags refused", status, body, len(validated))
	}
	// what 1.x wrote, and the codes beside it
	want := `{"codes":{"age":["tooSmall",13],"email":["notEmail"],"name":["tooLong",1],"plan":["notOption"]},"error":"some fields are not acceptable","fields":{"age":"Enter 13 or more.","email":"Enter an email address.","name":"Use at most 1 character.","plan":"Choose one of the options."}}`
	if body != want {
		t.Errorf("the 422 is\n%s\nwant\n%s", body, want)
	}
	// Validate's own refusal is as it was, with no codes
	status, body = answerTo(t, BindValid[*taggedForm], `{"email":"a@b.c","age":13}`)
	if status != 422 || body != `{"error":"some fields are not acceptable","fields":{"again":"say it again"}}` || len(validated) != 1 {
		t.Errorf("%d %s, Validate ran %d times", status, body, len(validated))
	}
	if status, body = answerTo(t, BindValid[taggedForm], `{"email":"a@b.c","age":13,"again":"x"}`); status != 204 {
		t.Errorf("a good form: %d %s", status, body)
	}
	if status, _ = answerTo(t, BindValid[*taggedForm], `null`); status != 400 {
		t.Errorf("null: %d", status)
	}
}

func TestATagRefusalIsAnInvalid(t *testing.T) {
	r := httptest.NewRequest("POST", "/", strings.NewReader(`{}`))
	r.Header.Set("Content-Type", "application/json")
	_, err := BindValid[taggedForm](r)
	var fields Invalid
	if !errors.As(err, &fields) || len(fields) != 2 || err.Error() != "invalid: age, email" {
		t.Errorf("%v, %v", err, fields)
	}
}

// Nothing of the visitor's is in a refusal: no field is named that the struct
// does not have, and no value is repeated
func TestARefusalRepeatsNothingOfTheBody(t *testing.T) {
	type rows struct {
		Rows []taggedForm `json:"rows"`
	}
	const mark = `<script>alert(1)</script>`
	_, body := answerTo(t, BindValid[rows], `{"rows":[{"email":"`+mark+`","plan":"`+mark+`","name":"`+mark+`","`+mark+`":"`+mark+`"}],"`+mark+`":1}`)
	if strings.Contains(body, "script") || strings.Contains(body, "alert") || strings.ContainsAny(body, "<>&") || !strings.Contains(body, `"rows[0].email"`) {
		t.Errorf("%s", body)
	}
}

// A tag nobody enforces is one somebody trusts: every other way in is closed
func TestTaggedFormsAreRefusedByEveryOtherBind(t *testing.T) {
	const good = `{"email":"a@b.c","age":13,"again":"x"}`
	for name, bind := range map[string]func(*http.Request) (taggedForm, error){
		"Bind":          Bind[taggedForm],
		"BindMax":       func(r *http.Request) (taggedForm, error) { return BindMax[taggedForm](r, 10_000) },
		"BindMultipart": BindMultipart[taggedForm],
	} {
		if status, body := answerTo(t, bind, good); status != 500 || strings.Contains(body, "taggedForm") {
			t.Errorf("%s: %d %s", name, status, body)
		}
	}
	// and a form that comes as one, which never reaches Bind
	r := httptest.NewRequest("POST", "/api/form", strings.NewReader("--x\r\nContent-Disposition: form-data; name=\"email\"\r\n\r\nno\r\n--x--\r\n"))
	r.Header.Set("Content-Type", "multipart/form-data; boundary=x")
	if _, err := BindMultipart[taggedForm](r); err == nil || !strings.Contains(err.Error(), "BORGO_E7016") {
		t.Errorf("a multipart form with tags: %v", err)
	}
	if status, _ := answerTo(t, Bind[[]taggedForm], `[]`); status != 500 {
		t.Errorf("a list of them: %d", status)
	}
}

// encoding/json takes a key in any case, and the last of two: the tags judge
// what came of it, so no spelling of a body gets past them
func TestTheTagsJudgeWhatWasDecoded(t *testing.T) {
	for body, want := range map[string]int{
		`{"EMAIL":"no","age":13,"again":"x"}`:                  422,
		`{"email":"a@b.c","Email":"no","age":13,"again":"x"}`:  422,
		`{"email":"a@b.c","email":"no","age":13,"again":"x"}`:  422,
		`{"email":"no","email":"a@b.c","age":13,"again":"x"}`:  204,
		`{"\u0065mail":"a@b.c","age":13,"AGE":1,"again":"x"}`:  422,
		`{"email":"a@b.c","age":13,"again":"x","extra":"<b>"}`: 204,
	} {
		if status, answer := answerTo(t, BindValid[taggedForm], body); status != want {
			t.Errorf("%s: %d %s, want %d", body, status, answer, want)
		}
	}
}

func TestATagThatCannotBeEnforcedRefusesEveryRequest(t *testing.T) {
	type form struct {
		Name string `json:"name" check:"requird"`
	}
	for _, status := range []int{
		first(answerTo(t, BindValid[form], `{"name":"x"}`)), first(answerTo(t, Bind[form], `{"name":"x"}`)),
	} {
		if status != 500 {
			t.Errorf("%d", status)
		}
	}
}

func first[A, B any](a A, _ B) A { return a }

type taggedSignup struct {
	Credentials
	Email string `json:"email" check:"required,email"`
}

func TestSignupEnforcesTheTags(t *testing.T) {
	a := &Auth[string]{}
	h := Signup(a, func(ctx context.Context, form taggedSignup, hash string) (string, error) {
		t.Error("registered")
		return "", nil
	})
	r := httptest.NewRequest("POST", "/api/signup", strings.NewReader(`{"username":"a","password":"b","email":"x"}`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h(w, r)
	if w.Code != 422 || !strings.Contains(w.Body.String(), `"codes":{"email":["notEmail"]}`) {
		t.Errorf("%d %s", w.Code, w.Body)
	}
	// a body that is null is an empty form: what one by pointer would be is
	// nil, and Signup refuses such a form where it runs
	r = httptest.NewRequest("POST", "/api/signup", strings.NewReader("null"))
	r.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	h(w, r)
	if w.Code != 422 || !strings.Contains(w.Body.String(), `"email":["required"]`) {
		t.Errorf("null: %d %s", w.Code, w.Body)
	}
	func() {
		defer func() {
			if said, _ := recover().(string); !strings.Contains(said, "not through a pointer") {
				t.Errorf("a form by pointer: %q", said)
			}
		}()
		Signup(a, func(ctx context.Context, form *taggedSignup, hash string) (string, error) { return "", nil })
	}()
	defer func() {
		if recover() == nil {
			t.Error("a form with a tag that cannot be enforced was taken")
		}
	}()
	type bad struct {
		Credentials
		Email string `check:"mail"`
	}
	Signup(a, func(ctx context.Context, form bad, hash string) (string, error) { return "", nil })
}
