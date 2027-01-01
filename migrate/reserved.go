package migrate

import "strings"

// reservedWords is every name a package cannot take: borgo's commands and
// folders, the prefixes of its own tables and of the databases', and the
// names nearly every app already uses for its own. One list with
// RESERVED_PACKAGE_NAMES of packages/borgo/src/packages.ts - a test on each
// side reads the other - so that a name refused where a package is listed
// is refused where it is mounted, and the other way.
const reservedWords = `
borgo app api pages public assets admin internal packages package
dev build start mirror export check deploy pwa doctor docs i18n font indexnow mcp migrate openapi routes compiler upgrade help version test
session sessions user users account accounts auth csrf database db schema public-schema migrations jobs job cron storage mail smtp
node bun npm go port host home path tz lang ci site sites origin trusted render front
pg sqlite tailwind
constructor prototype
`

// why, for the names whose reason is worth more than the general one
var reservedWhy = map[string]string{
	"schema": "schema_migrations is the migrator's own table", "migrations": "it reads as the migrator's own table",
	"borgo": "the name is borgo's", "jobs": "the queue's table is jobs",
	"user": "its tables would read as the app's users", "users": "its tables would read as the app's users",
	"session": "its tables would read as the app's sessions", "sessions": "its tables would read as the app's sessions",
	"app": "the name says the app itself", "api": "the name says the app's own api", "public": "the name is a schema of the database", "pg": "pg_ is the database's own prefix", "sqlite": "sqlite_ is the database's own prefix",
	"tailwind": "the name is the package borgo ships",
}

var reservedNames = map[string]string{}

func init() {
	commands := map[string]bool{}
	for _, word := range strings.Fields("dev build start mirror export deploy pwa doctor i18n font indexnow migrate check routes compiler openapi docs upgrade mcp help package packages version") {
		commands[word] = true
	}
	for _, word := range strings.Fields(reservedWords) {
		switch {
		case reservedWhy[word] != "":
			reservedNames[word] = reservedWhy[word]
		case commands[word]:
			reservedNames[word] = "`borgo " + word + "` is a command of borgo's"
		default:
			reservedNames[word] = "the name is one borgo, the platform or nearly every app already has a use for"
		}
	}
}
