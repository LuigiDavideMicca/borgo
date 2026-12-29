package api

import "github.com/LuigiDavideMicca/borgo/v2"

type Said struct {
	Room string `json:"room"`
}

const lobby = "lobby"

// topics written out: each constant one is a key of its own
func constants(s Said) {
	borgo.PushEach([]string{lobby, "hall"}, "said", s)
	// joins the payloads of a Push on the same topic and event
	borgo.Push("hall", "said", "plain")
}

// topics made elsewhere, named by the shape they share
func pattern(members []string, s Said) {
	topics := make([]string, 0, len(members))
	for _, m := range members {
		topics = append(topics, "user:"+m)
	}
	//borgo:topic user:{id}
	borgo.PushEach(topics, "said", s)
}

// some written out and some computed: the directive names the computed ones
func mixed(id string) {
	borgo.PushEach([]string{"staff", "team:" + id}, "seen", 1) //borgo:topic team:{id}
}

// computed, with no directive or an event that is not a constant: untyped,
// as a Push of the same is
func computed(topics []string, event string) {
	borgo.PushEach(topics, "dropped", 1)
	borgo.PushEach([]string{"nowhere"}, event, 1)
	borgo.PushEach([]string{"kept", topics[0]}, "half", true)
}
