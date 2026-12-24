package migrate

import (
	"fmt"
	"strings"
)

// Advisory is what a build and `migrate status` say of the check below, in
// one line: it reads the statements of a package's files and catches a file
// that reaches outside the package's names; it does not confine a package
// that means harm.
const Advisory = "the check of a package's migrations is advisory, not a sandbox: it reads the statements of the .sql files, and the package's own Go code is not read"

// the names no package takes: its tables, job kinds or commands would read
// as the app's or as borgo's own. The words of the borgo CLI are here
// because `borgo <package> <command>` is how a package's commands are run.
var reservedNames = map[string]string{
	"schema": "schema_migrations is the migrator's own table", "migrations": "it reads as the migrator's own table",
	"borgo": "the name is borgo's", "jobs": "the queue's table is jobs",
	"user": "its tables would read as the app's users", "users": "its tables would read as the app's users",
	"session": "its tables would read as the app's sessions", "sessions": "its tables would read as the app's sessions",
	"app": "the name says the app itself", "api": "the name says the app's own api", "public": "the name is a schema of the database", "pg": "pg_ is the database's own prefix", "sqlite": "sqlite_ is the database's own prefix",
}

func init() {
	for _, word := range strings.Fields("dev build start mirror export deploy pwa doctor i18n font indexnow migrate check routes openapi docs upgrade mcp help package packages version") {
		if _, taken := reservedNames[word]; !taken {
			reservedNames[word] = "`borgo " + word + "` is a command of borgo's"
		}
	}
}

// ReservedName is why name cannot be the name of a package, or "" when it
// can: the names of borgo's own tables and commands, and the ones that would
// read as the app's.
func ReservedName(name string) string {
	if strings.HasPrefix(name, "borgo-") {
		return "a name that begins with borgo- is borgo's"
	}
	return reservedNames[name]
}

// tokens is the words of a statement cut where sql cuts them: a run of
// letters, digits, _ and $ is one, and so is every other character. Quoted
// text - a string, or a name in quotes - is the one token "Q", as split
// folded it; a bare name q reads the same, and is refused where a name is
// read.
func tokens(words []string) []string {
	var out []string
	for _, w := range words {
		start := -1
		for i := 0; i < len(w); i++ {
			c := w[i]
			if wordByte(c) || c == '$' || c >= 0x80 {
				if start < 0 {
					start = i
				}
				continue
			}
			if start >= 0 {
				out = append(out, w[start:i])
				start = -1
			}
			out = append(out, string(c))
		}
		if start >= 0 {
			out = append(out, w[start:])
		}
	}
	return out
}

func isName(t string) bool {
	return t != "" && t != "Q" && (wordByte(t[0]) || t[0] >= 0x80) && !(t[0] >= '0' && t[0] <= '9')
}

func skipWords(t []string, i int, any ...string) int {
	for i < len(t) {
		found := false
		for _, w := range any {
			if t[i] == w {
				found = true
			}
		}
		if !found {
			break
		}
		i++
	}
	return i
}

// the words that begin a statement of their own, or read or write another
// table from inside one: none may stand in what follows a statement's
// allowed beginning. DELETE and UPDATE are a foreign key's after ON, and an
// upsert's after DO.
var foreignWords = map[string]bool{
	"SELECT": true, "INSERT": true, "TRUNCATE": true, "DROP": true, "ALTER": true, "CREATE": true, "EXECUTE": true, "CALL": true,
	"COPY": true, "GRANT": true, "REVOKE": true, "ATTACH": true, "DETACH": true, "PRAGMA": true, "INTO": true, "FROM": true,
	"USING": true, "JOIN": true, "RETURNING": true, "WITH": true, "TABLE": true, "INHERIT": true, "INHERITS": true, "LIKE": true,
	"PARTITION": true, "OWNER": true, "SCHEMA": true, "TABLESPACE": true, "TRIGGER": true, "RULE": true, "VALUES": true,
}

// what may stand before a parenthesis in an expression or a definition: the
// words of the grammar, the types that take a length, and a short list of
// functions that compute from their arguments alone. Any other name before a
// parenthesis is a call of a function of the database - query_to_xml runs a
// query, dblink opens a connection, pg_read_file and load_extension reach
// the disk - and is refused, as is a name in quotes or one of another schema.
var callable = map[string]bool{}

