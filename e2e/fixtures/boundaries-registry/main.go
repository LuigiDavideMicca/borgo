package main

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

func main() {
	borgo.CanSubscribe(func(_ *http.Request, topic string) bool { return topic == "one" || topic == "two" })
	borgo.Serve()
}
