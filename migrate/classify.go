package migrate

import (
	"slices"
	"strings"
)

// Class is what a statement of a migration does that a person wants to know
// before it runs. Provisional in 2.0.
type Class string

const (
	// data that is there is gone afterwards, or overwritten in every row
	Destructive Class = "destructive"
	// the engine documents a lock that stops writes, or reads, for as long
	// as the table is big
	Blocking Class = "blocking"
	// code written for the schema before this file may fail on the schema
	// after it: the release still running during a deploy
	Incompatible Class = "incompatible"
	// the reader could not tell. Never read as safe
	Unknown Class = "unknown"
)

// Finding is one thing Classify read in one statement.
type Finding struct {
	Class Class `json:"class"`
	// a short, stable name of the rule: drop-table, add-not-null
	Rule string `json:"rule"`
	// the line of the file the statement begins on, from 1
	Line int `json:"line"`
	// the statement, shortened to one line
	Statement string `json:"statement"`
	// what the engine does, and where its documentation says so
	Why string `json:"why"`
	// the reason the file gives for it, when the file acknowledges its class
	Acknowledged string `json:"acknowledged,omitempty"`
}

// Review is what Classify read in one file.
type Review struct {
	Findings []Finding `json:"findings"`
	// the lines written as an acknowledgment that acknowledge nothing
	Ignored []Ignored `json:"ignored"`
}

// Ignored is a comment line that reads like an acknowledgment and is none,
// and why.
type Ignored struct {
	Line int    `json:"line"`
	Text string `json:"text"`
	Why  string `json:"why"`
}

// Has says whether the review holds a finding of class that the file does
// not acknowledge.
func (r Review) Has(class Class) bool {
	for _, f := range r.Findings {
		if f.Class == class && f.Acknowledged == "" {
			return true
		}
	}
	return false
}

// Classify reads the statements of one of the app's own migrations and says
// which lose data, which lock a large table and which the code still running
// may not live with - and which it could not tell. It is a report: nothing
// here stops a file from running (see Migrator.Gate for that).
//
// It reads one file, not the schema: it does not know how large a table is,
// nor what a function does. A statement it has no rule for is Unknown, by a
// closed list of the statements it knows to be additive.
//
// A finding is acknowledged by a comment line directly above its statement:
//
//	-- borgo: destructive, nothing reads this table since 0041
//	drop table legacy;
//
// which leaves the finding in the review, with the reason. It covers that
// statement and no other: one written into the file later is found again.
func Classify(body []byte, dialect Dialect) Review {
	return classify(body, dialect, nil)
}

// known is what is known of the functions a statement may call beyond the
// reader's own list: the names a database answered are not the engine's own
// alone, and the names the pending files read so far define. A call of one
// of them is a call of code that was not read, whatever word it is.
type known struct {
	// a database answered
	asked bool
	// upper case, as the reader's words are
	own map[string]bool
	// a function was defined under a quoted name, which the reader does not
	// keep: any name may be it
	any bool
	// the types that are enums and the ones that are domains, by the
	// database and by the files read so far: a column of an enum type is
	// added like one of any type of postgres's own, one of a domain with a
	// constraint rewrites the table
	enums, domains map[string]bool
}

// defines is the name a statement gives a function, a procedure or an
// aggregate, "Q" for a quoted one, or ""
func defines(tok []string) string {
	i := 1
	if at(tok, 1) == "OR" && at(tok, 2) == "REPLACE" {
		i = 3
	}
	if at(tok, 0) != "CREATE" || (at(tok, i) != "FUNCTION" && at(tok, i) != "PROCEDURE" && at(tok, i) != "AGGREGATE") {
		return ""
	}
	name := at(tok, i+1)
	// schema.name is two words and a dot where either is quoted
	for at(tok, i+2) == "." || strings.HasSuffix(name, ".") {
		i++
		name = at(tok, i+1)
	}
	if name == "Q" || name == "" {
		return "Q"
	}
	return name[strings.LastIndexByte(name, '.')+1:]
}

