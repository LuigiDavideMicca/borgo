package main

import (
	"context"
	"log"
	"os"

	"github.com/LuigiDavideMicca/borgo/v2"
	// the AVIF and WebP encoders /_image writes with, as images.ts asks
	_ "github.com/LuigiDavideMicca/borgo/imagecodec/v2"

	"tasks/api"
	"tasks/db"
)

func main() {
	if os.Getenv("SESSION_SECRET") == "" {
		os.Setenv("SESSION_SECRET", "tasks-demo-secret-0123456789abcdef") // demo only: set a real one in production
	}
	db.Connect()
	db.Migrate(&api.Task{}, &api.User{}, &api.Attachment{})
	if err := api.StartContact(context.Background()); err != nil {
		log.Fatal(err)
	}
	borgo.Serve()
}
