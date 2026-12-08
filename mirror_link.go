package borgo

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
)

// The link between a mirror (mirror.go) and its origin, the origin's half:
// a request that carries the key both were given is a mirror's, and what it
// states about the visitor - the address, the scheme - is believed; a
// request that carries anything else under those names is a client's, and
// the names are deleted before anything reads them. The purges of
// borgo.Revalidate reach the mirrors named in BORGO_MIRRORS with the same
// key. Provisional, like everything of 1.4's cdn.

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
	// where a mirror takes a purge
	mirrorPurgePath = "/__borgo/mirror/purge"
	// the shortest key either side accepts: the floor of the internal key
	mirrorKeyMin = internalKeyMinLen
)

// mirrorKeyFromEnv reads BORGO_MIRROR_KEY: "" when unset. Its value is never
// part of a refusal.
func mirrorKeyFromEnv() (string, error) {
	key := os.Getenv(mirrorKeyEnv)
	if key == "" {
		return "", nil
	}
	if len(key) < mirrorKeyMin || strings.ContainsAny(key, "\r\n\x00 \t") {
		return "", fmt.Errorf("borgo: %s must be at least %d bytes with no spaces or line breaks (openssl rand -base64 48; the value is not shown)", mirrorKeyEnv, mirrorKeyMin)
	}
	return key, nil
}

// mirrorTargetsFromEnv reads BORGO_MIRRORS, the mirrors a purge is sent to:
// origins, comma separated, each https - or http to this machine alone, as a
// purge template's url - since the key goes with every purge.
func mirrorTargetsFromEnv(key string) ([]string, error) {
	raw := os.Getenv(mirrorTargetsEnv)
	if raw == "" {
		return nil, nil
	}
	if key == "" {
		return nil, fmt.Errorf("borgo: %s names mirrors and %s is not set: a purge is sent with the key the mirrors were given", mirrorTargetsEnv, mirrorKeyEnv)
	}
	var out []string
	for _, part := range strings.Split(raw, ",") {
		o, err := parseOrigin(mirrorTargetsEnv, strings.TrimSpace(part))
		if err != nil {
			return nil, err
		}
		if !secureOrLoopback(o) {
			return nil, fmt.Errorf("borgo: %s: %q is http to another machine: the key goes with every purge, so a mirror is reached over https (http to this machine alone)", mirrorTargetsEnv, o)
		}
		out = append(out, o)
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
// key configured the mirror's names are deleted and nothing else changes.
// With one, a request that presents the right key is a mirror's: the
// visitor's address becomes the request's, its scheme the one schemeOf
// answers. A request that presents a wrong key is refused - a mirror
// misconfigured should be loud, and a guess should learn nothing.
func acceptMirrors(key string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stated := r.Header.Get(mirrorKeyHeader)
		client := r.Header.Get(mirrorClientHeader)
		proto := r.Header.Get(mirrorProtoHeader)
		r.Header.Del(mirrorKeyHeader)
		r.Header.Del(mirrorClientHeader)
		r.Header.Del(mirrorProtoHeader)
		if key == "" || (stated == "" && client == "" && proto == "") {
			next.ServeHTTP(w, r)
			return
		}
		if stated == "" || !keysEqual(stated, key) {
			log.Printf("borgo: refused %s %q from %s: it names a mirror without the key %s gives", r.Method, r.URL.Path, r.RemoteAddr, mirrorKeyEnv)
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		facts := &mirrorFacts{}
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

// mirrorPurgeGap is what an origin that takes mirrors is told at boot when
// its invalidations do not reach them: "" when they do
func mirrorPurgeGap(key string, cfg *purgeConfig, hook bool) string {
	if key == "" || hook || (cfg != nil && len(cfg.mirrors) > 0) {
		return ""
	}
	return "BORGO_MIRROR_KEY is set and BORGO_MIRRORS names no mirror: borgo.Revalidate and RevalidateTag do not reach the mirrors, which keep a page until its s-maxage, and a manual page is not given to them"
}

// mirrorPurgeBody is what a mirror is sent: the purge as OnPurge sees it
type mirrorPurgeBody = Purge

// mirrorPurgeRequests is one request per mirror for one purge, each carrying
// the mirror key and not the cdn's secret
func mirrorPurgeRequests(mirrors []string, key string, p Purge) []purgeRequest {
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
			method: http.MethodPost, url: m + mirrorPurgePath, body: string(body),
			headerName: mirrorKeyHeader, headerValue: key,
		})
	}
	return out
}