func classify(body []byte, dialect Dialect, k *known) Review {
	text := strings.TrimPrefix(string(body), bom)
	review := Review{Ignored: []Ignored{}}
	nested := dialect == Postgres
	statements := split(text, nested)
	if k == nil {
		k = &known{}
	}
	if k.own == nil {
		k.own = map[string]bool{}
	}
	if k.enums == nil {
		k.enums = map[string]bool{}
	}
	if k.domains == nil {
		k.domains = map[string]bool{}
	}
	tokens := make([][]string, len(statements))
	// a table dropped and another renamed to its name later in the file is
	// the rebuild sqlite documents, not a table lost
	// - and only where the rows were copied across first: INSERT INTO the
	// table that takes the name, SELECT .. FROM the one dropped
	type rename struct {
		at   int
		from string
	}
	renamed := map[string]rename{}
	copies := map[string]int{}
	for i, s := range statements {
		tokens[i] = cut(s.words)
		if from, to := renameOf(tokens[i]); to != "" {
			renamed[to] = rename{i, from}
		}
		if into, from := wholeCopy(tokens[i]); into != "" {
			if _, seen := copies[into+"\x00"+from]; !seen {
				copies[into+"\x00"+from] = i
			}
		}
	}
	dropped := map[string]bool{}
	line, at := 1, 0
	for i, s := range statements {
		// where its first word is: past the comments above it
		begin := skipBlank(text, s.from, nested)
		line += strings.Count(text[at:begin], "\n")
		at = begin
		tok := tokens[i]
		found := classifyStatement(tok, dialect)
		found = append(found, everywhere(tok, dialect, found, k)...)
		found = append(found, triggerWrites(tok, dialect, statements, tokens)...)
		if dialect == SQLite {
			found = append(found, temporary(tok)...)
		}
		// from here on in the file, and in the files after it, a call of this
		// name is a call of what was defined here
		switch name := defines(tok); name {
		case "":
		case "Q":
			k.any = true
		default:
			k.own[name] = true
		}
		if len(tok) > 4 && tok[0] == "CREATE" && tok[1] == "TYPE" && tok[3] == "AS" && tok[4] == "ENUM" {
			k.enums[tok[2]] = true
		}
		if len(tok) > 2 && tok[0] == "CREATE" && tok[1] == "DOMAIN" {
			k.domains[tok[2][strings.LastIndexByte(tok[2], '.')+1:]] = true
		}
		// the one column added is of a type known to be an enum and no domain
		if adds := count(tok, "ADD"); adds == 1 {
			for _, t := range tok {
				if k.enums[t] && !k.domains[t] {
					found = slices.DeleteFunc(found, func(f finding) bool { return f.rule == "add-column-type" })
				}
			}
		}
		acks, ignored := pinned(text, s.from, begin, nested, line)
		if s.odd != "" {
			review.Findings = append(review.Findings, Finding{Class: Unknown, Rule: "byte", Line: line, Statement: shorten(statementText(text, begin, s)), Why: "the statement holds " + s.odd + ": what the database makes of it is not what a reader of the file sees. No comment acknowledges this one: take the character out"})
		}
		if s.bound && !takesArguments(tok, dialect) {
			review.Findings = append(review.Findings, Finding{Class: Unknown, Rule: "bind-variable", Line: line, Statement: shorten(statementText(text, begin, s)), Why: "the statement holds a variable outside every quote (?, :name, @name, $name, $1): a migration is given no values, and where such a name ends is the database's to say. No comment acknowledges this one: write the value"})
		}
		if name := dropTarget(tok); name != "" && name != "Q" {
			later, ok := renamed[name]
			first, copied := copies[later.from+"\x00"+name]
			// - and nothing between the copy and the rename takes rows out of
			// the table that is to carry the name
			touched := false
			if ok && copied {
				for _, between := range tokens[first+1 : max(first+1, later.at)] {
					if len(between) > 0 && (between[0] == "DELETE" || between[0] == "UPDATE") && contains(between, later.from) {
						touched = true
					}
				}
			}
			if ok && later.at > i && copied && first < i && later.from != "Q" && !touched {
				dropped[name] = true
				found = []finding{
					{Unknown, "rebuild", "a table's rows are copied to another, the table is dropped and the other renamed to its name: what the new table keeps of the old one is not compared (sqlite.org/lang_altertable.html, making other kinds of table schema changes)"},
					{Incompatible, "rebuild", whyOldCode + ": the table that takes the name may not have the columns it reads"},
				}
			}
		}
		if _, to := renameOf(tok); to != "" && dropped[to] {
			found = nil
		}
		review.Ignored = append(review.Ignored, ignored...)
		has := map[Class]bool{}
		shown := shorten(statementText(text, begin, s))
		for _, f := range found {
			has[f.class] = true
			review.Findings = append(review.Findings, Finding{Class: f.class, Rule: f.rule, Line: line, Statement: shown, Why: f.why, Acknowledged: acks[f.class]})
		}
		for _, class := range []Class{Destructive, Blocking, Incompatible, Unknown} {
			if _, said := acks[class]; said && !has[class] {
				review.Ignored = append(review.Ignored, Ignored{Line: line, Text: "-- borgo: " + string(class) + ", " + acks[class], Why: "the statement below it was not read as " + string(class)})
			}
		}
	}
	// and what stands after the last statement
	if len(statements) > 0 {
		last := statements[len(statements)-1]
		end := last.from + strings.Index(text[last.from:], last.text) + len(last.text)
		if end <= len(text) {
			tail := strings.Split(text[end:], "\n")
			review.Ignored = append(review.Ignored, strays(tail, 1, len(tail), false, 1+strings.Count(text, "\n"))...)
		}
	} else {
		all := strings.Split(text, "\n")
		review.Ignored = append(review.Ignored, strays(all, 0, len(all), true, 1+strings.Count(text, "\n"))...)
	}
	if nul := strings.IndexByte(text, 0); nul >= 0 {
		review.Findings = append(review.Findings, Finding{Class: Unknown, Rule: "nul", Line: 1 + strings.Count(text[:nul], "\n"), Statement: "", Why: "the file holds a NUL byte: sqlite reads a statement only up to it, and what follows was not read. No comment acknowledges this one"})
	}
	return review
}

// triggerWrites is the finding for a trigger whose body, where the reader
// can see it, holds a statement that takes rows or values away. In sqlite the
// body is in the statement, between BEGIN and END. In postgres it is the
// function the trigger names, when a statement of the same file makes that
// function: its text is searched for the words, whatever its language, the
// words of its comments and strings too. A function made elsewhere is not
// seen, and the trigger stays unknown.
//
// The trigger is made, nothing is lost yet; what is lost is lost when a
// later write fires it, and that write - an INSERT of this migration, of the
// app - is asked nothing. So the making is where it is said.
func triggerWrites(tok []string, d Dialect, statements []statement, tokens [][]string) []finding {
	i := 1
	for at(tok, i) == "TEMP" || at(tok, i) == "TEMPORARY" || at(tok, i) == "CONSTRAINT" || (at(tok, i) == "OR" && i == 1) || (at(tok, i) == "REPLACE" && i == 2) {
		i++
	}
	if at(tok, 0) != "CREATE" || at(tok, i) != "TRIGGER" {
		return nil
	}
	const why = ": the rows it takes away or overwrites go when a later write fires it - a write of this migration, of the release still running, of the app - and no gate is asked then (sqlite.org/lang_createtrigger.html, postgresql.org/docs/current/sql-createtrigger.html)"
	if d == SQLite {
		body := false
		for j, w := range tok {
			switch {
			case !body:
				body = w == "BEGIN"
			case w == "DELETE", w == "UPDATE", w == "DROP", w == "REPLACE" && (at(tok, j+1) == "INTO" || at(tok, j-1) == "OR"):
				return []finding{{Destructive, "trigger-writes", "the trigger's body holds " + w + why}}
			}
		}
		return nil
	}
	name := ""
	for j, w := range tok {
		if w == "EXECUTE" && (at(tok, j+1) == "FUNCTION" || at(tok, j+1) == "PROCEDURE") {
			name = at(tok, j+2)
		}
	}
	name = name[strings.LastIndexByte(name, '.')+1:]
	if name == "" || name == "Q" {
		return nil
	}
	for j, other := range tokens {
		k := 1
		if at(other, 1) == "OR" && at(other, 2) == "REPLACE" {
			k = 3
		}
		made := at(other, k+1)
		if at(other, 0) != "CREATE" || at(other, k) != "FUNCTION" || made[strings.LastIndexByte(made, '.')+1:] != name {
			continue
		}
		for _, w := range strings.FieldsFunc(strings.ToUpper(statements[j].text), func(r rune) bool { return r < 0x80 && !wordByte(byte(r)) }) {
			if w == "DELETE" || w == "UPDATE" || w == "DROP" || w == "TRUNCATE" {
				return []finding{{Destructive, "trigger-writes", "the function the trigger runs, made in this file, holds " + w + why}}
			}
		}
	}
	return nil
}

