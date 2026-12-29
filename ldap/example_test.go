package ldap_test

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/LuigiDavideMicca/borgo/ldap/v2"
)

func Example() {
	directory, err := ldap.New(ldap.Config{
		URL:    "ldaps://dc.example.com",
		BindDN: "cn=app,ou=services,dc=example,dc=com", BindPassword: "from the environment",
		UserBase: "ou=people,dc=example,dc=com", UserFilter: "(uid={username})",
		GroupAttr: "memberOf",
	})
	if err != nil {
		log.Fatal(err)
	}
	person, err := directory.Authenticate(context.Background(), "ada", "her password")
	switch {
	case errors.Is(err, ldap.ErrInvalid):
		fmt.Println("wrong name or password")
	case err != nil:
		fmt.Println("the directory does not answer: try again later")
	default:
		fmt.Println(person.ID, person.Email, person.Groups)
	}
}
