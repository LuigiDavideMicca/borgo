package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// mirror that fails does not keep it from the other mirrors.
func TestOneSitesRefusedPurgeDoesNotKeepItFromTheOtherSites(t *testing.T) {
	bootSites(t, nil)
	var mu sync.Mutex
	var asked []string
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := r.URL.Query().Get("url")
		mu.Lock()
		asked = append(asked, u)
		mu.Unlock()
		// the zone of this key holds one of the two sites
		if strings.HasPrefix(u, "https://smart-state.example") {
			http.Error(w, "not a url of this zone", http.StatusBadRequest)
			return
		}
		w.WriteHeader(200)
	}))
	defer cdn.Close()
	t.Setenv(mirrorTargetsEnv, "")
	cfg := purgeEnv(t, map[string]string{purgePathEnv: "POST " + cdn.URL + "/purge?url={url}"})
	if len(cfg.origins) != 2 {
		t.Fatalf("origins %q", cfg.origins)
	}
	_ = cfg.send(context.Background(), Purge{Kind: purgeKindPath, Value: "/news"})
	mu.Lock()
	defer mu.Unlock()
	if len(asked) != 2 {
		t.Errorf("the cdn was asked to purge %q: the react site's copy of /news was never purged", asked)
	}
}

// BORGO_SITE pins the process to one site: it keeps that site's copies and
// no other's, so a purge by url goes to that site's origin alone
func TestAPinnedSitePurgesItsOwnOriginAlone(t *testing.T) {
	t.Setenv("BORGO_HOSTS", "")
	t.Setenv("BORGO_ORIGIN", "")
	t.Setenv("BORGO_SITE", "react")
	site, err := siteFromBuild(writeSite(t, map[string]any{"sites": siteList}))
	if err != nil || site.rules.sites == nil {
		t.Fatalf("%+v %v", site, err)
	}
	t.Cleanup(func() { processSites.Store(nil) })
	t.Setenv(mirrorTargetsEnv, "")
	cfg := purgeEnv(t, map[string]string{purgePathEnv: "POST https://cdn.example/purge?url={url}"})
	if len(cfg.origins) != 1 || cfg.origins[0] != site.rules.sites.origins["react"] {
		t.Errorf("a process pinned to react purges at %q", cfg.origins)
	}
}
