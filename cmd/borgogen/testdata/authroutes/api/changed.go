package api

import "github.com/LuigiDavideMicca/borgo/v2"

// Every Auth here is declared with a literal that says Me, and answers Staff
// at run time: its Principal is replaced by a road the literal does not show.
// Found by the verifier of this step; each must stay unknown.

func me(u User) any    { return Me{UserID: u.ID} }
func staff(u User) any { return Staff{UserID: u.ID} }

var aliased = borgo.Auth[User]{Principal: me}
var helped = borgo.Auth[User]{Principal: me}
var starred = &borgo.Auth[User]{Principal: me}
var ranged = borgo.Auth[User]{Principal: me}
var copied = borgo.Auth[User]{Principal: me}

// another package can assign to it, and this generator reads only this one
var Exported = borgo.Auth[User]{Principal: me}

// no Principal in the literal, and one by the time it serves
var filled = borgo.Auth[User]{}

func configure(a *borgo.Auth[User]) { a.Principal = staff }

// read, never written: the literal still says what runs
var read = borgo.Auth[User]{Principal: me}

func init() {
	p := &aliased
	p.Principal = staff
	configure(&helped)
	*starred = borgo.Auth[User]{Principal: staff}
	for _, ranged = range []borgo.Auth[User]{{Principal: staff}} {
	}
	other := copied
	_ = other
	q := &filled
	q.Principal = me
	_ = read.Principal
	_ = (read).Hasher

	borgo.Handle("POST /api/changed/aliased", aliased.LoginHandler)
	borgo.Handle("POST /api/changed/helped", helped.LoginHandler)
	borgo.Handle("POST /api/changed/starred", starred.LoginHandler)
	borgo.Handle("POST /api/changed/ranged", ranged.LoginHandler)
	borgo.Handle("POST /api/changed/copied", copied.LoginHandler)
	borgo.Handle("POST /api/changed/exported", Exported.LoginHandler)
	borgo.Handle("POST /api/changed/filled", filled.LoginHandler)
	borgo.Handle("POST /api/changed/read", read.LoginHandler)
}
