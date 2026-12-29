package api

import "github.com/LuigiDavideMicca/borgo/v2"

func literal() {
	//borgo:topic user:{id}
	borgo.PushEach([]string{"a", "b"}, "e", 1)
}
