package borgo

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// I10 of the attack round of 1.5.0: "a\u0000b" as a message, a name, a
// search answered 500 - Postgres refuses 0x00 in text. Refused at binding,
// 400 naming the field

type nulInner struct {
	Label string `json:"label"`
}

type nulForm struct {
	Title string            `json:"title"`
	Tags  []string          `json:"tags"`
	Inner nulInner          `json:"inner"`
	Ptr   *nulInner         `json:"ptr"`
	Meta  map[string]string `json:"meta"`
	Any   any               `json:"any"`
	Bytes []byte            `json:"bytes"`
	Raw   json.RawMessage   `json:"raw"`
	Count int               `json:"count"`
	//lint:ignore U1000 an unexported field is never decoded, so never checked: it is here to show that
	hidden string
	nulInner
}

func bindJSON(t *testing.T, body string) (nulForm, *httptest.ResponseRecorder) {
	t.Helper()
	r := httptest.NewRequest(http.MethodPost, "/api/x", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	v, err := Bind[nulForm](r)
	w := httptest.NewRecorder()
	if err != nil {
		BindError(w, err)
	}
	return v, w
}

func TestANulInATextFieldIsRefusedNamingTheField(t *testing.T) {
	for body, field := range map[string]string{
		`{"title":"a\u0000b"}`:                "title",
		`{"tags":["ok","x\u0000"]}`:           "tags[1]",
		`{"inner":{"label":"\u0000"}}`:        "inner.label",
		`{"ptr":{"label":"\u0000"}}`:          "ptr.label",
		`{"meta":{"k":"v\u0000"}}`:            "meta.k",
		`{"meta":{"k\u0000":"v"}}`:            "meta.k\x00",
		`{"any":{"deep":[1,{"x":"\u0000"}]}}`: "any.deep[1].x",
		`{"label":"promoted\u0000"}`:          "label",
		`{"title":"fine","any":"\u0000"}`:     "any",
	} {
		_, w := bindJSON(t, body)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: answered %d, want 400", body, w.Code)
			continue
		}
		var got map[string]string
		json.Unmarshal(w.Body.Bytes(), &got)
		if want := (&nulFieldError{field: field}).Error(); got["error"] != want {
			t.Errorf("%s: %q, want %q", body, got["error"], want)
		}
	}
	// a body that is itself a string
	r := httptest.NewRequest(http.MethodPost, "/api/x", strings.NewReader(`"\u0000"`))
	r.Header.Set("Content-Type", "application/json")
	if _, err := Bind[string](r); err == nil || !strings.Contains(err.Error(), "(the body)") {
		t.Errorf("a string body: %v", err)
	}
}

func TestBytesAndNumbersAreNotText(t *testing.T) {
	// a NUL in base64 and in raw JSON is binary someone meant
	v, w := bindJSON(t, `{"title":"plain","bytes":"AAEA","raw":{"x":"\u0000"},"count":3}`)
	if w.Code != http.StatusOK {
		t.Fatalf("answered %d: %s", w.Code, w.Body.String())
	}
	if !bytes.Equal(v.Bytes, []byte{0, 1, 0}) || !strings.Contains(string(v.Raw), `\u0000`) {
		t.Errorf("bytes %v, raw %s", v.Bytes, v.Raw)
	}
	// every other character still passes, the escapes for them included
	if v, w := bindJSON(t, `{"title":"tab\there \u0001 é 🎉"}`); w.Code != http.StatusOK || v.Title != "tab\there \x01 é 🎉" {
		t.Errorf("%d %q", w.Code, v.Title)
	}
}

func TestANulInAFormPartIsRefusedNamingTheField(t *testing.T) {
	type form struct {
		Title string   `json:"title"`
		Tags  []string `json:"tags"`
	}
	for _, c := range []struct{ name, value string }{{"title", "a\x00b"}, {"tags", "\x00"}} {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		mw.WriteField("tags", "fine")
		mw.WriteField(c.name, c.value)
		mw.Close()
		r := httptest.NewRequest(http.MethodPost, "/api/x", &body)
		r.Header.Set("Content-Type", mw.FormDataContentType())
		_, err := BindMultipart[form](r)
		w := httptest.NewRecorder()
		BindError(w, err)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `\"`+c.name+`\"`) {
			t.Errorf("%s: %d %s", c.name, w.Code, w.Body.String())
		}
	}
}
