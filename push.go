package borgo

import (
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
)

// the relay of this process: built by Serve for the public port, or by
// Realtime for an embedder, and read by every Push
var processRelay atomic.Pointer[wsRelay]

// Push publishes an event to every browser subscribed to a websocket topic
// (see the subscribe helper in the borgo npm package). The relay lives in
// this process since 0.30: a push is a call, not a request, and there is no
// front server to reach, no key to share, and no network for the key to
// cross. An event no subscriber can ever receive is an error - a topic no
// handshake could name, or an event over the largest message a socket may
// carry - and an event on a topic nobody holds right now is delivered to
// nobody, and is not.
//
// Called with literal topic and event strings, borgogen records T in the
// generated event map and the browser's subscribe callback for that topic is
// typed with it. A dynamic topic or event name stays out of the map: the push
// still happens, the browser side stays untyped.
func Push[T any](topic, event string, data T) error {
	if err := noTenantNamed("Push", "PushIn"); err != nil {
		return err
	}
	relay := processRelay.Load()
	if relay == nil {
		return fmt.Errorf("borgo.Push: no relay in this process: borgo.Serve mounts one at /ws, and a server of your own mounts borgo.Realtime() there")
	}
	if send := fanOut.Load(); send != nil {
		// judged here as it would be at delivery: an event no socket could
		// carry is refused before it crosses the bus
		raw, _, err := relay.encodeEvent(topic, event, data)
		if err != nil {
			return err
		}
		return (*send)(topic, event, raw)
	}
	return relay.publishEvent(topic, event, data)
}

// PushEach is Push of one event on many topics - a word to each member of a
// room, on a topic of their own: the data is encoded once, and a topic no
// socket of this process holds costs a look at a map.
//
// Every topic is judged first: one that nobody could hold is an error, and
// none is told. With a FanOut set, each topic is handed to it, held here or
// not, since another instance may hold it; the first that fails ends the call
// with its error, and the topics after it are not told.
func PushEach[T any](topics []string, event string, data T) error {
	if err := noTenantNamed("PushEach", "PushEachIn"); err != nil {
		return err
	}
	relay := processRelay.Load()
	if relay == nil {
		return fmt.Errorf("borgo.PushEach: no relay in this process: borgo.Serve mounts one at /ws, and a server of your own mounts borgo.Realtime() there")
	}
	if len(topics) == 0 {
		return nil
	}
	raw, err := relay.encodeForEach(topics, event, data)
	if err != nil {
		return err
	}
	send := fanOut.Load()
	if send == nil {
		relay.publishEach(topics, event, raw)
		return nil
	}
	for _, topic := range topics {
		if err := (*send)(topic, event, raw); err != nil {
			return err
		}
	}
	return nil
}

// Realtime is the websocket relay as an http.Handler, for an app that mounts
// borgo's handlers on a server of its own: mount it at /ws, behind whatever
// guards that server puts in front of the api, and borgo.Push reaches its
// subscribers. Serve mounts the same relay itself. The one relay per
// process: a second call returns the first.
func Realtime() http.Handler {
	if relay := processRelay.Load(); relay != nil {
		return relay
	}
	opts, err := wsRelayOptionsFromEnv(nil)
	if err != nil {
		// an embedder's environment is judged by CheckEnv as Serve's is; here
		// the refusal is a handler that says why, since there is no boot to stop
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		})
	}
	relay := newWSRelay(opts)
	if !processRelay.CompareAndSwap(nil, relay) {
		return processRelay.Load()
	}
	return relay
}

// wsRelayOptionsFromEnv is what the relay needs from the environment: the
// trusted proxies (for the scheme an Origin is compared against), the
// no-Origin switch, and whether this is a dev run.
func wsRelayOptionsFromEnv(security *securityConfig) (wsRelayOptions, error) {
	// the 101 is written to the hijacked socket, past every wrapper that adds
	// the security headers: the relay adds them itself, from the server's
	// config when it has one and from the environment otherwise
	if security == nil {
		var err error
		if security, err = securityFromEnv(); err != nil {
			return wsRelayOptions{}, err
		}
	}
	trusted, err := trustedProxies()
	if err != nil {
		return wsRelayOptions{}, err
	}
	allowNoOrigin, err := wsAllowNoOriginFromEnv()
	if err != nil {
		return wsRelayOptions{}, err
	}
	dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV"))
	return wsRelayOptions{security: security, trusted: trusted, allowNoOrigin: allowNoOrigin, dev: dev}, nil
}

