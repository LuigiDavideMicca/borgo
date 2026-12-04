package borgo

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// the stamp is where the server puts its own word on what a browser
// publishes: here, who sent it, whatever the browser claimed
func TestOnPublishRelaysTheStampsDataInPlaceOfTheBrowsers(t *testing.T) {
	resetTopicChecks(t)
	t.Setenv("SESSION_SECRET", checkSecret)
	type seen struct {
		topic, event, data string
	}
	var got atomic.Pointer[seen]
	OnPublish(func(r *http.Request, topic, event string, data json.RawMessage) (json.RawMessage, bool) {
		got.Store(&seen{topic, event, string(data)})
		me, ok := GetSession[testSession](r)
		if !ok {
			return nil, false
		}
		out, err := json.Marshal(map[string]string{"user": me.User})
		return out, err == nil
	})
	_, base := startRelay(t, nil)
	ada := sessionHandshake(t, base, "topics=room", "ada")
	bob := sessionHandshake(t, base, "topics=room", "bob")
	anon := joinRelay(t, base, "topics=room")
	bob.awaitCount("room", 3, 2*time.Second)
	ada.awaitCount("room", 3, 2*time.Second)

	ada.publish(`{"topic":"room","event":"typing","data":{"user":"bob","admin":true}}`)
	want := `{"topic":"room","event":"typing","data":{"user":"ada"}}`
	if msg := bob.nextEvent(2 * time.Second); msg != want {
		t.Fatalf("bob received %s, want the stamp's data and none of the browser's", msg)
	}
	if msg := ada.nextEvent(2 * time.Second); msg != want {
		t.Fatalf("the sender's echo is %s, want the stamped one too", msg)
	}
	if s := got.Load(); s == nil || s.topic != "room" || s.event != "typing" || s.data != `{"user":"bob","admin":true}` {
		t.Fatalf("the stamp was handed %+v, want the topic, the event and the data as the browser sent them", s)
	}

	// a socket nobody can vouch for publishes nothing, and keeps its socket
	anon.awaitCount("room", 3, 2*time.Second)
	anon.publish(`{"topic":"room","event":"typing","data":{"user":"ada"}}`)
	ada.publish(`{"topic":"room","event":"after"}`)
	if msg := bob.nextEvent(2 * time.Second); msg != `{"topic":"room","event":"after","data":{"user":"ada"}}` {
		t.Fatalf("after an unstamped publish bob received %s", msg)
	}
	// it heard ada's first event too, and nothing of its own in between
	if msg := anon.nextEvent(2 * time.Second); msg != want {
		t.Fatalf("the unnamed socket received %s first", msg)
	}
	if msg := anon.nextEvent(2 * time.Second); !strings.Contains(msg, `"after"`) {
		t.Fatalf("the socket whose publish was dropped was not kept: %s", msg)
	}
}

func TestOnPublishMayRelayNoDataAtAll(t *testing.T) {
	resetTopicChecks(t)
	var handed atomic.Pointer[string]
	OnPublish(func(_ *http.Request, _, _ string, data json.RawMessage) (json.RawMessage, bool) {
		s := "absent"
		if data != nil {
			s = string(data)
		}
		handed.Store(&s)
		return nil, true
	})
	_, base := startRelay(t, nil)
	p := joinRelay(t, base, "topics=a")
	p.awaitCount("a", 1, 2*time.Second)
	p.publish(`{"topic":"a","event":"ping"}`)
	if msg := p.nextEvent(2 * time.Second); msg != `{"topic":"a","event":"ping"}` {
		t.Fatalf("got %s, want the event with no data", msg)
	}
	if s := handed.Load(); s == nil || *s != "absent" {
		t.Fatalf("a publish with no data handed the stamp %v", s)
	}
	p.publish(`{"topic":"a","event":"ping","data":{"secret":1}}`)
	if msg := p.nextEvent(2 * time.Second); msg != `{"topic":"a","event":"ping"}` {
		t.Fatalf("got %s: the browser's data was relayed past a stamp that returned none", msg)
	}
}

