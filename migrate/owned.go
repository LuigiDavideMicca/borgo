package migrate

import "strings"

// Advisory is what a build and `migrate status` say of the check below, in
// one line: a package's files are held to a short grammar of their own
// (grammar.go), which catches a file that reaches outside the package's
// names; it does not confine a package that means harm.
const Advisory = "the check of a package's migrations is advisory, not a sandbox: it reads the statements of the .sql files, and the package's own Go code is not read"

// The names no package takes are in reserved.go: its tables, job kinds or
// commands would read as the app's or as borgo's own. The words of the
// borgo CLI are there because `borgo <package> <command>` is how a
// package's commands are run.

// ReservedName is why name cannot be the name of a package, or "" when it
// can: the names of borgo's own tables and commands, and the ones that would
// read as the app's.
func ReservedName(name string) string {
	if strings.HasPrefix(name, "borgo-") {
		return "a name that begins with borgo- is borgo's"
	}
	return reservedNames[name]
}