func init() {
	for _, word := range strings.Fields(`
		VALUES KEY UNIQUE CHECK IN AND OR NOT AS DEFAULT WHERE ON CONFLICT SET WHEN THEN ELSE CASE EXISTS INCLUDE ANY ALL SOME BETWEEN IS FILTER ROW EXCLUDE DISTINCT IDENTITY
		VARCHAR CHAR CHARACTER VARYING NCHAR NVARCHAR NUMERIC DECIMAL DEC FLOAT DOUBLE REAL BIT VARBIT TIME TIMETZ TIMESTAMP TIMESTAMPTZ INTERVAL
		INT INTEGER BIGINT SMALLINT TINYINT MEDIUMINT TEXT BLOB BINARY VARBINARY DATETIME DATE
		NOW CURRENT_TIMESTAMP CURRENT_DATE CURRENT_TIME LOCALTIMESTAMP CLOCK_TIMESTAMP STATEMENT_TIMESTAMP TRANSACTION_TIMESTAMP
		GEN_RANDOM_UUID UUID_GENERATE_V4 UUIDV7 RANDOM RANDOMBLOB HEX UNHEX MD5 ENCODE DECODE
		LOWER UPPER INITCAP LENGTH CHAR_LENGTH OCTET_LENGTH TRIM LTRIM RTRIM BTRIM SUBSTR SUBSTRING REPLACE CONCAT LPAD RPAD LEFT RIGHT INSTR STRPOS POSITION PRINTF FORMAT QUOTE
		COALESCE NULLIF IFNULL IIF TYPEOF CAST GREATEST LEAST MIN MAX
		ABS ROUND FLOOR CEIL CEILING TRUNC MOD POWER SQRT SIGN
		JULIANDAY STRFTIME UNIXEPOCH DATE_TRUNC TO_TIMESTAMP TO_CHAR TO_DATE AGE
		JSON JSONB JSON_OBJECT JSON_ARRAY JSON_EXTRACT JSON_BUILD_OBJECT JSON_BUILD_ARRAY JSONB_BUILD_OBJECT JSONB_BUILD_ARRAY TO_JSON TO_JSONB`) {
		callable[word] = true
	}
}

// called is what is wrong with the word at j when a parenthesis follows it,
// or ""
func called(t []string, j int) string {
	if j+1 >= len(t) || t[j+1] != "(" {
		return ""
	}
	w := t[j]
	if w != "Q" && !isName(w) {
		return ""
	}
	// references users (id), references other.users (id): the table of a foreign key
	if j > 0 && t[j-1] == "REFERENCES" || j > 2 && t[j-1] == "." && t[j-3] == "REFERENCES" {
		return ""
	}
	if w == "Q" {
		return "calls a function named in quotes, which cannot be checked"
	}
	if j > 0 && t[j-1] == "." {
		return "calls the function " + strings.ToLower(w) + " of a schema, which cannot be checked"
	}
	if !callable[w] {
		return "calls the function " + strings.ToLower(w) + ", which is not on the short list a package's file may call (now, lower, coalesce, length, round...): a function of the database can read and write what is not the package's"
	}
	return ""
}

// owned refuses a file of a package that holds a statement which is not of
// one of the forms below, each on names of the package's own. A list of what
// is allowed: a statement the list does not have is refused, whatever it is.
//
//	create table N (...)            create index I on N (...)
//	alter table N add|drop|alter|rename ...    alter index I rename to I
//	drop table N, N                 drop index I, I
//	insert into N ... values ...    update N set ...    delete from N ...
//
// N and I are bare, unqualified names that begin with the package's prefix.
// No statement holds a query (select, from, using, join, with, returning),
// drop takes no cascade, and an expression calls only the functions of
// callable: a function of the database runs what its name does not show.
func owned(pkg string, f file) error {
	prefix := strings.ToUpper(TablePrefix(pkg))
	for _, s := range f.statements {
		if why := ownedStatement(tokens(s.words), prefix); why != "" {
			return fmt.Errorf("%w: %s/%s: %q %s - a file of the package %s creates, alters, drops and writes only tables and indexes named %s..., written bare, with no query in the statement; this check is advisory, not a sandbox [BORGO_E9050]", ErrSource, pkg, f.name, firstWords(s.words), why, pkg, strings.ToLower(prefix))
		}
	}
	return nil
}

func firstWords(words []string) string {
	if len(words) > 6 {
		words = words[:6]
	}
	return strings.ToLower(strings.Join(words, " "))
}

