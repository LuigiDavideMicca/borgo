package migrate

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
)

// ErrEffect is sqlite having done, in one statement of a gated migration,
// something a statement of that kind does not do: a table gone after a
// CREATE, rows changed by a SELECT. The reader and the database parted on
// where the statement ends, and what ran was not read.
var ErrEffect = errors.New("migrate: sqlite did more than the statement the gate read")

// The effect check: the line behind a gate on SQLite that does not lean on
// the reader.
//
// Postgres refuses a text that holds two commands; no sqlite driver does, and
// one runs them all. So where the reader ends a statement later than sqlite
// does - three reviews found three such places, a string, a byte order mark, a
// vertical tab - the text the reader took for one statement ran as several,
// and the gate had judged the first alone.
//
// Under a gate the runner therefore sends the app's file to sqlite as the
// statements the reader read, one Exec each, and looks at what each did:
//
//   - the objects of the schema, the temporary one included (sqlite_master and
//     sqlite_temp_master: type, name, tbl_name, sql), before and after;
//   - the rows changed (total_changes(), which counts every row inserted,
//     updated or deleted on the connection, a trigger's included);
//   - how many times the schema changed (PRAGMA schema_version and PRAGMA
//     temp.schema_version, the schema cookie: sqlite adds one for each
//     statement that changes a schema, whatever the schema looks like after) -
//     a table dropped and made again with the same text, a column dropped and
//     added back, leave the objects as they were and the cookie two and four
//     further;
//   - whether the transaction is still the runner's (a savepoint set before
//     the statement, under a name made for the run, is released after it: if
//     it is not there, a COMMIT or a ROLLBACK ran).
//
// What a statement may do is decided by its first words, the part of it both
// readers agree on, and the name it gives:
//
//	INSERT, UPDATE, DELETE, REPLACE, WITH   rows; no schema change (cookie +0)
//	CREATE TABLE|INDEX|VIEW|TRIGGER x       that one object, of that kind and name (a table: with
//	                                        sqlite's own indexes); none gone or altered; no row; cookie at most +1
//	CREATE VIRTUAL TABLE x USING m          x and the tables module m keeps for it (a closed list
//	                                        for fts5, fts3, fts4, rtree and geopoly); the cookie as the module moves it
//	DROP TABLE|INDEX|VIEW|TRIGGER x         x and what hangs on it; no row; cookie at most +1
//	ALTER TABLE x ..                        that table (a rename: also what refers to it, word for word
//	                                        but the name); no row unless x is virtual; cookie at most +1
//	ANALYZE, VACUUM                         sqlite's own tables; cookie at most +1
//	anything else (SELECT, PRAGMA, ..)      nothing: no object, no row, cookie +0
//
// Anything else is ErrEffect, and the transaction is rolled back - or, where
// the text ended the transaction, the refusal says that it could not be.
//
// What it does not see: rows changed by a statement hidden inside a statement
// that is itself an INSERT, UPDATE, DELETE or REPLACE, or begins with WITH
// (the count does not say whose rows, nor whether they were deleted); a
// hidden statement that changed no row and no schema; what a trigger does
// when a later statement fires it; another database that is attached.
type object struct {
	kind, name, table, sql string
	temp                   bool
}

func (o object) String() string {
	if o.temp {
		return "temporary " + o.kind + " " + o.name
	}
	return o.kind + " " + o.name
}

// seen is what the check reads between two statements
type seen struct {
	schema map[string]object
	// the two schema cookies
	cookie, temp int64
}

// moved is what changed between two readings, the objects apart
type moved struct{ rows, cookie, temp int64 }