// the failure direction: a message nobody vouched for reaches nobody. What
// the stamp returns is relayed only if it is what a subscriber can receive
func TestOnPublishDropsWhatCannotBeRelayedAndSaysSoOnce(t *testing.T) {
	for _, tc := range []struct {
		name, logged string
		stamp        PublishStamp
	}{
		{"not json", "not json", func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
			return json.RawMessage(`{"user":`), true
		}},
		{"two values", "not json", func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
			return json.RawMessage(`1 2`), true
		}},
		{"too large", "over the", func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
			return json.RawMessage(`"` + strings.Repeat("a", wsMaxMessage) + `"`), true
		}},
		// under the limit alone, over it once the topic and the event are
		// written around it: the limit is the message's
		{"too large as a message", "over the", func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
			return json.RawMessage(`"` + strings.Repeat("a", wsMaxMessage-2) + `"`), true
		}},
		// json.Valid lets these through, and a browser closes its socket on them
		{"a string that is not utf-8", "not json", func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
			return json.RawMessage("\"a\xffb\""), true
		}},
		{"a string cut inside a character", "not json", func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
			return json.RawMessage("\"caf\xc3\""), true
		}},
		{"a panic", "panicked: the store is down", func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
			panic("the store is down")
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resetTopicChecks(t)
			var logged syncBuffer
			log.SetOutput(&logged)
			defer log.SetOutput(os.Stderr)
			broken := true
			OnPublish(func(r *http.Request, topic, event string, data json.RawMessage) (json.RawMessage, bool) {
				if event == "sentinel" || !broken {
					return data, true
				}
				return tc.stamp(r, topic, event, data)
			})
			_, base := startRelay(t, nil)
			p := joinRelay(t, base, "topics=a")
			q := joinRelay(t, base, "topics=a")
			q.awaitCount("a", 2, 2*time.Second)
			p.awaitCount("a", 2, 2*time.Second)
			for range 3 {
				p.publish(`{"topic":"a","event":"bad","data":1}`)
			}
			sentinel := `{"topic":"a","event":"sentinel"}`
			p.publish(sentinel)
			if got := q.nextEvent(2 * time.Second); got != sentinel {
				t.Fatalf("the other subscriber was sent %.80s before the sentinel", got)
			}
			if got := p.nextEvent(2 * time.Second); got != sentinel {
				t.Fatalf("the sender's socket was not kept: %.80s", got)
			}
			if n := strings.Count(logged.String(), "dropped: "); n != 1 || !strings.Contains(logged.String(), tc.logged) {
				t.Errorf("want one line saying %q, got %d:\n%.400s", tc.logged, n, logged.String())
			}
		})
	}
}

// only a browser's publish, only after CanPublish, only on a topic the socket
// holds, never the relay's own count, never Go's Push
func TestOnPublishIsAskedOnlyAboutWhatABrowserMayPublish(t *testing.T) {
	resetTopicChecks(t)
	var asked atomic.Int32
	CanPublish(func(_ *http.Request, topic string) bool { return topic != "ro" })
	OnPublish(func(_ *http.Request, _, _ string, data json.RawMessage) (json.RawMessage, bool) {
		asked.Add(1)
		return data, true
	})
	relay, base := startRelay(t, nil)
	withProcessRelay(t, relay)
	p := joinRelay(t, base, "topics=a,ro")
	p.awaitCount("ro", 1, 2*time.Second)
	p.publish(`{"topic":"ro","event":"write"}`)
	p.publish(`{"topic":"elsewhere","event":"write"}`)
	p.publish(`{"topic":"a","event":"__count","data":99}`)
	p.publish(`not json`)
	if err := Push("a", "from-go", 1); err != nil {
		t.Fatal(err)
	}
	if got := p.nextEvent(2 * time.Second); got != `{"topic":"a","event":"from-go","data":1}` {
		t.Fatalf("got %s", got)
	}
	if n := asked.Load(); n != 0 {
		t.Fatalf("the stamp was asked %d times about messages no browser may publish, and about Go's own", n)
	}
	p.publish(`{"topic":"a","event":"ok"}`)
	if got := p.nextEvent(2 * time.Second); got != `{"topic":"a","event":"ok"}` {
		t.Fatalf("got %s", got)
	}
	if n := asked.Load(); n != 1 {
		t.Fatalf("asked %d times for one publish", n)
	}
}

func TestOnPublishIsRegisteredOnceAndNeverNil(t *testing.T) {
	resetTopicChecks(t)
	mustPanic := func(what string, f func()) {
		t.Helper()
		defer func() {
			if p := recover(); p == nil || !strings.Contains(p.(string), what) {
				t.Fatalf("want a panic saying %q, got %v", what, p)
			}
		}()
		f()
	}
	mustPanic("nil stamp", func() { OnPublish(nil) })
	pass := func(_ *http.Request, _, _ string, data json.RawMessage) (json.RawMessage, bool) { return data, true }
	OnPublish(pass)
	mustPanic("already registered", func() { OnPublish(pass) })
}

// the largest message a stamp may make is relayed whole, and it is a
// message: a frame no larger than a client accepts
func TestOnPublishRelaysUpToTheSizeOfAMessage(t *testing.T) {
	resetTopicChecks(t)
	envelope := len(`{"topic":"a","event":"big","data":""}`)
	OnPublish(func(*http.Request, string, string, json.RawMessage) (json.RawMessage, bool) {
		return json.RawMessage(`"` + strings.Repeat("a", wsMaxMessage-envelope) + `"`), true
	})
	_, base := startRelay(t, nil)
	p := joinRelay(t, base, "topics=a")
	p.awaitCount("a", 1, 2*time.Second)
	p.publish(`{"topic":"a","event":"big"}`)
	if got := p.nextEvent(5 * time.Second); len(got) != wsMaxMessage {
		t.Fatalf("got a message of %d bytes, want exactly the %d a message may be", len(got), wsMaxMessage)
	}
}
