package borgo

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type orderForm struct {
	Email string `json:"email"`
	Seats int    `json:"seats"`
}

func (f orderForm) Validate() error {
	bad := Invalid{}
	if !strings.Contains(f.Email, "@") {
		bad["email"] = "not an address"
	}
	if f.Seats < 1 {
		bad["seats"] = "at least one"
	}
	return bad.OrNil()
}

// judged through its pointer: a Validate there counts too
type pointerForm struct{ Name string }

func (f *pointerForm) Validate() error {
	if f.Name == "taken" {
		return Refuse(http.StatusConflict, map[string]string{"error": "that name is taken", "field": "name"})
	}
	return nil
}

type plainForm struct{ Name string }

func bindValid[T any](t *testing.T, body string) (T, *httptest.ResponseRecorder) {
	t.Helper()
	r := httptest.NewRequest(http.MethodPost, "/api/x", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	v, err := BindValid[T](r)
	if err != nil {
		BindError(w, err)
	}
	return v, w
}

// one shape for "this form is wrong, and here": 422 with the fields named
func TestBindValidAsksTheFormAndBindErrorWritesWhatItSaid(t *testing.T) {
	form, w := bindValid[orderForm](t, `{"email":"ada@example.test","seats":2}`)
	if w.Code != http.StatusOK || form.Seats != 2 || w.Body.Len() != 0 {
		t.Fatalf("an acceptable form: %d %q %+v", w.Code, w.Body.String(), form)
	}
	_, w = bindValid[orderForm](t, `{"email":"ada","seats":0}`)
	var said struct {
		Error  string            `json:"error"`
		Fields map[string]string `json:"fields"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &said); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusUnprocessableEntity || said.Error == "" || said.Fields["email"] != "not an address" || said.Fields["seats"] != "at least one" || len(said.Fields) != 2 {
		t.Fatalf("a form with two fields wrong: %d %s", w.Code, w.Body.String())
	}
	// a Refuse keeps its own status and body
	_, w = bindValid[pointerForm](t, `{"Name":"taken"}`)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"field":"name"`) {
		t.Fatalf("a refusal of the form's own: %d %s", w.Code, w.Body.String())
	}
	if _, w = bindValid[pointerForm](t, `{"Name":"free"}`); w.Code != http.StatusOK {
		t.Fatalf("a Validate on the pointer that passes: %d", w.Code)
	}
	// a form with no Validate is Bind, and what Bind refuses is still refused
	if _, w = bindValid[plainForm](t, `{"Name":"x"}`); w.Code != http.StatusOK {
		t.Fatalf("a form that cannot judge itself: %d", w.Code)
	}
	if _, w = bindValid[orderForm](t, `{"email":`); w.Code != http.StatusBadRequest {
		t.Fatalf("a body that is not json: %d", w.Code)
	}
	// Bind itself asks nobody: what it did in 1.0 it does now
	r := httptest.NewRequest(http.MethodPost, "/api/x", strings.NewReader(`{"email":"ada","seats":0}`))
	r.Header.Set("Content-Type", "application/json")
	if _, err := Bind[orderForm](r); err != nil {
		t.Fatalf("Bind started validating: %v", err)
	}
}

func TestInvalidIsNilWhenNothingIsWrong(t *testing.T) {
	if err := (Invalid{}).OrNil(); err != nil {
		t.Errorf("an empty Invalid through OrNil: %v", err)
	}
	if got := (Invalid{"seats": "x", "email": "y"}).Error(); got != "invalid: email, seats" {
		t.Errorf("Error() = %q", got)
	}
}
