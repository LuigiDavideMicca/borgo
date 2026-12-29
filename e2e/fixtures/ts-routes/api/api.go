package api

import (
	"context"
	"net/http"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Brand struct {
	Name string `json:"name"`
}

type Keys struct{ Billing string }

//borgo:tenant
func TenantByHost(ctx context.Context, host string) (borgo.Tenant[Brand, Keys], error) {
	return TenantByID(ctx, map[string]string{"acme.localhost": "acme", "globex.localhost": "globex"}[host])
}

//borgo:tenant-by-id
func TenantByID(ctx context.Context, id string) (borgo.Tenant[Brand, Keys], error) {
	if id == "" {
		return borgo.Tenant[Brand, Keys]{}, borgo.ErrNoTenant
	}
	return borgo.Tenant[Brand, Keys]{ID: id, Public: Brand{Name: "The " + id}, Private: Keys{Billing: "sk-" + id}}, nil
}

type User struct {
	Name string `json:"name"`
}

var WriteNote = borgo.NewActionOn("notes.write")

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	user, _ := borgo.SubjectAs[User](who)
	return user.Name == "ada" && action == WriteNote && resource != "hidden", nil
}

func ByUser(r *http.Request) string { return r.Header.Get("X-Who") }

// the store of rates in both languages, by its own name
var Kept = borgo.NewMemoryLimitStore()

var Matcher = []string{"/api/go/closed", "/api/ts/closed"}

func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Middleware", "ran")
		if r.Header.Get("X-Open") == "" {
			http.Error(w, "closed", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type Note struct {
	Title string `json:"title" check:"required,max=200"`
}

//borgo:route POST /api/sign-in/{name}
func signIn(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, User{Name: r.PathValue("name")}, time.Hour); err != nil {
		borgo.JSON(w, http.StatusInternalServerError, Note{})
		return
	}
	borgo.JSON(w, http.StatusOK, Note{})
}

// a session that is a text, not an object
//
//borgo:route POST /api/sign-in-word/{name}
func signInWord(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, r.PathValue("name"), time.Hour); err != nil {
		borgo.JSON(w, http.StatusInternalServerError, Note{})
		return
	}
	borgo.JSON(w, http.StatusOK, Note{})
}

//borgo:route GET /api/go/word
func word(w http.ResponseWriter, r *http.Request) {
	name, ok := borgo.GetSession[string](r)
	if !ok {
		borgo.JSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
		return
	}
	borgo.JSON(w, http.StatusOK, name)
}

//borgo:route GET /api/go/files/{path...}
func files(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, map[string]string{"path": r.PathValue("path")})
}

//borgo:route POST /api/go/echo
func echo(w http.ResponseWriter, r *http.Request) {
	in, err := borgo.BindValid[Note](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusOK, in)
}

//borgo:route GET /api/go/me
func me(w http.ResponseWriter, r *http.Request) {
	user, ok := borgo.GetSession[User](r)
	if !ok {
		borgo.JSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
		return
	}
	borgo.JSON(w, http.StatusOK, user)
}

//borgo:route POST /api/go/notes/{id} permit=WriteNote on=id
func note(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, r.PathValue("id")) }

//borgo:route GET /api/go/limited limit=3/1h
func limited(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, 1) }

//borgo:route GET /api/go/limited-by limit=2/1h by=ByUser store=Kept
func limitedBy(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, 1) }

//borgo:route GET /api/go/closed
func closed(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, 1) }

//borgo:route GET /api/go/tenant
func whose(w http.ResponseWriter, r *http.Request) {
	t, _ := borgo.TenantOf(r)
	borgo.JSON(w, http.StatusOK, t.ID)
}

//borgo:route GET /api/go/slow
func slow(w http.ResponseWriter, r *http.Request) {
	time.Sleep(1500 * time.Millisecond)
	borgo.JSON(w, http.StatusOK, 1)
}
