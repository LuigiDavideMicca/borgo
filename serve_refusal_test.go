package borgo

import (
	"context"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// A refusal that comes after the port is bound leaves nothing behind: the
// port is free for the retry and the registry still takes a route. The
// listener was kept, so the corrected run could not bind its own port, and
// Handle panicked as if the first run had served.
func TestARefusedRunReleasesItsPortsAndTheRegistry(t *testing.T) {
	log.SetOutput(io.Discard)
	defer log.SetOutput(os.Stderr)
	for _, c := range []struct {
		name  string
		front bool
		env   [2]string
	}{
		{"an api alone", false, [2]string{"BORGO_MAX_BODY", "a lot"}},
		{"the front", true, [2]string{"BORGO_CDN", "maybe"}},
		{"a schedule that cannot be read", false, [2]string{"BORGO_CRON", "maybe"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			restoreRegistry(t)
			routesMu.Lock()
			served = false
			routesMu.Unlock()
			cleanCrons(t)
			if c.env[0] == "BORGO_CRON" {
				Cron("* * * * *", "before-a-refusal", func(context.Context) error { return nil })
			}
			api, public := freePort(t), freePort(t)
			t.Setenv("BORGO_HOST", "127.0.0.1")
			t.Setenv("API_PORT", api)
			t.Setenv("SESSION_SECRET", "")
			t.Setenv(c.env[0], c.env[1])
			ports := []string{api}
			if c.front {
				t.Setenv("PORT", public)
				t.Setenv("BORGO_RENDER_URL", "http://127.0.0.1:9")
				t.Setenv("BORGO_INTERNAL_KEY", testInternalKey)
				ports = append(ports, public)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			err := ServeContext(ctx)
			if err == nil || !strings.Contains(err.Error(), c.env[0]) {
				t.Fatalf("the run was not refused for %s: %v", c.env[0], err)
			}
			for _, port := range ports {
				ln, err := net.Listen("tcp", "127.0.0.1:"+port)
				if err != nil {
					t.Errorf("the refused run kept its port: %v", err)
					continue
				}
				ln.Close()
			}
			defer func() {
				if p := recover(); p != nil {
					t.Errorf("the registry was left closed: %v", p)
				}
			}()
			Handle(uniquePattern("after-a-refusal"), func(http.ResponseWriter, *http.Request) {})
			if c.env[0] == "BORGO_CRON" {
				Cron("* * * * *", "after-a-refusal", func(context.Context) error { return nil })
			}
		})
	}
}