// runsProgram says whether a COPY of postgres names a command: the word
// PROGRAM straight after its FROM or its TO
func runsProgram(tok []string) bool {
	for i, w := range tok {
		if w == "PROGRAM" && i > 1 && (tok[i-1] == "FROM" || tok[i-1] == "TO") {
			return true
		}
	}
	return false
}

// temporary is the finding for a table, a view, a trigger or an index made
// in sqlite's temporary schema: it is the connection's, and lives until the
// connection is closed (sqlite.org/lang_createtable.html) - which, for a
// connection of the app's pool, is after the migration.
func temporary(tok []string) []finding {
	if at(tok, 0) != "CREATE" {
		return nil
	}
	i := 1
	temp := at(tok, 1) == "TEMP" || at(tok, 1) == "TEMPORARY"
	for i < len(tok) && i < 8 && !temp {
		switch tok[i] {
		case "UNIQUE", "VIRTUAL", "TABLE", "INDEX", "VIEW", "TRIGGER", "IF", "NOT", "EXISTS":
			i++
			continue
		}
		temp = strings.HasPrefix(tok[i], "TEMP.") || (tok[i] == "TEMP" && at(tok, i+1) == ".")
		break
	}
	if !temp {
		return nil
	}
	return unknown("temporary", "what is made in the temporary schema is the connection's and stays until the connection is closed: the connection goes back to the app's pool with it, and a temporary trigger or view then answers there and on no other connection (sqlite.org/lang_createtable.html)")
}

// takesArguments is a statement of postgres in which $1 is an argument of
// its own: a function or a procedure written in the SQL standard's way, and
// PREPARE
func takesArguments(tok []string, d Dialect) bool {
	if d != Postgres || len(tok) < 2 {
		return false
	}
	if tok[0] == "PREPARE" {
		return true
	}
	at := 1
	if len(tok) > 3 && tok[1] == "OR" && tok[2] == "REPLACE" {
		at = 3
	}
	return tok[0] == "CREATE" && (tok[at] == "FUNCTION" || tok[at] == "PROCEDURE")
}

// statementText is the statement from its first word, without the comments
// that stand above it
func statementText(text string, begin int, s statement) string {
	end := s.from + strings.Index(text[s.from:], s.text) + len(s.text)
	if end < begin || end > len(text) {
		return s.text
	}
	return text[begin:end]
}

// skipBlank is the first byte at or after i that is neither space nor comment
func skipBlank(sql string, i int, nested bool) int {
	for i < len(sql) {
		c := sql[i]
		switch {
		case c == ' ' || c == '\t' || c == lineFeed || c == carriageReturn || c == ';':
			i++
		case c == '-' && i+1 < len(sql) && sql[i+1] == '-':
			for i < len(sql) && sql[i] != lineFeed && !(nested && sql[i] == carriageReturn) {
				i++
			}
		case c == '/' && i+1 < len(sql) && sql[i+1] == '*':
			i = commentEnd(sql, i, nested) + 1
		default:
			return i
		}
	}
	return len(sql)
}

// cut is the words of a statement cut further at ( ) and , which the
// splitter leaves inside its words: "0,DROP" is three
func cut(words []string) []string {
	out := make([]string, 0, len(words))
	for _, w := range words {
		start := 0
		for i := 0; i < len(w); i++ {
			if c := w[i]; c == '(' || c == ')' || c == ',' {
				if i > start {
					out = append(out, w[start:i])
				}
				out = append(out, w[i:i+1])
				start = i + 1
			}
		}
		if start < len(w) {
			out = append(out, w[start:])
		}
	}
	return out
}

type finding struct {
	class Class
	rule  string
	why   string
}

func at(tok []string, i int) string {
	if i < 0 || i >= len(tok) {
		return ""
	}
	return tok[i]
}

// has says whether a follows b somewhere in tok: NOT VALID, USING INDEX
func has(tok []string, a, b string) bool {
	for i := 0; i+1 < len(tok); i++ {
		if tok[i] == a && tok[i+1] == b {
			return true
		}
	}
	return false
}

func contains(tok []string, w string) bool {
	for _, t := range tok {
		if t == w {
			return true
		}
	}
	return false
}

// tableName steps over a table's name at i - schema.name, "schema"."name" -
// and returns it with what follows
func tableName(tok []string, i int) (string, int) {
	if at(tok, i) == "IF" {
		// IF EXISTS, IF NOT EXISTS
		for i < len(tok) && (tok[i] == "IF" || tok[i] == "NOT" || tok[i] == "EXISTS") {
			i++
		}
	}
	if at(tok, i) == "ONLY" {
		i++
	}
	if i >= len(tok) {
		return "", i
	}
	name := tok[i]
	i++
	for at(tok, i) == "." && i+1 < len(tok) {
		name = tok[i+1]
		i += 2
	}
	if at(tok, i) == "*" {
		i++
	}
	if dot := strings.LastIndexByte(name, '.'); dot >= 0 {
		name = name[dot+1:]
	}
	return name, i
}

// dropTarget is the table a DROP TABLE of one table names, or ""
func dropTarget(tok []string) string {
	if at(tok, 0) != "DROP" || at(tok, 1) != "TABLE" {
		return ""
	}
	name, next := tableName(tok, 2)
	if next != len(tok) {
		return ""
	}
	return name
}

