// Package forms holds a form whose Validate lives outside api/.
package forms

import "github.com/LuigiDavideMicca/borgo/v2"

type Elsewhere struct {
	Name string `json:"name"`
}

func (f Elsewhere) Validate() error {
	bad := borgo.Invalid{}
	if f.Name == "" {
		bad["name"] = "a name is needed"
	}
	return bad.OrNil()
}
