package api

import "github.com/LuigiDavideMicca/borgo/v2"

func notify(id string) {
	//borgo:topic channel/{id}
	borgo.Push("channel/"+id, "created", 1)
}
