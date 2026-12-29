package api

import "github.com/LuigiDavideMicca/borgo/v2"

func notify() {
	//borgo:topic live
	borgo.Push("live", "created", 1)
}
