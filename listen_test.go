package borgo

import (
	"net/http"
	"os"
	"testing"
	"time"
)

// The suite's own servers listen on this machine and nowhere else: nothing
// outside is meant to reach them, and on Windows a listener on every
// interface raises a firewall prompt per test binary.
func TestMain(m *testing.M) {
	if os.Getenv("BORGO_HOST") == "" {
		os.Setenv("BORGO_HOST", "127.0.0.1")
	}
	// every test's client is one address, and several open hundreds of
	// streams from it: the per-client limit is off here, and on in the tests
	// that are about it (security_streams_test.go)
	clientConnections.max.Store(0)
	// and the rate of handshakes, likewise: ws_handshake_rate_test.go
	wsHandshakes = newWsHandshakeRate(0, 0, time.Now)
	os.Exit(m.Run())
}

func TestBorgoHostChoosesTheInterfaceAndRefusesWhatIsNotAnAddress(t *testing.T) {
	for host, want := range map[string]string{"": ":8080", "127.0.0.1": "127.0.0.1:8080", "::1": "[::1]:8080", "0.0.0.0": "0.0.0.0:8080"} {
		t.Setenv("BORGO_HOST", host)
		if got, err := listenAddr("8080"); err != nil || got != want {
			t.Errorf("BORGO_HOST=%q: %q, %v; want %q", host, got, err, want)
		}
		srv, err := newServer("8080", http.NotFoundHandler())
		if err != nil || srv.Addr != want {
			t.Errorf("BORGO_HOST=%q: the server listens on %v, %v", host, srv, err)
		}
	}
	for _, bad := range []string{"localhost", "example.com", "127.0.0.1:80", "not an address"} {
		t.Setenv("BORGO_HOST", bad)
		if _, err := listenAddr("8080"); err == nil {
			t.Errorf("BORGO_HOST=%q was accepted", bad)
		}
		if err := CheckEnv(); err == nil {
			t.Errorf("CheckEnv let BORGO_HOST=%q through", bad)
		}
	}
	// the api of an export stays on loopback whatever the host says
	t.Setenv("BORGO_HOST", "0.0.0.0")
	t.Setenv("BORGO_API_LOOPBACK", "1")
	if got, _ := apiOnlyAddr("8080"); got != "127.0.0.1:8080" {
		t.Errorf("the export's api listens on %q", got)
	}
}
