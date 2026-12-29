package api

import "github.com/LuigiDavideMicca/borgo/v2"

func notify(id string) {
	//borgo:topic a}id:{id}
	borgo.Push("a:"+id, "e", 1)
}