func look(ctx context.Context, q querier) (seen, error) {
	now := seen{schema: map[string]object{}}
	rows, err := q.QueryContext(ctx, `select 0, type, name, tbl_name, coalesce(sql, '') from sqlite_master union all select 1, type, name, tbl_name, coalesce(sql, '') from sqlite_temp_master`)
	if err != nil {
		return now, err
	}
	defer rows.Close()
	for rows.Next() {
		var o object
		if err := rows.Scan(&o.temp, &o.kind, &o.name, &o.table, &o.sql); err != nil {
			return now, err
		}
		key := o.kind + " " + o.name
		if o.temp {
			key = "temp " + key
		}
		now.schema[key] = o
	}
	if err := rows.Err(); err != nil {
		return now, err
	}
	rows.Close()
	if err := q.QueryRowContext(ctx, `PRAGMA main.schema_version`).Scan(&now.cookie); err != nil {
		return now, err
	}
	err = q.QueryRowContext(ctx, `PRAGMA temp.schema_version`).Scan(&now.temp)
	return now, err
}

// marker is a savepoint's name that no file can hold: made for this run
func marker() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "borgo_" + hex.EncodeToString(b), nil
}

// sendChecked sends the app's file to sqlite a statement at a time and
// refuses the first whose effect is not its kind's. held says the caller
// holds a transaction, which a refusal rolls back.
func sendChecked(ctx context.Context, q querier, f file, held bool) error {
	before, err := look(ctx, q)
	if err != nil {
		return err
	}
	name, err := marker()
	if err != nil {
		return err
	}
	for _, s := range f.statements {
		if held {
			if _, err := q.ExecContext(ctx, `SAVEPOINT `+name); err != nil {
				return err
			}
		}
		// the rows are counted around the statement alone: a savepoint makes
		// a virtual table's module write what it holds in memory (fts5), and
		// those rows are not the statement's
		var from, to int64
		if err := q.QueryRowContext(ctx, `select total_changes()`).Scan(&from); err != nil {
			return err
		}
		if _, err := q.ExecContext(ctx, s.text); err != nil {
			return fmt.Errorf("at %q: %w", shorten(s.text), err)
		}
		if err := q.QueryRowContext(ctx, `select total_changes()`).Scan(&to); err != nil {
			return err
		}
		// whose transaction is it now
		ended, open := false, false
		if held {
			if _, err := q.ExecContext(ctx, `RELEASE `+name); err != nil {
				if ctx.Err() != nil {
					return err
				}
				ended = true
			}
		} else if _, err := q.ExecContext(ctx, `BEGIN`); err == nil {
			if _, err := q.ExecContext(ctx, `ROLLBACK`); err != nil {
				return err
			}
		} else if ctx.Err() != nil {
			return err
		} else {
			open = true
			q.ExecContext(context.Background(), `ROLLBACK`)
		}
		after, err := look(ctx, q)
		if err != nil {
			return err
		}
		what := effect(cut(s.words), s.text, before.schema, after.schema, moved{to - from, after.cookie - before.cookie, after.temp - before.temp})
		if what == "" && ended {
			what = "it changed nothing that shows, and something in it ended the transaction"
		}
		if what == "" && open {
			what = "it changed nothing that shows, and something in it began a transaction and left it open"
		}
		if what != "" {
			// from its first word, past the comments above it
			begin := skipBlank(f.body, s.from, false)
			line := 1 + strings.Count(f.body[:min(begin, len(f.body))], "\n")
			shown := shorten(statementText(f.body, begin, s))
			left := "The file was rolled back: the database is as it was"
			switch {
			case ended:
				left = "What sqlite ran there ended the transaction borgo had begun - a COMMIT, an END or a ROLLBACK the gate did not read - so the file could not be rolled back: what a COMMIT made permanent, and what ran after the transaction ended, stays in the database. Nothing more of the file was sent and the file is not recorded. Look at the database before anything else is run on it"
			case open:
				left = "The file runs outside a transaction, so nothing was rolled back but the transaction the statement left open: what ran before that stays, the statements after it were not sent, and the file is not recorded"
			case !held:
				left = "The file runs outside a transaction, so nothing was rolled back: what this statement and the ones before it did stays, the statements after it were not sent, and the file is not recorded"
			}
			return fmt.Errorf("%w: %s, at the statement that begins on line %d (%q): %s. Under a gate borgo sends a migration to sqlite one statement at a time and looks at what each did; this one did what a statement of its kind does not do, so sqlite read more in the text than the gate did - most likely a second statement, after a quote, a comment or a byte the two read differently. %s. Write the text so that it is one plain statement per semicolon, and report it to borgo, whose reader is wrong here [BORGO_E9082]", ErrEffect, f.name, line, shown, what, left)
		}
		before = after
	}
	return nil
}

