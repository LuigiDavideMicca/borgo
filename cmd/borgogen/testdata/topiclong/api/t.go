package api

import "github.com/LuigiDavideMicca/borgo/v2"

func notify(id string) {
	//borgo:topic xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx{id}
	borgo.Push("x"+id, "e", 1)
}
