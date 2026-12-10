package borgo

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
)

// The link between a mirror (mirror.go) and its origin, the origin's half:
// a request that carries the key both were given is a mirror's, and what it
// states about the visitor - the address, the scheme - is believed; a
// request that carries anything else under those names is a client's, and
// the names are deleted before anything reads them. The purges of
// borgo.Revalidate reach the mirrors named in BORGO_MIRRORS with the same
// key.

const (
	mirrorKeyEnv     = "BORGO_MIRROR_KEY"
	mirrorTargetsEnv = "BORGO_MIRRORS"

	// the key both sides were given; never logged
	mirrorKeyHeader = "X-Borgo-Mirror-Key"
	// the visitor's address, as the mirror read it under its own
	// BORGO_TRUSTED_PROXIES
	mirrorClientHeader = "X-Borgo-Mirror-Client"
	// the scheme the visitor used to reach the mirror
	mirrorProtoHeader = "X-Borgo-Mirror-Proto"
	// what the mirror did with a request, to the visitor: hit, stale, miss,
	// bypass, error
	mirrorStateHeader = "X-Borgo-Mirror"
	// what the origin tells a mirror of a cached page's query: the names the
	// page declared (cacheQuery), separated by commas, or "-" for a page
	// that reads none. Said to a mirror alone, and the mirror keeps it to itself
	mirrorQueryHeader = "X-Borgo-Mirror-Query"
	// where a mirror takes a purge
	mirrorPurgePath = "/__borgo/mirror/purge"
	// the shortest key either side accepts: the floor of the internal key
	mirrorKeyMin = internalKeyMinLen
)

// mirrorKeyFromEnv reads BORGO_MIRROR_KEY, a mirror's own key: "" when
// unset. Its value is never part of a refusal.
func mirrorKeyFromEnv() (string, error) {
	return mirrorKeyValue(mirrorKeyEnv)
}

// mirrorKeyValue reads one key variable: at least mirrorKeyMin bytes, no
// space or line break, refused by name and never by value
func mirrorKeyValue(name string) (string, error) {
	key := os.Getenv(name)
	if key == "" {
		return "", nil
	}
	if len(key) < mirrorKeyMin || strings.ContainsAny(key, "\r\n\x00 \t") {
		return "", fmt.Errorf("borgo: %s must be at least %d bytes with no spaces or line breaks (openssl rand -base64 48; the value is not shown)", name, mirrorKeyMin)
	}
	return key, nil
}

// mirrorTarget is one mirror an origin knows: its name, where its purges go,
// and its own key, which is how the origin tells its requests from anybody's
type mirrorTarget struct {
	name, url, key string
}