// word is one of a statement's first words, as written
type word struct {
	text   string
	quoted bool
}

// head is the first words of a statement, read from its text: the reader's
// own words do not keep a quoted name
func head(text string, most int) []word {
	var out []word
	i := 0
	for len(out) < most {
		for i < len(text) {
			if j := skipBlank(text, i, false); j != i {
				i = j
			} else if text[i] == '\f' {
				i++
			} else {
				break
			}
		}
		if i >= len(text) {
			break
		}
		c := text[i]
		switch {
		case c == '"' || c == '`' || c == '\'' || c == '[':
			end := c
			if c == '[' {
				end = ']'
			}
			var name strings.Builder
			j := i + 1
			for j < len(text) {
				if text[j] == end {
					if end != ']' && j+1 < len(text) && text[j+1] == end {
						name.WriteByte(end)
						j += 2
						continue
					}
					break
				}
				name.WriteByte(text[j])
				j++
			}
			out = append(out, word{name.String(), true})
			i = j + 1
		case c == '.':
			out = append(out, word{".", false})
			i++
		case wordByte(c) || c == '$' || c >= 0x80:
			j := i
			for j < len(text) && (wordByte(text[j]) || text[j] == '$' || text[j] >= 0x80) {
				j++
			}
			out = append(out, word{text[i:j], false})
			i = j
		default:
			return out
		}
	}
	return out
}

// named is the kind and the name a CREATE, a DROP or an ALTER gives, as
// sqlite_master writes them: "table", "users". A name it cannot read is "".
func named(text string) (kind, name string) {
	w := head(text, 14)
	i := 1
	is := func(words ...string) bool {
		if i >= len(w) || w[i].quoted {
			return false
		}
		for _, x := range words {
			if strings.EqualFold(w[i].text, x) {
				return true
			}
		}
		return false
	}
	for is("TEMP", "TEMPORARY", "UNIQUE", "VIRTUAL") {
		i++
	}
	if i >= len(w) || w[i].quoted {
		return "", ""
	}
	kind = strings.ToLower(w[i].text)
	i++
	for _, x := range []string{"IF", "NOT", "EXISTS"} {
		if is(x) {
			i++
		}
	}
	if i >= len(w) || w[i].text == "." {
		return kind, ""
	}
	name = w[i].text
	// schema.name
	for i+2 < len(w) && w[i+1].text == "." && !w[i+1].quoted {
		name = w[i+2].text
		i += 2
	}
	return kind, name
}

// shadows is the tables a virtual table's module keeps beside it, each named
// after it: x_data for x. A closed list a module: a table that is not on it
// is not the virtual table's, whatever its name begins with.
// fts5, rtree and geopoly as the tests' sqlite makes them; fts3 and fts4 by
// sqlite.org/fts3.html, "Shadow Tables" (%_stat and %_docsize "are only
// created if the FTS table uses the FTS4 module"), since that sqlite has
// neither module.
var shadows = map[string][]string{
	"fts5":  {"_data", "_idx", "_content", "_docsize", "_config"},
	"fts3":  {"_content", "_segments", "_segdir"},
	"fts4":  {"_content", "_segments", "_segdir", "_docsize", "_stat"},
	"rtree": {"_node", "_rowid", "_parent"},
	// an rtree underneath (sqlite.org/geopoly.html)
	"geopoly": {"_node", "_rowid", "_parent"},
}