// ownedStatement is "" for a statement of an allowed form, or what is wrong
func ownedStatement(t []string, prefix string) string {
	if len(t) == 0 {
		return ""
	}
	i := 0
	// name reads one owned name at i, bare and unqualified
	name := func(what string) string {
		if i >= len(t) {
			return "names no " + what
		}
		n := t[i]
		if n == "Q" {
			return "names " + what + " in quotes, which cannot be checked"
		}
		if !isName(n) {
			return "names no " + what
		}
		if i+1 < len(t) && t[i+1] == "." {
			return "names " + what + " " + strings.ToLower(n) + " with a schema or a database before it"
		}
		if !strings.HasPrefix(n, prefix) || len(n) == len(prefix) {
			return "touches " + strings.ToLower(n) + ", which is not a name of the package's"
		}
		i++
		return ""
	}
	// names reads a list: N, N
	names := func(what string) string {
		for {
			if why := name(what); why != "" {
				return why
			}
			if i < len(t) && t[i] == "," {
				i++
				continue
			}
			return ""
		}
	}
	// rest refuses a word that reaches another table in what follows; more
	// are the words this form may hold
	rest := func(more ...string) string {
		for j := i; j < len(t); j++ {
			w := t[j]
			if w == ";" {
				return "holds a second statement"
			}
			if why := called(t, j); why != "" {
				return why
			}
			allowed := false
			for _, m := range more {
				if w == m {
					allowed = true
				}
			}
			if allowed {
				continue
			}
			if (w == "DELETE" || w == "UPDATE") && j > 0 && (t[j-1] == "ON" || t[j-1] == "DO") {
				continue
			}
			if foreignWords[w] || w == "DELETE" || w == "UPDATE" || w == "CASCADE" && !(j > 0 && (t[j-1] == "DELETE" || t[j-1] == "UPDATE")) {
				return "holds " + strings.ToLower(w) + ", which can reach what is not the package's"
			}
		}
		return ""
	}
	end := func() string {
		if i < len(t) {
			return "goes on with " + strings.ToLower(t[i]) + " after the names it may hold"
		}
		return ""
	}
	switch t[0] {
	case "CREATE":
		i = skipWords(t, 1, "TEMP", "TEMPORARY", "UNLOGGED", "UNIQUE")
		if i >= len(t) {
			return "creates nothing"
		}
		switch t[i] {
		case "TABLE":
			i = skipWords(t, i+1, "IF", "NOT", "EXISTS")
			if why := name("a table"); why != "" {
				return why
			}
			if i >= len(t) || t[i] != "(" {
				return "creates a table from something other than a list of columns"
			}
			// references users (id): a foreign key names another table and
			// writes nothing to it but what the key itself forbids
			return rest()
		case "INDEX":
			i = skipWords(t, i+1, "CONCURRENTLY", "IF", "NOT", "EXISTS")
			if i < len(t) && t[i] != "ON" {
				if why := name("an index"); why != "" {
					return why
				}
			}
			if i >= len(t) || t[i] != "ON" {
				return "creates an index on no table"
			}
			i = skipWords(t, i+1, "ONLY")
			if why := name("a table"); why != "" {
				return why
			}
			if i < len(t) && t[i] == "USING" {
				i += 2
			}
			if i >= len(t) || t[i] != "(" {
				return "creates an index of no columns"
			}
			return rest()
		}
		return "creates " + strings.ToLower(t[i]) + ", and a package's files create tables and indexes"
	case "ALTER":
		if len(t) < 2 {
			return "alters nothing"
		}
		switch t[1] {
		case "TABLE":
			i = skipWords(t, 2, "IF", "EXISTS", "ONLY")
			if why := name("a table"); why != "" {
				return why
			}
			// each action, between the commas outside parentheses
			depth, first := 0, true
			for j := i; j < len(t); j++ {
				switch t[j] {
				case "(":
					depth++
				case ")":
					depth--
				}
				if !first && !(depth == 0 && t[j-1] == ",") {
					continue
				}
				first = false
				switch t[j] {
				case "ADD", "DROP", "ALTER":
				case "RENAME":
					if j+1 < len(t) && t[j+1] == "TO" {
						i = j + 2
						if why := name("the table's new name"); why != "" {
							return why
						}
					}
				default:
					return "alters a table with " + strings.ToLower(t[j]) + ", and a package's files add, drop, alter and rename"
				}
			}
			i = skipWords(t, i, "IF", "EXISTS")
			return rest("DROP", "ALTER")
		case "INDEX":
			i = skipWords(t, 2, "IF", "EXISTS")
			if why := name("an index"); why != "" {
				return why
			}
			if i+1 >= len(t) || t[i] != "RENAME" || t[i+1] != "TO" {
				return "alters an index other than by renaming it"
			}
			i += 2
			if why := name("the index's new name"); why != "" {
				return why
			}
			return end()
		}
		return "alters " + strings.ToLower(t[1]) + ", and a package's files alter tables and indexes"
	case "DROP":
		if len(t) < 2 || (t[1] != "TABLE" && t[1] != "INDEX") {
			return "drops something that is not a table or an index"
		}
		i = skipWords(t, 2, "CONCURRENTLY", "IF", "EXISTS")
		if why := names(map[string]string{"TABLE": "a table", "INDEX": "an index"}[t[1]]); why != "" {
			return why
		}
		i = skipWords(t, i, "RESTRICT")
		if i < len(t) && t[i] == "CASCADE" {
			return "drops with cascade, which drops what other tables hold on this one"
		}
		return end()
	case "INSERT":
		if len(t) < 2 || t[1] != "INTO" {
			return "inserts into nothing"
		}
		i = 2
		if why := name("a table"); why != "" {
			return why
		}
		values := false
		for _, w := range t[i:] {
			values = values || w == "VALUES"
		}
		if !values {
			return "inserts something other than values"
		}
		return rest("VALUES")
	case "UPDATE":
		i = skipWords(t, 1, "ONLY")
		if why := name("a table"); why != "" {
			return why
		}
		if i >= len(t) || t[i] != "SET" {
			return "updates under another name"
		}
		return rest()
	case "DELETE":
		if len(t) < 2 || t[1] != "FROM" {
			return "deletes from nothing"
		}
		i = skipWords(t, 2, "ONLY")
		if why := name("a table"); why != "" {
			return why
		}
		return rest()
	}
	return "is a statement a package's files do not hold"
}
