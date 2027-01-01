package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

const testSubmission = "0b5a3c1e-7f2d-4c8a-9e61-3d2b8f4a7c10"

type enqueued struct{ key, payload string }

func withOutbox(t *testing.T, fail error) *[]enqueued {
	t.Helper()
	var got []enqueued
	old := contactOutbox
	contactOutbox = func(ctx context.Context, key, payload string) (bool, error) {
		if fail != nil {
			return false, fail
		}
		got = append(got, enqueued{key, payload})
		return true, nil
	}
	t.Cleanup(func() { contactOutbox = old })
	return &got
}

func postContact(t *testing.T, h http.HandlerFunc, client string, body map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/contact", strings.NewReader(string(raw)))
	r.Header.Set("Content-Type", "application/json")
	r.RemoteAddr = client + ":40000"
	w := httptest.NewRecorder()
	h(w, r)
	return w
}

func goodMessage() map[string]string {
	return map[string]string{"name": " Ada Lovelace ", "email": "ada@example.com", "message": "Hello\r\nthere", "website": "", "submission": testSubmission}
}

func TestContactEnqueuesOneLetterUnderTheSubmission(t *testing.T) {
	got := withOutbox(t, nil)
	w := postContact(t, SendContact, "192.0.2.1", goodMessage())
	if w.Code != http.StatusAccepted {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if len(*got) != 1 || (*got)[0].key != "contact-"+testSubmission {
		t.Fatalf("enqueued %+v", *got)
	}
	var l contactLetter
	if err := json.Unmarshal([]byte((*got)[0].payload), &l); err != nil {
		t.Fatal(err)
	}
	if l != (contactLetter{Name: "Ada Lovelace", Email: "ada@example.com", Message: "Hello\r\nthere"}) {
		t.Fatalf("letter %+v", l)
	}
}

func TestContactTrapIsAnsweredAsAPersonAndSendsNothing(t *testing.T) {
	got := withOutbox(t, nil)
	for _, m := range []map[string]string{
		{"name": "Ada", "email": "ada@example.com", "message": "hi", "submission": testSubmission},
		{"name": "", "email": "nope", "message": "", "submission": ""},
	} {
		person := postContact(t, SendContact, "192.0.2.2", m)
		m["website"] = "http://spam.example"
		bot := postContact(t, SendContact, "192.0.2.2", m)
		// the same fields get the same answer, trap or not: the answer does not point at it
		if bot.Code != person.Code || bot.Body.String() != person.Body.String() {
			t.Fatalf("a person got %d %s, the bot %d %s", person.Code, person.Body, bot.Code, bot.Body)
		}
	}
	if len(*got) != 1 {
		t.Fatalf("enqueued %+v: the person's letter alone", *got)
	}
}

func TestContactMessageCountsALineBreakOnce(t *testing.T) {
	got := withOutbox(t, nil)
	m := goodMessage()
	m["message"] = strings.Repeat("ab\r\n", 1600) + "end"
	if w := postContact(t, SendContact, "192.0.2.6", m); w.Code != http.StatusAccepted {
		t.Fatalf("4803 characters as the browser counts them: %d %s", w.Code, w.Body)
	}
	m["message"] = strings.Repeat("abc\r\n", 1300)
	if w := postContact(t, SendContact, "192.0.2.6", m); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("5200 characters: %d", w.Code)
	}
	if len(*got) != 1 {
		t.Fatalf("enqueued %d", len(*got))
	}
}

func TestContactRefusesWhatWouldBreakTheLetter(t *testing.T) {
	got := withOutbox(t, nil)
	cases := map[string]map[string]string{
		"name":       {"name": "Ada\r\nBcc: victim@example.net"},
		"email":      {"email": "ada@example.com\r\nBcc: victim@example.net"},
		"message":    {"message": "   "},
		"submission": {"submission": "short"},
	}
	more := map[string][]string{
		"name":    {"", "Ada\nBcc: x@example.net", "Ada\x00", strings.Repeat("a", 101), "=?utf-8?q?x=0D=0ABcc:_evil@example.net?=", "a" + string(rune(0x2028)) + "Bcc: evil@example.net", "a" + string(rune(0x2029)) + "b"},
		"email":   {"Ada <ada@example.com>", "ada@example.com, eve@example.net", "àda@example.com", "ada", "<ada@example.com>", "=?utf-8?q?evil?=@example.com"},
		"message": {"", "hi\x1b[31m", strings.Repeat("a", 5001), strings.Repeat(string(rune(0x1F600)), 2501), strings.Repeat(" ", 100) + strings.Repeat("x", 5000)},
	}
	for field, values := range more {
		for i, v := range values {
			cases[field+string(rune('0'+i))] = map[string]string{field: v}
		}
	}
	for name, change := range cases {
		m := goodMessage()
		field := ""
		for k, v := range change {
			m[k], field = v, k
		}
		w := postContact(t, SendContact, "192.0.2.3", m)
		// a NUL never reaches the handler: borgo refuses it while binding, 400 naming the field
		if strings.ContainsRune(m[field], 0) {
			if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `field \"`+field+`\"`) {
				t.Fatalf("%s: status %d: %s", name, w.Code, w.Body)
			}
			continue
		}
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("%s: status %d: %s", name, w.Code, w.Body)
		}
		var body struct{ Fields map[string]string }
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Fields[field] == "" {
			t.Fatalf("%s: fields %s", name, w.Body)
		}
	}
	if len(*got) != 0 {
		t.Fatalf("a refused message was enqueued: %+v", *got)
	}
}

func TestContactWithoutAQueueSaysSo(t *testing.T) {
	old := contactOutbox
	contactOutbox = nil
	t.Cleanup(func() { contactOutbox = old })
	if w := postContact(t, SendContact, "192.0.2.4", goodMessage()); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d", w.Code)
	}
}

func TestContactSaysWhenTheLetterWasNotKept(t *testing.T) {
	withOutbox(t, errors.New("database gone"))
	w := postContact(t, SendContact, "192.0.2.5", goodMessage())
	if w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String(), "database gone") {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
}

func TestContactLimitIsFivePerAddress(t *testing.T) {
	got := withOutbox(t, nil)
	// as the directive of SendContact mounts it: limit=5/1h
	limited := borgo.Limit(5, time.Hour, nil)(SendContact)
	for i := range 5 {
		if w := postContact(t, limited, "198.51.100.7", goodMessage()); w.Code != http.StatusAccepted {
			t.Fatalf("message %d: %d", i+1, w.Code)
		}
	}
	trap := goodMessage()
	trap["website"] = "x"
	for _, m := range []map[string]string{goodMessage(), trap} {
		if w := postContact(t, limited, "198.51.100.7", m); w.Code != http.StatusTooManyRequests {
			t.Fatalf("past the limit: %d", w.Code)
		}
	}
	if w := postContact(t, limited, "198.51.100.8", goodMessage()); w.Code != http.StatusAccepted {
		t.Fatalf("another address: %d", w.Code)
	}
	if len(*got) != 6 {
		t.Fatalf("enqueued %d", len(*got))
	}
}