func isVirtual(o object) bool {
	return o.kind == "table" && strings.HasPrefix(strings.ToUpper(strings.Join(strings.Fields(o.sql), " ")), "CREATE VIRTUAL TABLE")
}

// module is the module of a virtual table, from its text: .. USING fts5(..)
func module(o object) string {
	w := head(o.sql, 12)
	for i := 3; i+1 < len(w); i++ {
		if !w[i].quoted && strings.EqualFold(w[i].text, "USING") {
			return strings.ToLower(w[i+1].text)
		}
	}
	return ""
}

// keeps says whether o is one of the tables the virtual table root keeps, or
// one of sqlite's own indexes on such a table
func keeps(root, o object) bool {
	on := o.name
	if o.kind == "index" && strings.HasPrefix(o.name, "sqlite_autoindex_") {
		on = o.table
	} else if o.kind != "table" {
		return false
	}
	for _, suffix := range shadows[module(root)] {
		if strings.EqualFold(on, root.name+suffix) {
			return true
		}
	}
	return false
}

func list(objects []object) string {
	var out []string
	for _, o := range objects {
		out = append(out, o.String())
	}
	return strings.Join(out, ", ")
}

// effect is what a statement did that its kind does not do, or "". tok is
// the statement's words, cut, and text the statement as it was sent; m is
// what moved while it ran.
func effect(tok []string, text string, before, after map[string]object, m moved) string {
	var gone, altered, added []object
	for key, o := range before {
		now, still := after[key]
		switch {
		case !still:
			gone = append(gone, o)
		case now.sql != o.sql || now.table != o.table:
			altered = append(altered, o)
		}
	}
	for key, o := range after {
		if _, was := before[key]; !was {
			added = append(added, o)
		}
	}
	for _, l := range [][]object{gone, altered, added} {
		sort.Slice(l, func(i, j int) bool { return l[i].String() < l[j].String() })
	}
	first := ""
	if len(tok) > 0 {
		first = tok[0]
	}
	virtual := first == "CREATE" && len(tok) > 1 && tok[1] == "VIRTUAL"
	if what := effectOn(first, virtual, text, gone, altered, added, before, after, m.rows); what != "" {
		return what
	}
	// how many times the schema changed
	most := int64(0)
	switch first {
	case "CREATE", "DROP", "ALTER", "ANALYZE", "VACUUM":
		most = 1
	}
	if virtual {
		return ""
	}
	if m.cookie < 0 || m.cookie > most || m.temp < 0 || m.temp > most {
		times := fmt.Sprintf("sqlite changed the schema %d times while it ran (PRAGMA schema_version moved by %d, the temporary schema's by %d)", m.cookie+m.temp, m.cookie, m.temp)
		if most == 0 {
			return "a statement that is no CREATE, DROP or ALTER changed the schema - " + times + ", and left its objects as they were: something was dropped and made again"
		}
		return "one " + first + " changes a schema once - " + times + ": something was dropped and made again, or made and dropped"
	}
	return ""
}

