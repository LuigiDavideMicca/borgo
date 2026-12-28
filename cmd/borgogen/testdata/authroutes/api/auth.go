package api

import (
	"context"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Hash     string `json:"hash"`
}

// what the session carries, and what the handlers answer with
type Me struct {
	UserID   int64  `json:"userId"`
	Username string `json:"username"`
}

type Staff struct {
	UserID int64  `json:"userId"`
	Desk   string `json:"desk"`
}

type Form struct {
	borgo.Credentials
	Email string `json:"email"`
}

// no Principal: the user is the principal
var plain = borgo.Auth[User]{}

// a literal function with one return
var mapped = borgo.Auth[User]{
	Principal: func(u User) any {
		return Me{UserID: u.ID, Username: u.Username}
	},
}

func staffOrMe(u User) any {
	if u.Username == "desk" {
		return Staff{UserID: u.ID, Desk: "front"}
	}
	// a closure's return is its own, and is not this function's
	_ = func() any { return 3 }
	return Me{UserID: u.ID, Username: u.Username}
}

// a named function with two shapes, held behind a pointer
var either = &borgo.Auth[User]{Principal: staffOrMe}

// one return that is already an interface: decided at run time, and the
// other return's type is then no description of the route
var opaque = borgo.Auth[User]{
	Principal: func(u User) any {
		if u.ID == 0 {
			return Me{UserID: u.ID}
		}
		var v any = Staff{UserID: u.ID}
		return v
	},
}

// set after the literal: what the literal says is not what runs
var late = borgo.Auth[User]{}

func built() *borgo.Auth[User] { return &borgo.Auth[User]{} }

// built by a call: there is no literal to read
var fromCall = built()

func init() {
	late.Principal = func(u User) any { return Staff{UserID: u.ID} }

	borgo.Handle("POST /api/plain/login", plain.LoginHandler)
	borgo.Handle("POST /api/plain/register", plain.RegisterHandler)
	borgo.Handle("POST /api/plain/logout", plain.LogoutHandler)

	borgo.Handle("POST /api/mapped/login", mapped.LoginHandler)
	borgo.Handle("POST /api/mapped/signup", borgo.Signup(&mapped, func(ctx context.Context, form Form, hash string) (User, error) {
		return User{Username: form.Username}, nil
	}))
	// wrapped as any handler may be
	borgo.Handle("POST /api/mapped/wrapped", borgo.Authed(http.HandlerFunc((mapped.LoginHandler))))

	borgo.Handle("POST /api/either/login", either.LoginHandler)
	borgo.Handle("POST /api/opaque/login", opaque.LoginHandler)
	borgo.Handle("POST /api/late/login", late.LoginHandler)
	borgo.Handle("POST /api/call/login", fromCall.LoginHandler)

	local := borgo.Auth[User]{}
	borgo.Handle("POST /api/local/login", local.LoginHandler)
}