// wholeCopy is y and x of INSERT INTO y [(..)] SELECT .. FROM x [ORDER BY ..]:
// every row of one table, with nothing that could leave one out - no WHERE,
// no LIMIT, no join, no DISTINCT, no grouping, no second query. "" otherwise
func wholeCopy(tok []string) (into, from string) {
	if at(tok, 0) != "INSERT" || at(tok, 1) != "INTO" {
		return "", ""
	}
	into, i := tableName(tok, 2)
	if at(tok, i) == "(" {
		for i < len(tok) && tok[i] != ")" {
			i++
		}
		i++
	}
	if at(tok, i) != "SELECT" || at(tok, i+1) == "DISTINCT" {
		return "", ""
	}
	depth, k := 0, -1
	for j := i + 1; j < len(tok) && k < 0; j++ {
		switch tok[j] {
		case "(":
			depth++
		case ")":
			depth--
		case "FROM":
			if depth == 0 {
				k = j
			}
		}
	}
	if k < 0 {
		return "", ""
	}
	from, n := tableName(tok, k+1)
	if n < len(tok) && tok[n] != "ORDER" {
		return "", ""
	}
	for _, t := range tok[min(n, len(tok)):] {
		switch t {
		case "LIMIT", "OFFSET", "FETCH", "UNION", "EXCEPT", "INTERSECT", "WHERE", "(":
			return "", ""
		}
	}
	if into == "Q" || from == "Q" || into == "" || from == "" {
		return "", ""
	}
	return into, from
}

// renameOf is x and y of ALTER TABLE x RENAME TO y, or ""
func renameOf(tok []string) (string, string) {
	if at(tok, 0) != "ALTER" || at(tok, 1) != "TABLE" {
		return "", ""
	}
	from, i := tableName(tok, 2)
	if at(tok, i) != "RENAME" || at(tok, i+1) != "TO" || i+3 != len(tok) {
		return "", ""
	}
	return from, tok[i+2]
}

const (
	pgAlter   = "postgresql.org/docs/current/sql-altertable.html"
	pgIndex   = "postgresql.org/docs/current/sql-createindex.html"
	liteAlter = "sqlite.org/lang_altertable.html"
)

var (
	whyUnknown       = "the reader has no rule for this statement, and does not call it safe"
	whyOldCode       = "the release still running during a deploy was written for the schema before this statement"
	dropTableLost    = []finding{{Destructive, "drop-table", "the table and its rows are removed (postgresql.org/docs/current/sql-droptable.html, sqlite.org/lang_droptable.html)"}, {Incompatible, "drop-table", whyOldCode + ": it reads and writes this table"}}
	unknownStatement = []finding{{Unknown, "unread", whyUnknown}}
)

func unknown(rule, why string) []finding { return []finding{{Unknown, rule, why}} }

func classifyStatement(tok []string, d Dialect) []finding {
	if len(tok) == 0 {
		return nil
	}
	switch tok[0] {
	case "COPY":
		if d == Postgres && runsProgram(tok) {
			return unknown("program", "COPY .. PROGRAM runs a command in a shell on the database server, as the server's own user (postgresql.org/docs/current/sql-copy.html): what the command does there is outside the database, is not read, and no rollback undoes it")
		}
		return unknownStatement
	case "CREATE":
		return classifyCreate(tok, d)
	case "DROP":
		switch at(tok, 1) {
		case "TABLE":
			if len(tok) < 3 {
				return unknownStatement
			}
			return dropTableLost
		case "INDEX":
			found := unknown("drop-index", "if the index is a unique one, a rule goes with it - the code still running may write ON CONFLICT on it -, and whether it is cannot be read from the file")
			if d == Postgres && at(tok, 2) != "CONCURRENTLY" {
				found = append(found, finding{Blocking, "drop-index", "a normal DROP INDEX acquires an ACCESS EXCLUSIVE lock on the table, blocking other accesses until the drop is done; CONCURRENTLY, in a file of its own, does not (postgresql.org/docs/current/sql-dropindex.html)"})
			}
			return found
		case "OWNED":
			if d == Postgres {
				return []finding{{Destructive, "drop-owned", "all the objects in the database that the roles own are dropped (postgresql.org/docs/current/sql-drop-owned.html)"}, {Incompatible, "drop-owned", whyOldCode}}
			}
		case "VIEW":
			return []finding{{Incompatible, "drop-view", whyOldCode + ": it may read this view"}}
		case "SCHEMA", "DATABASE", "MATERIALIZED":
			if d != Postgres {
				return unknownStatement
			}
			return []finding{{Destructive, "drop-" + strings.ToLower(tok[1]), "what it holds is removed"}, {Incompatible, "drop-" + strings.ToLower(tok[1]), whyOldCode}}
		}
		return unknownStatement
	case "TRUNCATE":
		if d != Postgres {
			return unknownStatement
		}
		return []finding{{Destructive, "truncate", "every row of the tables is removed (postgresql.org/docs/current/sql-truncate.html)"}}
	case "DELETE", "UPDATE":
		found := unfiltered(tok, d)
		if tok[0] == "UPDATE" && at(tok, 1) == "OR" && at(tok, 2) == "REPLACE" {
			found = append(found, unknown("update-or-replace", "a row the update conflicts with is deleted: which rows is not read (sqlite.org/lang_conflict.html)")...)
		}
		return found
	case "GRANT":
		// privileges and memberships, no data and no lock on a table's rows
		// (sql-grant)
		return nil
	case "REVOKE":
		return []finding{{Incompatible, "revoke", whyOldCode + ": it may use the privilege taken away (postgresql.org/docs/current/sql-revoke.html)"}}
	case "CLUSTER", "REINDEX", "REFRESH", "LOCK", "VACUUM":
		if d != Postgres {
			return unknownStatement
		}
		switch {
		case tok[0] == "VACUUM" && !contains(tok, "FULL"):
			return unknownStatement
		case tok[0] == "REINDEX" && contains(tok, "CONCURRENTLY"), tok[0] == "REFRESH" && (contains(tok, "CONCURRENTLY") || at(tok, 1) != "MATERIALIZED"):
			return unknownStatement
		case tok[0] == "REINDEX":
			return []finding{{Blocking, "reindex", "REINDEX locks out writes but not reads of the index's table, and reads that would use the index (postgresql.org/docs/current/sql-reindex.html)"}}
		case tok[0] == "LOCK" && contains(tok, "MODE") && !has(tok, "ACCESS", "EXCLUSIVE"):
			return unknownStatement
		}
		return []finding{{Blocking, strings.ToLower(tok[0]), "an ACCESS EXCLUSIVE lock is taken on the table for as long as the statement runs: CLUSTER, VACUUM FULL, REFRESH MATERIALIZED VIEW without CONCURRENTLY, and LOCK TABLE with no mode (postgresql.org/docs/current/explicit-locking.html)"}}
	case "WITH":
		found := unfiltered(tok, d)
		switch mainVerb(tok) {
		case "INSERT":
			found = append(found, classifyInsert(tok)...)
		case "DELETE", "UPDATE":
		default:
			found = append(found, unknown("select", "a query may call a function, and what a function does is not read")...)
		}
		return found
	case "INSERT":
		return classifyInsert(tok)
	case "COMMENT", "ANALYZE", "ANALYSE":
		return nil
	case "ALTER":
		if at(tok, 1) == "TABLE" {
			return classifyAlterTable(tok, d)
		}
		if contains(tok, "RENAME") {
			return []finding{{Incompatible, "rename", whyOldCode + ": it uses the old name"}}
		}
		// a value added to an enum: the rows there are stay as they are
		// (sql-altertype, "adds a new value to an enum type")
		if d == Postgres && at(tok, 1) == "TYPE" && has(tok, "ADD", "VALUE") {
			return nil
		}
		return unknownStatement
	case "SELECT":
		return unknown("select", "a query may call a function, and what a function does is not read")
	}
	return unknownStatement
}