func effectOn(first string, virtual bool, text string, gone, altered, added []object, before, after map[string]object, rows int64) string {
	changedRows := func() string {
		if rows != 0 {
			return fmt.Sprintf("%d rows were inserted, updated or deleted", rows)
		}
		return ""
	}
	schemaAsItWas := func() string {
		switch {
		case len(gone) > 0:
			return "gone after it: " + list(gone)
		case len(altered) > 0:
			return "altered by it: " + list(altered)
		}
		return ""
	}
	internal := func(o object) bool { return strings.HasPrefix(o.name, "sqlite_") }
	kind, name := "", ""
	if first == "CREATE" || first == "DROP" || first == "ALTER" {
		kind, name = named(text)
	}
	switch first {
	case "INSERT", "UPDATE", "DELETE", "REPLACE", "WITH":
		if what := schemaAsItWas(); what != "" {
			return "a statement that writes rows changed the schema - " + what
		}
		if len(added) > 0 {
			return "a statement that writes rows changed the schema - new after it: " + list(added)
		}
		return ""
	case "CREATE":
		if what := schemaAsItWas(); what != "" {
			return "a CREATE took away or altered what was there - " + what
		}
		// the one object it names, and what sqlite makes for it
		var root *object
		for i, o := range added {
			if o.kind == kind && strings.EqualFold(o.name, name) && isVirtual(o) == virtual {
				root = &added[i]
			}
		}
		tables := 0
		for _, o := range added {
			switch {
			case root != nil && o == *root:
			case virtual && root != nil && keeps(*root, o):
			case !virtual && kind == "table" && internal(o):
				// its automatic indexes, and sqlite_sequence with the first AUTOINCREMENT
			default:
				return "a CREATE made more than the one " + kind + " it names - new after it: " + list(added)
			}
			if o.kind == "table" {
				tables++
			}
		}
		// a virtual table's module writes rows of its own tables as it is made
		if virtual && rows <= int64(tables) {
			return ""
		}
		if what := changedRows(); what != "" {
			return "a CREATE changed rows - " + what
		}
		return ""
	case "DROP":
		if len(altered) > 0 {
			return "a DROP altered what it did not drop - " + list(altered)
		}
		if len(added) > 0 {
			return "a DROP made something - new after it: " + list(added)
		}
		if what := dropped(kind, name, gone); what != "" {
			return what
		}
		if what := changedRows(); what != "" {
			return "a DROP changed rows - " + what
		}
		return ""
	case "ALTER":
		return alteredBy(text, name, gone, altered, added, before, after, rows)
	}
	if what := schemaAsItWas(); what != "" {
		return "a statement that is no CREATE, DROP or ALTER changed the schema - " + what
	}
	for _, o := range added {
		// ANALYZE makes sqlite_stat1 and its like
		if !internal(o) || (first != "ANALYZE" && first != "VACUUM") {
			return "a statement that is no CREATE, DROP or ALTER changed the schema - new after it: " + list(added)
		}
	}
	if what := changedRows(); what != "" {
		return "a statement that is no INSERT, UPDATE or DELETE changed rows - " + what
	}
	return ""
}

// dropped is what went with a DROP that is not the one object it names and
// what hangs on it: a table's indexes and triggers, a view's triggers, a
// virtual table's own tables
func dropped(kind, name string, gone []object) string {
	if len(gone) == 0 {
		return ""
	}
	switch kind {
	case "table", "index", "view", "trigger":
	default:
		return "a DROP the reader could not read took away " + list(gone)
	}
	var root *object
	for i, o := range gone {
		if o.kind == kind && strings.EqualFold(o.name, name) {
			root = &gone[i]
		}
	}
	if root == nil {
		return "a DROP took away what it does not name - gone after it: " + list(gone)
	}
	for _, o := range gone {
		hangs := o == *root
		if kind == "table" || kind == "view" {
			hangs = hangs || ((o.kind == "index" || o.kind == "trigger") && strings.EqualFold(o.table, root.name))
		}
		if isVirtual(*root) {
			hangs = hangs || keeps(*root, o)
		}
		if !hangs {
			return "a DROP " + strings.ToUpper(kind) + " took away more than the one " + kind + " it names and what hangs on it - gone after it: " + list(gone)
		}
	}
	return ""
}

// wordsIn is how many words the reader finds in the text of an object
func wordsIn(sql string) int {
	n := 0
	for _, s := range split(sql, false) {
		n += len(cut(s.words))
	}
	return n
}

