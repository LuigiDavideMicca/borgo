package borgo

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"testing"
	"time"
)

// The fourth review, G-3: a Mounter's method asked whether serving had begun
// in one hold of the lock and wrote what it adds in another. The boot closes
// the registries and then reads what every package added: a call that passed
// the question just before the latch and wrote just after the reading added a
// command, or a route, to a list nobody compared with what the build read.
// The question and the writing are one hold now: a call is either in what
// the boot reads or a panic.
//
// Seen from outside: a call is stopped inside its registration - it holds the
// registry's lock and waits for the owners', which the test has - and the
// lists of what the packages added must not be readable while it is there.
func TestAMounterHoldsTheListsFromTheQuestionToTheWriting(t *testing.T) {
	cleanCrons(t)
	for _, c := range []struct {
		what     string
		registry *sync.Mutex
		call     func(m *Mounter)
	}{
		{"Handle", &routesMu, func(m *Mounter) { m.Handle("GET /held", func(http.ResponseWriter, *http.Request) {}) }},
		{"HandleExport", &routesMu, func(m *Mounter) {
			m.HandleExport("Held", func(context.Context, []json.RawMessage) (any, error) { return nil, nil })
		}},
		{"Cron", &crons.mu, func(m *Mounter) { m.Cron("@hourly", "held", func(context.Context) error { return nil }) }},
		{"Ready", &routesMu, func(m *Mounter) { m.Ready(func(context.Context) error { return nil }) }},
	} {
		t.Run(c.what, func(t *testing.T) {
			prefix, name := freshMount(t)
			m := Under(prefix).Package(name)
			owners.mu.Lock()
			done := make(chan string, 1)
			go func() { done <- panicOf(func() { c.call(m) }) }()
			// inside its registration once the registry's lock stays taken
			inside, deadline := 0, time.Now().Add(10*time.Second)
			for inside < 5 {
				if c.registry.TryLock() {
					c.registry.Unlock()
					inside = 0
				} else {
					inside++
				}
				if time.Now().After(deadline) {
					owners.mu.Unlock()
					t.Fatalf("the call never reached its registration: %q", <-done)
				}
				time.Sleep(time.Millisecond)
			}
			readable := mounts.mu.TryLock()
			if readable {
				mounts.mu.Unlock()
			}
			owners.mu.Unlock()
			if msg := <-done; msg != "" {
				t.Fatalf("the call panicked: %s", msg)
			}
			if readable {
				t.Errorf("while %s was registering, after it had asked whether serving had begun and before it wrote what it added, the lists were free to read: a boot that closed the registries then would have read the package without it", c.what)
			}
		})
	}
}

// And a race between the two, many times, for the methods that have no
// registration to be stopped in: the window was a few instructions wide, and
// this seldom found it - it is here for what must never be seen again.
func TestWhatAMounterAddsIsReadByTheBootOrRefused(t *testing.T) {
	rounds := 2000
	for _, c := range []struct {
		what string
		add  func(m *Mounter, i int) string
		in   func(p MountedPackage) []string
	}{
		{"command", func(m *Mounter, i int) string {
			name := fmt.Sprintf("c%d", i)
			m.Command(name, func(context.Context, []string, io.Writer) int { return 0 })
			return name
		}, func(p MountedPackage) []string { return p.Commands }},
		{"route", func(m *Mounter, i int) string {
			m.Handle(fmt.Sprintf("GET /w%d", i), func(http.ResponseWriter, *http.Request) {})
			return fmt.Sprintf("GET %s/w%d", m.prefix, i)
		}, func(p MountedPackage) []string { return p.Routes }},
	} {
		t.Run(c.what, func(t *testing.T) {
			prefix, name := freshMount(t)
			m := Under(prefix).Package(name)
			t.Cleanup(func() {
				routesMu.Lock()
				served = false
				routesMu.Unlock()
			})
			unread := 0
			for i := 0; i < rounds; i++ {
				routesMu.Lock()
				served = false
				routesMu.Unlock()
				var (
					wg      sync.WaitGroup
					start   = make(chan struct{})
					added   string
					refused string
					read    []string
				)
				wg.Add(2)
				go func() {
					defer wg.Done()
					<-start
					refused = panicOf(func() { added = c.add(m, i) })
				}()
				go func() {
					defer wg.Done()
					<-start
					// what latchedBootCheck does: closed first, read after
					routesMu.Lock()
					served = true
					routesMu.Unlock()
					for _, p := range MountedPackages() {
						if p.Name == name {
							read = c.in(p)
						}
					}
				}()
				close(start)
				wg.Wait()
				if refused != "" {
					continue
				}
				seen := false
				for _, r := range read {
					seen = seen || r == added
				}
				if !seen {
					unread++
				}
			}
			if unread > 0 {
				t.Errorf("%d of %d times a %s was added after the registries were closed and read, and was not refused: it is in no list the boot compared", unread, rounds, c.what)
			}
		})
	}
}
