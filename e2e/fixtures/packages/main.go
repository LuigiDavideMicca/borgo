package main

import (
	"context"
	"database/sql"
	"log"
	"os"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/examples/analytics"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/migrate"
	_ "modernc.org/sqlite"

	_ "packagesapp/api"
)

// An app that mounts a package: the analytics example, under /api/analytics.
// Everything the package adds is here because this file says so - the import
// alone mounts nothing.
func main() {
	ctx := context.Background()
	path := os.Getenv("PACKAGES_DB")
	if path == "" {
		path = "packages.db"
	}
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)")
	if err != nil {
		log.Fatal(err)
	}
	queue := jobs.New(db)
	queue.Backend = jobs.SQLite

	analytics.Mount(borgo.Under("/api/analytics"), analytics.Options{DB: db, Queue: queue, Dialect: migrate.SQLite})

	// the app's own migrations - here the queue's table alone - and, after
	// them, the ones the mounted packages handed over
	migrations := migrate.New(db, fstest.MapFS{"0001_jobs.sql": {Data: []byte(jobs.SchemaSQLite)}}, migrate.SQLite)
	migrations.Sources = borgo.PackageMigrations()
	if len(os.Args) > 1 && os.Args[1] == "migrate" {
		os.Exit(migrations.Command(ctx, os.Args[2:], os.Stdout))
	}
	if _, err := migrations.Up(ctx); err != nil {
		log.Fatal(err)
	}
	// `borgo analytics prune` starts this binary with: package analytics prune
	if code, ran := borgo.PackageCommand(ctx, os.Args[1:], os.Stdout); ran {
		os.Exit(code)
	}
	if err := queue.Start(ctx); err != nil {
		log.Fatal(err)
	}
	borgo.Serve()
}
