package db

import (
	"log"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"tasks/env"
)

var DB *gorm.DB

func Connect() {
	// env.ts declares DB_PATH and its default; env/env.gen.go reads it
	// with the same rules, so the default lives in one place
	var err error
	// sqlite has one writer at a time: two concurrent writes answered
	// "database is locked" and a 500 (found by the 1.4 stability soak). One
	// connection queues them in the pool instead, and busy_timeout, as
	// docs/database.md opens it, waits for another process holding the file
	DB, err = gorm.Open(sqlite.Open("file:"+env.Must().DB_PATH+"?_pragma=busy_timeout(5000)"), &gorm.Config{})
	if err != nil {
		log.Fatal("can't open database: ", err)
	}
	conn, err := DB.DB()
	if err != nil {
		log.Fatal("can't open database: ", err)
	}
	conn.SetMaxOpenConns(1)
}

func Migrate(models ...any) {
	if err := DB.AutoMigrate(models...); err != nil {
		log.Fatal("migration failed: ", err)
	}
}