// a mirror's name: what its key variable is named after, and what the
// origin's log says a request came through
var mirrorNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_]{0,31}$`)

// mirrorKeyVar is the variable that holds one mirror's key on the origin
func mirrorKeyVar(name string) string {
	return mirrorKeyEnv + "_" + strings.ToUpper(name)
}

// mirrorTargetsFromEnv reads BORGO_MIRRORS, the mirrors of this origin:
// name=origin pairs, comma separated, each origin https - or http to this
// machine alone, as a purge template's url - since its key goes with every
// purge. Each mirror's key is in BORGO_MIRROR_KEY_<NAME>, never in the list,
// so a list printed or logged holds no secret; revoking a mirror is taking
// its entry out. Two mirrors with one key are refused: the origin could not
// tell them apart. BORGO_MIRROR_KEY is a mirror's own key, and on an origin
// it is refused rather than read as a key for every mirror.
func mirrorTargetsFromEnv() ([]mirrorTarget, error) {
	raw := os.Getenv(mirrorTargetsEnv)
	if os.Getenv(mirrorOfEnv) == "" && os.Getenv(mirrorKeyEnv) != "" {
		return nil, fmt.Errorf("borgo: %s is a mirror's own key, and this is not a mirror (%s is unset): on the origin each mirror has a key of its own, %s=mad=https://mad.example.com with %s", mirrorKeyEnv, mirrorOfEnv, mirrorTargetsEnv, mirrorKeyVar("mad"))
	}
	if raw == "" {
		return nil, nil
	}
	if err := envTextRefusal(mirrorTargetsEnv, raw); err != nil {
		return nil, err
	}
	var out []mirrorTarget
	names := map[string]bool{}
	keys := map[string]string{}
	for _, part := range strings.Split(raw, ",") {
		name, origin, ok := strings.Cut(strings.TrimSpace(part), "=")
		name = strings.TrimSpace(name)
		if !ok || !mirrorNameRe.MatchString(name) {
			return nil, fmt.Errorf("borgo: %s: %q is not a mirror (want name=origin, mad=https://mad.example.com; a name of lowercase letters, digits and _)", mirrorTargetsEnv, strings.TrimSpace(part))
		}
		if names[name] {
			return nil, fmt.Errorf("borgo: %s names the mirror %q twice", mirrorTargetsEnv, name)
		}
		names[name] = true
		o, err := parseOrigin(mirrorTargetsEnv, strings.TrimSpace(origin))
		if err != nil {
			return nil, err
		}
		if !secureOrLoopback(o) {
			return nil, fmt.Errorf("borgo: %s: %q is http to another machine: the key goes with every purge, so a mirror is reached over https (http to this machine alone)", mirrorTargetsEnv, o)
		}
		keyVar := mirrorKeyVar(name)
		key, err := mirrorKeyValue(keyVar)
		if err != nil {
			return nil, err
		}
		if key == "" {
			return nil, fmt.Errorf("borgo: %s names the mirror %q and %s, its key, is not set (openssl rand -base64 48, and the same value as BORGO_MIRROR_KEY on that mirror)", mirrorTargetsEnv, name, keyVar)
		}
		if other, taken := keys[key]; taken {
			return nil, fmt.Errorf("borgo: %s and %s are the same key: each mirror has its own, or the origin cannot tell which one asked, nor revoke one alone", mirrorKeyVar(other), keyVar)
		}
		keys[key] = name
		out = append(out, mirrorTarget{name: name, url: o, key: key})
	}
	return out, nil
}

// secureOrLoopback: an origin a secret may be sent to
func secureOrLoopback(origin string) bool {
	if strings.HasPrefix(origin, "https://") {
		return true
	}
	host := strings.TrimPrefix(origin, "http://")
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return loopbackHost(strings.Trim(host, "[]"))
}

// mirrorFacts is what a mirror stated about the visitor, past the key
type mirrorFacts struct {
	// "http" or "https"; "" when the mirror said nothing (its own probe)
	proto string
	// the mirror whose key the request carried, as BORGO_MIRRORS names it
	name string
}

type mirrorFactsKey struct{}

// fromMirror is what a mirror stated, nil for a request of anybody else
func fromMirror(r *http.Request) *mirrorFacts {
	f, _ := r.Context().Value(mirrorFactsKey{}).(*mirrorFacts)
	return f
}

// the headers by which a peer states something about the client, believed
// from a trusted proxy: a mirror's request carries the visitor's own
// spellings of them, forwarded, and the address the mirror states may be one
// the origin trusts (the mirror's own load balancer, unlisted there). They
// go, so the mirror's word is the only one.
var mirrorUnbelieved = []string{
	"X-Forwarded-For", "X-Forwarded-Proto", "X-Forwarded-Host", "Forwarded", "X-Real-Ip", requestIDHeader,
}

// acceptMirrors is the outermost layer of the origin's public port. With no
// mirror configured the mirror's names are deleted and nothing else changes.
// With some, a request that presents the key of one of them is that mirror's:
// the visitor's address becomes the request's, its scheme the one schemeOf
// answers, and the mirror's name is recorded. A request that presents no
// listed key is refused - a mirror misconfigured or revoked should be loud,
// and a guess should learn nothing.
func acceptMirrors(mirrors []mirrorTarget, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stated := r.Header.Get(mirrorKeyHeader)
		client := r.Header.Get(mirrorClientHeader)
		proto := r.Header.Get(mirrorProtoHeader)
		r.Header.Del(mirrorKeyHeader)
		r.Header.Del(mirrorClientHeader)
		r.Header.Del(mirrorProtoHeader)
		if len(mirrors) == 0 || (stated == "" && client == "" && proto == "") {
			next.ServeHTTP(w, r)
			return
		}
		// every key is compared, whichever matched: how long the comparison
		// took says nothing of which one, or of how many there are before it
		name := ""
		for _, m := range mirrors {
			if keysEqual(stated, m.key) {
				name = m.name
			}
		}
		if stated == "" || name == "" {
			log.Printf("borgo: refused %s %q from %s: it names a mirror without the key of one %s lists", r.Method, r.URL.Path, r.RemoteAddr, mirrorTargetsEnv)
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		facts := &mirrorFacts{name: name}
		switch proto {
		case "":
		case "http", "https":
			facts.proto = proto
		default:
			http.Error(w, "a mirror stated a scheme that is not http or https", http.StatusBadRequest)
			return
		}
		r = r.WithContext(context.WithValue(r.Context(), mirrorFactsKey{}, facts))
		if client != "" {
			ip := net.ParseIP(client)
			if ip == nil {
				http.Error(w, "a mirror stated a client that is not an address", http.StatusBadRequest)
				return
			}
			r.RemoteAddr = net.JoinHostPort(ip.String(), "0")
		}
		for _, h := range mirrorUnbelieved {
			r.Header.Del(h)
		}
		if c := countrySettings.Load(); c != nil && c.header != "" {
			r.Header.Del(c.header)
		}
		next.ServeHTTP(w, r)
	})
}

// --- purges out to the mirrors ---------------------------------------------

// mirrorPurgeReaches is purgeReaches for a page a mirror asked for: every
// invalidation reaches the mirrors, and - with BORGO_CDN on, where a cdn may
// sit in front of a mirror too - the cdn as well. Only then is a manual page
// given to a mirror, which keeps it a day.
func mirrorPurgeReaches(cdn, tagged bool) bool {
	return mirrorsCovered.Load() && (!cdn || purgeReaches(tagged))
}

// mirrorPurgeBody is what a mirror is sent: the purge as OnPurge sees it
type mirrorPurgeBody = Purge

// mirrorPurgeRequests is one request per mirror for one purge, each carrying
// that mirror's own key and not the cdn's secret
func mirrorPurgeRequests(mirrors []mirrorTarget, p Purge) []purgeRequest {
	if len(mirrors) == 0 {
		return nil
	}
	body, err := json.Marshal(mirrorPurgeBody(p))
	if err != nil {
		return nil
	}
	out := make([]purgeRequest, 0, len(mirrors))
	for _, m := range mirrors {
		out = append(out, purgeRequest{
			method: http.MethodPost, url: m.url + mirrorPurgePath, body: string(body),
			headerName: mirrorKeyHeader, headerValue: m.key,
		})
	}
	return out
}