func classifyCreate(tok []string, d Dialect) []finding {
	i := 1
	if d == Postgres && at(tok, 1) == "OR" && at(tok, 2) == "REPLACE" && at(tok, 3) == "VIEW" {
		return []finding{{Incompatible, "replace-view", "the view keeps its columns, new ones only at the end (postgresql.org/docs/current/sql-createview.html); the rows the release still running reads through it are the new query's"}}
	}
	if at(tok, 1) == "OR" && at(tok, 2) == "REPLACE" {
		return unknown("replace", "what is replaced, and what the code still running makes of the new one, is not read")
	}
	for i < len(tok) && (tok[i] == "TEMP" || tok[i] == "TEMPORARY" || tok[i] == "UNLOGGED" || tok[i] == "GLOBAL" || tok[i] == "LOCAL") {
		i++
	}
	switch at(tok, i) {
	case "TABLE", "VIEW", "TYPE", "SEQUENCE", "SCHEMA", "EXTENSION", "DOMAIN":
		if i+1 >= len(tok) {
			return unknownStatement
		}
		if d == Postgres && tok[i] == "TABLE" && has(tok, "PARTITION", "OF") {
			return []finding{{Blocking, "partition-of", "creating a partition with PARTITION OF takes an ACCESS EXCLUSIVE lock on the parent table, and a default partition is scanned (postgresql.org/docs/current/sql-createtable.html)"}}
		}
		return nil
	case "FUNCTION", "PROCEDURE":
		// defining one runs nothing, and without OR REPLACE replaces nothing
		// (sql-createfunction: "defines a new function"). What calls it is
		// read where it is called
		if d == Postgres && i == 1 && i+1 < len(tok) {
			return unknown("create-"+strings.ToLower(tok[i]), "its body is code that runs later - when a statement, a default, a trigger or the app calls it - and it is not read: say what it does")
		}
	case "AGGREGATE":
		if d == Postgres && i == 1 && i+1 < len(tok) {
			return unknown("create-aggregate", "an aggregate runs the functions it names, for every row it is given: they are not read")
		}
	case "RULE":
		if d == Postgres && i == 1 && i+1 < len(tok) {
			return unknown("create-rule", "from here on a statement on the table is rewritten into the rule's commands, the statements of this migration and of the release still running too (postgresql.org/docs/current/sql-createrule.html): what they then do is not read")
		}
	case "EVENT":
		if d == Postgres && i == 1 && at(tok, i+1) == "TRIGGER" {
			return unknown("create-event-trigger", "from here on the function it names runs on the commands the event names, those of every later migration too (postgresql.org/docs/current/sql-createeventtrigger.html): it is not read")
		}
	case "TRIGGER":
		if i+1 < len(tok) {
			return []finding{{Unknown, "create-trigger", "from here on a write to the table runs the trigger - the statements after this one in the migration too: what it does then is not read"}, {Incompatible, "create-trigger", "from here on a write to the table runs the trigger, the writes of the release still running too: what the trigger does is not read (postgresql.org/docs/current/sql-createtrigger.html, sqlite.org/lang_createtrigger.html)"}}
		}
	case "POLICY":
		if d == Postgres && i+1 < len(tok) {
			return []finding{{Incompatible, "row-security", whyOldCode + ": with row security on, the rows it sees and may write are the policies' (postgresql.org/docs/current/ddl-rowsecurity.html)"}}
		}
	case "MATERIALIZED":
		if d == Postgres && at(tok, i+1) == "VIEW" {
			return nil
		}
	case "UNIQUE", "INDEX":
		var found []finding
		unique := tok[i] == "UNIQUE"
		if unique {
			if at(tok, i+1) != "INDEX" {
				return unknownStatement
			}
			found = append(found, finding{Incompatible, "unique-index", whyOldCode + ": it may write two rows this index refuses"})
		}
		// the word after INDEX, not a column of that name
		if d == Postgres && at(tok, map[bool]int{true: i + 2, false: i + 1}[unique]) != "CONCURRENTLY" {
			found = append(found, finding{Blocking, "create-index", "a standard index build locks out writes (but not reads) on the table until it is done; CONCURRENTLY, in a file of its own, does not (" + pgIndex + ")"})
		}
		return found
	}
	return unknownStatement
}

func classifyInsert(tok []string) []finding {
	if has(tok, "OR", "REPLACE") {
		return unknown("insert-or-replace", "a row that conflicts is deleted and written again: which rows is not read")
	}
	if has(tok, "DO", "UPDATE") {
		return unknown("upsert", "a row that conflicts is overwritten: which rows is not read")
	}
	return nil
}

