package borgo

import (
	"bytes"
	"log"
	"strings"
	"testing"
)

// an app that uses sessions and has no key must not boot green in
// production: before 2.0 the first sign-in answered 500 under a healthy
// /healthz

func declareSessions(t *testing.T, where string) {
	t.Helper()
	prev := sessionsUsedAt.Swap(nil)
	t.Cleanup(func() { sessionsUsedAt.Store(prev) })
	if where != "" {
		UsesSessions(where)
	}
}

func TestCheckEnvRefusesSessionsWithoutSecretInProduction(t *testing.T) {
	declareSessions(t, "api/auth.go:12: borgo.SetSession")
	t.Setenv("SESSION_SECRET", "")
	t.Setenv("BORGO_DEV", "")
	err := CheckEnv()
	if err == nil {
		t.Fatal("CheckEnv passed an app that uses sessions with no SESSION_SECRET")
	}
	for _, want := range []string{"SESSION_SECRET", "openssl rand -base64 48", "api/auth.go:12: borgo.SetSession"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("refusal %q does not say %q", err, want)
		}
	}
}

func TestCheckEnvPassesSessionsWithSecret(t *testing.T) {
	declareSessions(t, "api/auth.go:12: borgo.SetSession")
	t.Setenv("SESSION_SECRET", "test-secret-long-enough-to-be-a-key")
	t.Setenv("BORGO_DEV", "")
	if err := CheckEnv(); err != nil {
		t.Fatalf("CheckEnv refused an app with a key: %v", err)
	}
}

func TestCheckEnvPassesNoSessionsWithoutSecret(t *testing.T) {
	declareSessions(t, "")
	t.Setenv("SESSION_SECRET", "")
	t.Setenv("BORGO_DEV", "")
	if err := CheckEnv(); err != nil {
		t.Fatalf("CheckEnv refused an app with no sessions: %v", err)
	}
}

func TestCheckEnvWarnsSessionsWithoutSecretUnderDev(t *testing.T) {
	declareSessions(t, "api/auth.go:12: borgo.SetSession")
	t.Setenv("SESSION_SECRET", "")
	t.Setenv("BORGO_DEV", "1")
	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(prev) })
	if err := CheckEnv(); err != nil {
		t.Fatalf("CheckEnv refused under borgo dev: %v", err)
	}
	for _, want := range []string{"SESSION_SECRET", "openssl rand -base64 48", "api/auth.go:12", "refuses to start"} {
		if !strings.Contains(buf.String(), want) {
			t.Errorf("dev warning %q does not say %q", buf.String(), want)
		}
	}
}

func TestUsesSessionsKeepsTheFirstPlace(t *testing.T) {
	declareSessions(t, "api/a.go:1: borgo.SetSession")
	UsesSessions("api/b.go:2: borgo.Authed")
	if got := *sessionsUsedAt.Load(); got != "api/a.go:1: borgo.SetSession" {
		t.Fatalf("kept %q", got)
	}
}