// alteredBy is what an ALTER TABLE did that its form does not do
func alteredBy(text, name string, gone, altered, added []object, before, after map[string]object, rows int64) string {
	changedRows := func() string {
		return fmt.Sprintf("an ALTER changed rows - %d rows were inserted, updated or deleted", rows)
	}
	renamesTable, renames, adds := false, false, false
	// the first of the words that say what the ALTER does
	w := head(text, 14)
	for i := range w {
		if i < 3 || w[i].quoted {
			continue
		}
		up := strings.ToUpper(w[i].text)
		if up != "RENAME" && up != "ADD" && up != "DROP" {
			continue
		}
		switch {
		case up == "RENAME" && i+1 < len(w) && !w[i+1].quoted && strings.EqualFold(w[i+1].text, "TO"):
			renamesTable = true
		case up == "RENAME":
			renames = true
		case up == "ADD":
			adds = true
		}
		break
	}
	// a name is rewritten where it stands: what refers to the table or the
	// column has, after it, the words it had
	sameWords := func() string {
		for _, o := range altered {
			key := o.kind + " " + o.name
			if o.temp {
				key = "temp " + key
			}
			if wordsIn(o.sql) != wordsIn(after[key].sql) {
				return "a rename took words out of, or put words into, " + o.String() + ", where it writes a new name and no more"
			}
		}
		return ""
	}
	if renamesTable {
		var root *object
		for i, o := range gone {
			if o.kind == "table" && strings.EqualFold(o.name, name) {
				root = &gone[i]
			}
		}
		if root == nil {
			if len(gone) == 0 && len(added) == 0 && rows == 0 {
				// renamed to the name it has
				return sameWords()
			}
			return "a rename of a table took away what it does not name - gone after it: " + list(gone)
		}
		// the table under its new name, a virtual table's own tables under
		// theirs, and the indexes sqlite named after them
		tables, made := 0, 0
		for _, o := range gone {
			switch {
			case o == *root, isVirtual(*root) && keeps(*root, o):
				if o.kind == "table" {
					tables++
				}
			case o.kind == "index" && strings.HasPrefix(o.name, "sqlite_autoindex_"):
			default:
				return "a rename of a table took away " + list(gone)
			}
		}
		var renamed *object
		for i, o := range added {
			if o.kind == "table" && isVirtual(o) == isVirtual(*root) && (renamed == nil || len(o.name) < len(renamed.name)) {
				renamed = &added[i]
			}
		}
		for _, o := range added {
			switch {
			case renamed != nil && (o == *renamed || (isVirtual(*renamed) && keeps(*renamed, o))):
				if o.kind == "table" {
					made++
				}
			case o.kind == "index" && strings.HasPrefix(o.name, "sqlite_autoindex_"):
			default:
				return "a rename of a table made " + list(added)
			}
		}
		if made != tables {
			return "a rename of a table took away " + list(gone) + " and made " + list(added)
		}
		// a virtual table's module moves the rows it keeps about its tables
		if rows != 0 && !(isVirtual(*root) && rows <= int64(tables)) {
			return changedRows()
		}
		return sameWords()
	}
	if rows != 0 {
		return changedRows()
	}
	if len(gone) > 0 {
		return "an ALTER TABLE that renames no table took away " + list(gone)
	}
	if len(added) > 0 {
		return "an ALTER TABLE made " + list(added)
	}
	tables := 0
	for _, o := range altered {
		if o.kind != "table" {
			continue
		}
		tables++
		if !renames && !strings.EqualFold(o.name, name) {
			return "an ALTER TABLE altered a table it does not name - " + list(altered)
		}
	}
	if renames {
		// a column renamed is renamed in every index, trigger and view too
		return sameWords()
	}
	if tables > 1 {
		return "an ALTER TABLE altered more than one table - " + list(altered)
	}
	if adds && len(altered) == 1 {
		// ADD COLUMN writes the column into the table's text and takes
		// nothing out of it
		key := altered[0].kind + " " + altered[0].name
		if altered[0].temp {
			key = "temp " + key
		}
		was, is := altered[0].sql, after[key].sql
		head := 0
		for head < len(was) && head < len(is) && was[head] == is[head] {
			head++
		}
		tail := 0
		for tail < len(was)-head && tail < len(is)-head && was[len(was)-1-tail] == is[len(is)-1-tail] {
			tail++
		}
		if head+tail < len(was) {
			return "an ADD COLUMN took something out of the table's definition - altered by it: " + list(altered)
		}
	}
	return ""
}