// mainVerb is the statement a WITH ends in: the first of these words outside
// every parenthesis
func mainVerb(tok []string) string {
	depth := 0
	for _, t := range tok {
		switch t {
		case "(":
			depth++
		case ")":
			depth--
		case "SELECT", "INSERT", "UPDATE", "DELETE", "MERGE", "VALUES", "TABLE":
			if depth == 0 {
				return t
			}
		}
	}
	return ""
}

// unfiltered finds a DELETE or an UPDATE with no WHERE of its own: the
// statement's, or one inside a WITH. One pass, a frame per parenthesis
func unfiltered(tok []string, d Dialect) []finding {
	type frame struct {
		verb string
		// the WHERE of the verb, and where what it says ends
		where, end int
	}
	var found []finding
	stack := []frame{{where: -1, end: -1}}
	closeFrame := func(f frame, at int) {
		if f.verb == "" {
			return
		}
		end := f.end
		if end < 0 {
			end = at
		}
		how := "no WHERE"
		if f.where >= 0 {
			switch where(tok[f.where+1:end], d) {
			case filters:
				return
			case unread:
				found = append(found, finding{Unknown, "where-unread", "the WHERE of this " + f.verb + " could not be read for a column - it is very long, or all it holds is quoted names that sqlite may take for strings -: whether it leaves a row out is not known"})
				return
			}
			how = "a WHERE that names no column, or holds one only against itself, and so filters nothing or everything"
		}
		if f.verb == "DELETE" {
			found = append(found, finding{Destructive, "delete-all", "a DELETE with " + how + " removes every row of the table (sqlite.org/lang_delete.html)"})
		} else {
			found = append(found, finding{Destructive, "update-all", "an UPDATE with " + how + " overwrites the column in every row of the table"})
		}
	}
	for i, t := range tok {
		top := &stack[len(stack)-1]
		switch t {
		case "(":
			stack = append(stack, frame{where: -1, end: -1})
		case ")":
			if len(stack) > 1 {
				closeFrame(*top, i)
				stack = stack[:len(stack)-1]
			}
		case "DELETE":
			if top.verb == "" && (at(tok, i+1) == "FROM" || i == 0) {
				top.verb = t
			}
		case "UPDATE":
			if top.verb == "" {
				switch at(tok, i-1) {
				case "ON", "FOR", "DO", "KEY":
				default:
					top.verb = t
				}
			}
		case "WHERE":
			if top.verb != "" && top.where < 0 {
				top.where = i
			}
		case "RETURNING":
			if top.verb != "" && top.where >= 0 && top.end < 0 {
				top.end = i
			}
		}
	}
	// what is still open at the end: the statement itself, and any
	// parenthesis never closed
	for i := len(stack) - 1; i >= 0; i-- {
		closeFrame(stack[i], len(tok))
	}
	return found
}

// the words of a condition that are no column's name
var notColumns = map[string]bool{"TRUE": true, "FALSE": true, "NULL": true, "NOT": true, "AND": true, "OR": true, "IS": true, "IN": true, "BETWEEN": true, "LIKE": true, "ILIKE": true, "GLOB": true, "EXISTS": true, "SELECT": true, "ANY": true, "ALL": true, "SOME": true, "CASE": true, "WHEN": true, "THEN": true, "ELSE": true, "END": true, "DISTINCT": true, "UNKNOWN": true, "CAST": true, "AS": true, "INT": true, "INTEGER": true, "BIGINT": true, "SMALLINT": true, "TEXT": true, "BOOLEAN": true, "BOOL": true, "NUMERIC": true, "REAL": true, "CURRENT_DATE": true, "CURRENT_TIME": true, "CURRENT_TIMESTAMP": true, "ISNULL": true, "NOTNULL": true, "CURRENT_USER": true, "SESSION_USER": true, "USER": true, "CURRENT_ROLE": true, "CURRENT_CATALOG": true, "CURRENT_SCHEMA": true, "LOCALTIME": true, "LOCALTIMESTAMP": true}

func classifyAlterTable(tok []string, d Dialect) []finding {
	_, i := tableName(tok, 2)
	if i >= len(tok) {
		return unknownStatement
	}
	var found []finding
	depth, start := 0, i
	for j := i; j <= len(tok); j++ {
		if j < len(tok) {
			switch tok[j] {
			case "(":
				depth++
			case ")":
				depth--
			}
		}
		if j == len(tok) || (tok[j] == "," && depth == 0) {
			found = append(found, classifyAction(tok[start:j], d)...)
			start = j + 1
		}
	}
	return found
}

// the functions of a column's default postgres evaluates once, at the
// statement: no row is rewritten for them
// - the ones its documentation names stable ("the current_timestamp family
// of functions qualify as STABLE", xfunc-volatility; now() is
// transaction_timestamp(), functions-datetime) - and the constructs and type
// names that are written like a call and are none
var steadyDefaults = map[string]bool{"NOW": true, "TRANSACTION_TIMESTAMP": true, "COALESCE": true, "NULLIF": true, "CAST": true, "ARRAY": true, "ROW": true, "INTERVAL": true, "NUMERIC": true, "DECIMAL": true, "VARCHAR": true, "CHAR": true, "CHARACTER": true, "TIMESTAMP": true, "TIME": true, "BIT": true, "FLOAT": true}

// and the ones it evaluates for every row, rewriting the table
// - the ones its documentation names volatile: clock_timestamp() (sql-altertable,
// notes), random(), currval(), timeofday() (xfunc-volatility). Any other
// function is not guessed at: the finding is Unknown
//
// - and four its pages describe without the word: gen_random_uuid(), uuidv4()
// and uuidv7() (functions-uuid) and nextval() (functions-sequence), which is
// also what a serial column's default is (datatype-numeric). pg_proc marks
// all four provolatile = 'v' on PostgreSQL 18.7, and an ADD COLUMN with each
// as its default was seen to change the table's relfilenode there. Observed
// on 18 only
var volatileDefaults = map[string]bool{"RANDOM": true, "CLOCK_TIMESTAMP": true, "TIMEOFDAY": true, "CURRVAL": true, "GEN_RANDOM_UUID": true, "NEXTVAL": true, "UUIDV4": true, "UUIDV7": true}

