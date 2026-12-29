package h3

import (
	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen/testdata/deeppush/h4"
)

type PThree struct {
	N int `json:"n"`
}

func Three() {
	borgo.Push("chain", "three", PThree{})
	h4.Four()
}
