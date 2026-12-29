package h1

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/deeppush/h2"
)

type POne struct {
	N int `json:"n"`
}

func One() {
	borgo.Push("chain", "one", POne{})
	h2.Two()
}