// the names of postgres's own types, and their aliases (datatype, table 8.1).
// A column of any other type may be of a domain, and a domain with a
// constraint rewrites the table (sql-altertable, notes): the reader cannot
// tell a domain from an enum
var builtinTypes = words("BIGINT INT8 BIGSERIAL SERIAL8 BIT VARBIT BOOLEAN BOOL BOX BYTEA CHARACTER CHAR VARCHAR CIDR CIRCLE DATE DOUBLE FLOAT FLOAT8 INET INTEGER INT INT4 INTERVAL JSON JSONB LINE LSEG MACADDR MACADDR8 MONEY NUMERIC DECIMAL PATH PG_LSN PG_SNAPSHOT POINT POLYGON REAL FLOAT4 SMALLINT INT2 SMALLSERIAL SERIAL2 SERIAL SERIAL4 TEXT TIME TIMETZ TIMESTAMP TIMESTAMPTZ TSQUERY TSVECTOR TXID_SNAPSHOT UUID XML")

func classifyAction(a []string, d Dialect) []finding {
	if len(a) == 0 {
		return unknownStatement
	}
	switch a[0] {
	case "RENAME":
		if len(a) < 3 {
			return unknownStatement
		}
		return []finding{{Incompatible, "rename", whyOldCode + ": it uses the old name (" + pgAlter + ", " + liteAlter + ")"}}
	case "DROP":
		switch at(a, 1) {
		case "":
			return unknownStatement
		case "CONSTRAINT":
			return unknown("drop-constraint", "a rule is taken away: whether the code relies on it cannot be read")
		}
		found := []finding{{Destructive, "drop-column", "what the column holds is gone: postgres makes it invisible to SQL, sqlite rewrites the table without it (" + pgAlter + ", " + liteAlter + ")"}, {Incompatible, "drop-column", whyOldCode + ": it reads and writes this column"}}
		if d == SQLite {
			found = append(found, finding{Blocking, "drop-column", "sqlite rewrites the table's content to purge the column, in time proportional to the content, holding the database's one write lock (" + liteAlter + ")"})
		}
		return found
	case "VALIDATE":
		if d == Postgres && at(a, 1) == "CONSTRAINT" {
			return nil
		}
	case "SET":
		if d != Postgres {
			return unknownStatement
		}
		switch at(a, 1) {
		case "LOGGED", "UNLOGGED":
			return []finding{{Blocking, "set-logged", "ALTER TABLE holds ACCESS EXCLUSIVE unless its form says otherwise, and this one does not (" + pgAlter + "); on PostgreSQL 18 the table was seen to be rewritten"}}
		case "TABLESPACE":
			return []finding{{Blocking, "set-tablespace", "the table's data files are moved to the new tablespace under ACCESS EXCLUSIVE (" + pgAlter + ")"}}
		case "SCHEMA":
			return []finding{{Incompatible, "set-schema", whyOldCode + ": it names the table where it was"}}
		}
	case "ENABLE", "FORCE":
		if d == Postgres && has(a, "ROW", "LEVEL") {
			return []finding{{Incompatible, "row-security", whyOldCode + ": with row security on and no policy for it, no row is visible or can be modified (postgresql.org/docs/current/ddl-rowsecurity.html)"}}
		}
	case "ATTACH":
		if d == Postgres && at(a, 1) == "PARTITION" {
			return []finding{{Blocking, "attach-partition", "the table attached is locked ACCESS EXCLUSIVE and scanned in full to check its rows against the partition's bounds (" + pgAlter + ")"}}
		}
	case "ALTER":
		if d != Postgres {
			return unknownStatement
		}
		i := 1
		if at(a, i) == "COLUMN" {
			i++
		}
		// the column's name
		i++
		switch {
		case at(a, i) == "SET" && at(a, i+1) == "DEFAULT" && i+2 < len(a):
			return nil
		case at(a, i) == "DROP" && at(a, i+1) == "NOT" && at(a, i+2) == "NULL":
			return nil
		case at(a, i) == "DROP" && at(a, i+1) == "DEFAULT" && i+2 == len(a):
			return []finding{{Incompatible, "drop-default", "an INSERT of the release still running that leaves the column out is given no value for it any more: NULL, or a refusal where the column is NOT NULL. The rows there are do not change (" + pgAlter + ": the default applies to subsequent INSERT and UPDATE commands only)"}}
		case at(a, i) == "SET" && at(a, i+1) == "NOT" && at(a, i+2) == "NULL":
			return []finding{
				{Blocking, "set-not-null", "the whole table is scanned under ACCESS EXCLUSIVE, unless a valid CHECK constraint proves no NULL exists (" + pgAlter + ")"},
				{Incompatible, "set-not-null", whyOldCode + ": it may write a NULL here"},
			}
		case (at(a, i) == "TYPE" || (at(a, i) == "SET" && at(a, i+1) == "DATA" && at(a, i+2) == "TYPE")) && contains(a, "USING"):
			return []finding{
				{Blocking, "alter-type-using", "changing the type of a column with USING rewrites the entire table and its indexes under ACCESS EXCLUSIVE: every value is computed anew by the expression (" + pgAlter + ")"},
				{Unknown, "alter-type-using", "every value of the column is replaced by what the USING expression makes of it: whether a value is lost that way cannot be read from the file"},
			}
		case at(a, i) == "TYPE" || (at(a, i) == "SET" && at(a, i+1) == "DATA" && at(a, i+2) == "TYPE"):
			return []finding{
				{Blocking, "alter-type", "changing the type of a column normally rewrites the entire table and its indexes under ACCESS EXCLUSIVE (" + pgAlter + ")"},
				{Unknown, "alter-type", "whether the new type holds every value the old one did cannot be read from the file"},
			}
		}
	case "ADD":
		return classifyAdd(a, d)
	}
	return unknownStatement
}

