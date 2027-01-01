package main

import (
	"context"
	"log"
	"os"

	"github.com/LuigiDavideMicca/borgo/v2"

	_ "{{name}}/api"
	"{{name}}/db"
	"{{name}}/env"
)

func main() {
	// `borgo migrate status` and `borgo migrate up`: this binary holds the
	// migrations, so it answers them, and serves nothing
	if len(os.Args) > 1 && os.Args[1] == "migrate" {
		os.Exit(db.Command(context.Background(), env.Must().DB_PATH, os.Args[2:], os.Stdout))
	}

	// env/env.gen.go is written from env.ts by borgo build and borgo dev:
	// DB_PATH and its default are declared there once. The schema is current
	// before anything is served
	if err := db.Open(context.Background(), env.Must().DB_PATH); err != nil {
		log.Fatal(err)
	}

	// this app signs session cookies, and its key lives in .env, generated for
	// this app alone when it was scaffolded. There is deliberately no fallback
	// here: a key compiled into the source is a key every reader has, and one
	// derived from the app's name is public. Outside borgo dev, borgo refuses
	// to start an app that uses sessions without SESSION_SECRET rather than
	// signing with nothing.
	borgo.Serve()
}
