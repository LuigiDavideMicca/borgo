package api

import "github.com/LuigiDavideMicca/borgo/v2"

func notify() {
	borgo.Push("live/chat", "created", 1)
}