func classifyAdd(a []string, d Dialect) []finding {
	i := 1
	explicit := false
	if at(a, i) == "COLUMN" {
		explicit = true
		i++
	}
	if at(a, i) == "IF" && at(a, i+1) == "NOT" && at(a, i+2) == "EXISTS" {
		i += 3
	}
	if !explicit {
		kind := at(a, i)
		if kind == "CONSTRAINT" {
			kind = at(a, i+2)
		}
		switch kind {
		case "CHECK", "FOREIGN":
			if d != Postgres {
				return unknownStatement
			}
			found := []finding{{Incompatible, "add-constraint", whyOldCode + ": it may write a row this constraint refuses"}}
			if !has(a, "NOT", "VALID") {
				found = append(found, finding{Blocking, "add-constraint", "the table is scanned to verify every row; NOT VALID skips the scan, and VALIDATE CONSTRAINT in a later file takes a lighter lock (" + pgAlter + ")"})
			}
			return found
		case "PRIMARY", "UNIQUE":
			if d != Postgres {
				return unknownStatement
			}
			found := []finding{{Incompatible, "add-constraint", whyOldCode + ": it may write a row this constraint refuses"}}
			if !has(a, "USING", "INDEX") {
				found = append(found, finding{Blocking, "add-constraint", "the index is built under the table's lock; build it with CREATE UNIQUE INDEX CONCURRENTLY and add the constraint USING INDEX (" + pgAlter + ")"})
			}
			return found
		case "EXCLUDE", "CONSTRAINT":
			return unknownStatement
		}
	}
	// a column: its name, its type, and what follows
	col := a[i:]
	if len(col) < 1 || col[0] == "(" {
		return unknownStatement
	}
	if len(col) < 2 && d == Postgres {
		return unknownStatement
	}
	var found []finding
	generated := contains(col, "GENERATED")
	serial := false
	switch at(col, 1) {
	case "SERIAL", "BIGSERIAL", "SMALLSERIAL", "SERIAL2", "SERIAL4", "SERIAL8":
		serial = true
	}
	def := -1
	depth := 0
	for j, t := range col {
		switch t {
		case "(":
			depth++
		case ")":
			depth--
		case "DEFAULT":
			if depth == 0 && def < 0 {
				def = j
			}
		}
	}
	if has(col, "NOT", "NULL") && def < 0 && !generated && !serial {
		found = append(found, finding{Incompatible, "add-not-null", whyOldCode + ": its INSERT names no value for a column that takes no NULL and has no default (sqlite refuses the statement itself: " + liteAlter + ")"})
	}
	// a constraint written with the column is the table's own, under the
	// same lock
	for j, t := range col {
		if j < 2 {
			continue
		}
		depth := 0
		for _, before := range col[:j] {
			switch before {
			case "(":
				depth++
			case ")":
				depth--
			}
		}
		if depth != 0 {
			continue
		}
		switch {
		case d == Postgres && (t == "UNIQUE" || t == "PRIMARY"):
			found = append(found, finding{Blocking, "add-constraint", "the index of a UNIQUE or PRIMARY KEY written with the column is built under the table's ACCESS EXCLUSIVE lock (" + pgAlter + ")"}, finding{Incompatible, "add-constraint", whyOldCode + ": it may write a row this constraint refuses"})
		case d == Postgres && (t == "REFERENCES" || t == "CHECK"):
			found = append(found, finding{Blocking, "add-constraint", "the table is scanned to verify every row against the constraint written with the column (" + pgAlter + ")"}, finding{Incompatible, "add-constraint", whyOldCode + ": it may write a row this constraint refuses"})
		case d == SQLite && (t == "CHECK" || t == "GENERATED" && has(col, "NOT", "NULL")):
			found = append(found, finding{Blocking, "add-constraint", "a CHECK, or a NOT NULL on a generated column, is tested against all preexisting rows of the table, holding the database's one write lock (" + liteAlter + ")"})
		}
	}
	if d != Postgres {
		return found
	}
	if kind := strings.TrimPrefix(strings.TrimRight(col[1], "[]"), "PG_CATALOG."); !builtinTypes[kind] {
		found = append(found, finding{Unknown, "add-column-type", "the column's type is none of postgres's own: if it is a domain with a constraint, the entire table and its indexes are rewritten (" + pgAlter + ", notes), and the file does not say what it is"})
	}
	rewrite := "the entire table and its indexes are rewritten under ACCESS EXCLUSIVE (" + pgAlter + ", notes)"
	switch {
	case serial:
		found = append(found, finding{Blocking, "add-serial", "a serial column's default is nextval() (postgresql.org/docs/current/datatype-numeric.html), which is volatile: " + rewrite + " - seen on PostgreSQL 18"})
	case generated && (contains(col, "STORED") || contains(col, "IDENTITY")):
		found = append(found, finding{Blocking, "add-generated", "a stored generated column or an identity column: " + rewrite})
	}
	if def >= 0 {
		// every function the default calls: one that is volatile rewrites, one
		// the reader does not know may
		depth = 0
		volatile, strange := false, ""
	scan:
		for j := def + 1; j < len(col); j++ {
			switch col[j] {
			case "(":
				depth++
				name := lastWord(col[j-1])
				if col[j-1] == "Q" {
					strange = "a quoted name"
					continue
				}
				if j-1 == def || name == "" || !identStart(name[0]) {
					continue
				}
				name = strings.TrimPrefix(name, "PG_CATALOG.")
				switch {
				case volatileDefaults[name]:
					volatile = true
				case !steadyDefaults[name] && !listedPostgres[name] || name == "STATEMENT_TIMESTAMP":
					strange = strings.ToLower(name)
				}
			case ")":
				depth--
			case "NOT", "NULL", "CHECK", "REFERENCES", "CONSTRAINT", "UNIQUE", "PRIMARY", "GENERATED":
				if depth == 0 {
					break scan
				}
			}
		}
		switch {
		case volatile:
			found = append(found, finding{Blocking, "volatile-default", "a volatile default is evaluated for every row: " + rewrite})
		case strange != "":
			found = append(found, finding{Unknown, "default-function", "the default calls " + strange + ", a function the reader does not know: if it is volatile, the entire table is rewritten (" + pgAlter + ", notes)"})
		}
	}
	return found
}

func count(tok []string, word string) int {
	n := 0
	for _, t := range tok {
		if t == word {
			n++
		}
	}
	return n
}
