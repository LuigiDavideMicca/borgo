package api

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// Brand is what a page may read of a tenant
type Brand struct {
	Name string   `json:"name"`
	Plan string   `json:"plan"`
	Tags []string `json:"tags"`
}

// Keys is what only Go reads
type Keys struct {
	Billing string
}

type customer = borgo.Tenant[Brand, Keys]

// the app's own table, in memory: a real one is rows
var (
	mu    sync.Mutex
	hosts = map[string]string{"acme.localhost": "acme", "globex.localhost": "globex", "shop.localhost": "acme"}
	rows  = map[string]customer{
		"acme":   {ID: "acme", Public: Brand{Name: "Acme", Plan: "free", Tags: []string{"anvils"}}, Private: Keys{Billing: "sk-acme-private"}, Theme: map[string]string{"--brand": "#aa0011"}},
		"globex": {ID: "globex", Public: Brand{Name: "Globex </script><b>", Plan: "pro", Tags: []string{"domes"}}, Private: Keys{Billing: "sk-globex-private"}, Theme: map[string]string{"--brand": "#0011bb"}},
	}
	down bool
)

//borgo:tenant
func TenantByHost(ctx context.Context, host string) (customer, error) {
	mu.Lock()
	defer mu.Unlock()
	if down {
		return customer{}, errors.New("the store is down")
	}
	one, ok := rows[hosts[host]]
	if !ok {
		return customer{}, borgo.ErrNoTenant
	}
	return one, nil
}

//borgo:tenant-by-id
func TenantByID(ctx context.Context, id string) (customer, error) {
	mu.Lock()
	defer mu.Unlock()
	one, ok := rows[id]
	if !ok {
		return customer{}, borgo.ErrNoTenant
	}
	return one, nil
}

type Visitor struct {
	Name string `json:"name"`
}

type Who struct {
	Tenant string `json:"tenant"`
	// that the private half arrived, and not what it holds
	Paid bool   `json:"paid"`
	User string `json:"user"`
}

//borgo:route GET /api/who
func WhoAmI(w http.ResponseWriter, r *http.Request) {
	t, _ := borgo.TenantOf(r)
	keys, _ := borgo.TenantSecrets[Keys](r.Context())
	user, _ := borgo.GetSession[Visitor](r)
	borgo.JSON(w, http.StatusOK, Who{Tenant: t.ID, Paid: keys.Billing == "sk-"+t.ID+"-private", User: user.Name})
}

//borgo:route POST /api/sign-in
func SignIn(w http.ResponseWriter, r *http.Request) {
	t, _ := borgo.TenantOf(r)
	if err := borgo.SetSession(w, Visitor{Name: "ada of " + t.ID}, time.Hour); err != nil {
		borgo.JSON(w, http.StatusInternalServerError, Done{Error: err.Error()})
		return
	}
	borgo.JSON(w, http.StatusOK, Done{})
}

type Done struct {
	Error string `json:"error"`
}

// Change is the operator's page of a real app: what it writes is the app's own
// table, and borgo.ForgetTenant says that it did. Open here, for the spec
//
//borgo:route POST /api/change
func Change(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mu.Lock()
	switch id := q.Get("id"); q.Get("do") {
	case "move":
		hosts[q.Get("host")] = id
	case "remove":
		delete(rows, id)
	case "add":
		hosts[q.Get("host")] = id
		rows[id] = customer{ID: id, Public: Brand{Name: q.Get("name"), Plan: "free", Tags: []string{}}, Private: Keys{Billing: "sk-" + id + "-private"}}
	case "rename":
		one := rows[id]
		one.Public.Name = q.Get("name")
		rows[id] = one
	case "down":
		down = true
	case "up":
		down = false
	}
	mu.Unlock()
	answer := Done{}
	if err := borgo.ForgetTenant(q["forget"]...); err != nil {
		answer.Error = err.Error()
	}
	borgo.JSON(w, http.StatusOK, answer)
}

var WriteNote = borgo.NewAction("notes.write")

// a permission that depends on the tenant and on nothing else
//
//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	return who.Tenant() == "acme", nil
}