// mountRelay makes the process's relay from the environment, once, and hands
// it to whoever serves /ws. Serve calls it; an embedder gets the same through
// Realtime.
func mountRelay(security *securityConfig) (*wsRelay, error) {
	if relay := processRelay.Load(); relay != nil {
		return relay, nil
	}
	opts, err := wsRelayOptionsFromEnv(security)
	if err != nil {
		return nil, err
	}
	relay := newWSRelay(opts)
	if !processRelay.CompareAndSwap(nil, relay) {
		return processRelay.Load(), nil
	}
	return relay, nil
}

// retiredPushEnv refuses the variables of the push road that is gone. Through
// 0.22 a push was a request to the front server, and these named the key
// it carried and the road without one; since 0.30 the relay is in the
// process and a push is a call. A deployment upgraded with them still set
// would run on a rule that no longer exists - a key that authorizes nothing
// - so the boot stops and says which, rather than the operator trusting a
// key nobody reads. FRONT_URL, which named the front server, is not here:
// the name is an app's to declare now, on both halves (env.ts says the
// same), and a value left over from 0.22 is a url nothing posts to.
func retiredPushEnv() error {
	var set []string
	for _, name := range []string{"BORGO_PUSH_KEY", "BORGO_PUSH_INSECURE"} {
		if os.Getenv(name) != "" {
			set = append(set, name)
		}
	}
	if len(set) == 0 {
		return nil
	}
	verb := "are"
	if len(set) == 1 {
		verb = "is"
	}
	return fmt.Errorf("borgo: %s %s retired in 0.30: borgo.Push publishes inside this process, and the relay answers /ws on the public port - there is no key to share and nothing to post to. Unset %s (docs/migration-0.30.md)",
		strings.Join(set, ", "), verb, strings.Join(set, ", "))
}

// Revalidate drops the page cache's copy of a page that declared
// `export const revalidate`. The natural call site is the handler that just
// wrote the data the page renders. An exact path drops the page and its
// query variants; a trailing star drops the prefix: Revalidate("/blog/*").
// Where a cdn keeps the page too (BORGO_CDN_PURGE_*, OnPurge), a purge of the
// same path follows, sent after this returns.
// In dev there is no cache and the call is a no-op, so application code
// behaves the same in both modes; so is it in an api with no pages.
func Revalidate(path string) error {
	if err := noTenantNamed("Revalidate", "RevalidateIn"); err != nil {
		return err
	}
	// refused before either branch: a call that names no page answered nil
	// in front mode, where a blank path or one without its slash matches no
	// key, while the same call in dev was an error
	if strings.TrimSpace(path) == "" {
		return fmt.Errorf("borgo.Revalidate: an empty path names no page")
	}
	if !strings.HasPrefix(path, "/") {
		return fmt.Errorf("borgo.Revalidate: %q is not a path: a page is named as it is requested, starting with /", path)
	}
	if revalidatePath(path) == "/*" {
		purges.note("", "")
	}
	if i := localIsr(); i != nil {
		i.invalidatePath(path)
	}
	// and to the cdn, when one is told: after the local drop, never waited on
	purgePath(path)
	return nil
}

// purgePath tells the cdn and the mirrors what Revalidate dropped here
func purgePath(path string) {
	if p := revalidatePath(path); strings.HasSuffix(p, "*") {
		emitPurge(purgeKindPrefix, strings.TrimSuffix(p, "*"))
		// "/blog/*" drops /blog itself here (pathMatchesKey), and a prefix
		// of /blog/ at the cdn does not: the page under the bare name is
		// purged by its path
		if base := strings.TrimSuffix(p, "/*"); base != p {
			if base == "" {
				base = "/"
			}
			emitPurge(purgeKindPath, base)
		}
	} else {
		emitPurge(purgeKindPath, p)
	}
}

// RevalidateTag drops every cached page that listed the tag in its `tags`
// export - one call from the handler that wrote the posts, and every page
// depending on them re-renders on its next request.
func RevalidateTag(tag string) error {
	if err := noTenantNamed("RevalidateTag", "RevalidateTagIn"); err != nil {
		return err
	}
	if normalizeTag(tag) == "" {
		return fmt.Errorf("borgo.RevalidateTag: an empty tag names no pages")
	}
	purges.note("", normalizeTag(tag))
	if i := localIsr(); i != nil {
		i.invalidateTag(tag)
	}
	emitPurge(purgeKindTag, normalizeTag(tag))
	return nil
}
