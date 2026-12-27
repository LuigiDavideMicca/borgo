package migrate

import (
	"context"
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
// statements the reader read, one Exec each, and looks at what each did: the
// schema (sqlite_master: type, name, tbl_name, sql) before and after, and the
// rows changed (total_changes(), which counts every row inserted, updated or
// deleted on the connection, a trigger's included). What a statement may do
// is decided by its first words alone, the part of it both readers agree on:
//
//	INSERT, UPDATE, DELETE, REPLACE, WITH   rows; the schema stays as it was
//	CREATE ..                               new objects; none gone or altered, no row
//	DROP TABLE|INDEX|VIEW|TRIGGER x         that one object and what hangs on it; no row
//	ALTER TABLE x ..                        that table (a rename: also what refers to it); no row
//	anything else (SELECT, PRAGMA, ..)      nothing: no object gone or altered, no row
//
// Anything else is ErrEffect, and the transaction is rolled back: the
// database is as it was.
//
// What it does not see: rows changed by a statement hidden inside a statement
// that is itself an INSERT, UPDATE or DELETE (the count does not say whose
// rows, nor whether they were deleted); a hidden statement that changed no
// row and no object; what a trigger did when a statement fired it; another
// database, attached or temporary.
type object struct {
	kind, name, table, sql string
}

func schemaOf(ctx context.Context, q querier) (map[string]object, error) {
	rows, err := q.QueryContext(ctx, `select type, name, tbl_name, coalesce(sql, '') from sqlite_master`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]object{}
	for rows.Next() {
		var o object
		if err := rows.Scan(&o.kind, &o.name, &o.table, &o.sql); err != nil {
			return nil, err
		}
		out[o.kind+" "+o.name] = o
	}
	return out, rows.Err()
}

func rowsChanged(ctx context.Context, q querier) (int64, error) {
	var n int64
	err := q.QueryRowContext(ctx, `select total_changes()`).Scan(&n)
	return n, err
}

// sendChecked sends the app's file to sqlite a statement at a time and
// refuses the first whose effect is not its kind's. rolledBack is what the
// refusal says of the statements before it.
func sendChecked(ctx context.Context, q querier, f file, rolledBack bool) error {
	before, err := schemaOf(ctx, q)
	if err != nil {
		return err
	}
	for _, s := range f.statements {
		rows, err := rowsChanged(ctx, q)
		if err != nil {
			return err
		}
		if _, err := q.ExecContext(ctx, s.text); err != nil {
			return fmt.Errorf("at %q: %w", shorten(s.text), err)
		}
		after, err := schemaOf(ctx, q)
		if err != nil {
			return err
		}
		now, err := rowsChanged(ctx, q)
		if err != nil {
			return err
		}
		if what := effect(cut(s.words), before, after, now-rows); what != "" {
			// from its first word, past the comments above it
			begin := skipBlank(f.body, s.from, false)
			line := 1 + strings.Count(f.body[:min(begin, len(f.body))], "\n")
			shown := shorten(statementText(f.body, begin, s))
			left := "The file was rolled back: the database is as it was"
			if !rolledBack {
				left = "The file runs outside a transaction, so nothing was rolled back: what this statement and the ones before it did stays, the statements after it were not sent, and the file is not recorded"
			}
			return fmt.Errorf("%w: %s, at the statement that begins on line %d (%q): %s. Under a gate borgo sends a migration to sqlite one statement at a time and looks at what each did; this one did what a statement of its kind does not do, so sqlite read more in the text than the gate did - most likely a second statement, after a quote, a comment or a byte the two read differently. %s. Write the text so that it is one plain statement per semicolon, and report it to borgo, whose reader is wrong here [BORGO_E9082]", ErrEffect, f.name, line, shown, what, left)
		}
		before = after
	}
	return nil
}

// effect is what a statement did that its kind does not do, or "". tok is
// the statement's words, cut; rows is how many rows changed while it ran.
func effect(tok []string, before, after map[string]object, rows int64) string {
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
	for _, list := range [][]object{gone, altered, added} {
		sort.Slice(list, func(i, j int) bool { return list[i].kind+list[i].name < list[j].kind+list[j].name })
	}
	names := func(list []object) string {
		var out []string
		for _, o := range list {
			out = append(out, o.kind+" "+o.name)
		}
		return strings.Join(out, ", ")
	}
	changedRows := func() string {
		if rows != 0 {
			return fmt.Sprintf("%d rows were inserted, updated or deleted", rows)
		}
		return ""
	}
	schemaAsItWas := func() string {
		switch {
		case len(gone) > 0:
			return "gone after it: " + names(gone)
		case len(altered) > 0:
			return "altered by it: " + names(altered)
		}
		return ""
	}
	first, second := "", ""
	if len(tok) > 0 {
		first = tok[0]
	}
	if len(tok) > 1 {
		second = tok[1]
	}
	if second == "TEMP" || second == "TEMPORARY" || second == "UNIQUE" || second == "VIRTUAL" {
		if len(tok) > 2 {
			second = tok[2]
		}
	}
	internal := func(o object) bool { return strings.HasPrefix(o.name, "sqlite_") }
	switch first {
	case "INSERT", "UPDATE", "DELETE", "REPLACE", "WITH":
		if what := schemaAsItWas(); what != "" {
			return "a statement that writes rows changed the schema - " + what
		}
		if len(added) > 0 {
			return "a statement that writes rows changed the schema - new after it: " + names(added)
		}
		return ""
	case "CREATE":
		if what := schemaAsItWas(); what != "" {
			return "a CREATE took away or altered what was there - " + what
		}
		// a virtual table's module writes rows of its own tables as it is made
		if len(tok) > 1 && tok[1] == "VIRTUAL" {
			return ""
		}
		if what := changedRows(); what != "" {
			return "a CREATE changed rows - " + what
		}
		return ""
	case "DROP":
		if len(altered) > 0 {
			return "a DROP altered what it did not drop - " + names(altered)
		}
		if len(added) > 0 {
			return "a DROP made something - new after it: " + names(added)
		}
		if what := dropped(second, gone, before); what != "" {
			return what
		}
		virtual := false
		for _, o := range gone {
			virtual = virtual || isVirtual(o)
		}
		if what := changedRows(); what != "" && !virtual {
			return "a DROP changed rows - " + what
		}
		return ""
	case "ALTER":
		if what := changedRows(); what != "" {
			return "an ALTER changed rows - " + what
		}
		return alteredBy(tok, gone, altered, added, after)
	}
	if what := schemaAsItWas(); what != "" {
		return "a statement that is no CREATE, DROP or ALTER changed the schema - " + what
	}
	for _, o := range added {
		// ANALYZE makes sqlite_stat1 and its like
		if !internal(o) {
			return "a statement that is no CREATE, DROP or ALTER changed the schema - new after it: " + names(added)
		}
	}
	if what := changedRows(); what != "" {
		return "a statement that is no INSERT, UPDATE or DELETE changed rows - " + what
	}
	return ""
}

func isVirtual(o object) bool {
	return o.kind == "table" && strings.HasPrefix(strings.ToUpper(strings.Join(strings.Fields(o.sql), " ")), "CREATE VIRTUAL TABLE")
}

// dropped is what went with a DROP of the kind named that is not the one
// object and what hangs on it: a table's indexes and triggers, a view's
// triggers, a virtual table's own tables
func dropped(kind string, gone []object, before map[string]object) string {
	if len(gone) == 0 {
		return ""
	}
	list := func() string {
		var out []string
		for _, o := range gone {
			out = append(out, o.kind+" "+o.name)
		}
		return strings.Join(out, ", ")
	}
	want := map[string]string{"TABLE": "table", "INDEX": "index", "VIEW": "view", "TRIGGER": "trigger"}[kind]
	if want == "" {
		return "a DROP the reader could not read took away " + list()
	}
	if want == "index" || want == "trigger" {
		if len(gone) == 1 && gone[0].kind == want {
			return ""
		}
		return "a DROP " + kind + " took away more than one " + want + " - gone after it: " + list()
	}
	// one of them is the table or the view; the rest hang on it
	for _, root := range gone {
		if root.kind != want {
			continue
		}
		all := true
		for _, o := range gone {
			hangs := o.name == root.name || ((o.kind == "index" || o.kind == "trigger") && strings.EqualFold(o.table, root.name))
			if !hangs && isVirtual(root) && o.kind == "table" && strings.HasPrefix(strings.ToLower(o.name), strings.ToLower(root.name)+"_") {
				hangs = true
			}
			if !hangs && (o.kind == "index" || o.kind == "trigger") && isVirtual(root) && strings.HasPrefix(strings.ToLower(o.table), strings.ToLower(root.name)+"_") {
				hangs = true
			}
			all = all && hangs
		}
		if all {
			return ""
		}
	}
	return "a DROP " + kind + " took away more than one " + want + " and what hangs on it - gone after it: " + list()
}

// alteredBy is what an ALTER TABLE did that its form does not do
func alteredBy(tok []string, gone, altered, added []object, after map[string]object) string {
	names := func(list []object) string {
		var out []string
		for _, o := range list {
			out = append(out, o.kind+" "+o.name)
		}
		return strings.Join(out, ", ")
	}
	renamesTable, renames, adds := false, false, false
	// the first of the words that say what the ALTER does
	for i, w := range tok {
		if i < 3 || (w != "RENAME" && w != "ADD" && w != "DROP") {
			continue
		}
		switch {
		case w == "RENAME" && i+1 < len(tok) && tok[i+1] == "TO":
			renamesTable = true
		case w == "RENAME":
			renames = true
		case w == "ADD":
			adds = true
		}
		break
	}
	if renamesTable {
		// the table under its new name, and the indexes sqlite named after it
		tables, made := 0, 0
		for _, o := range gone {
			if o.kind == "table" {
				tables++
			} else if !strings.HasPrefix(o.name, "sqlite_autoindex_") {
				return "a rename of a table took away " + names(gone)
			}
		}
		for _, o := range added {
			if o.kind == "table" {
				made++
			} else if !strings.HasPrefix(o.name, "sqlite_autoindex_") {
				return "a rename of a table made " + names(added)
			}
		}
		if tables > 1 || made != tables {
			return "a rename of a table took away " + names(gone) + " and made " + names(added)
		}
		return ""
	}
	if len(gone) > 0 {
		return "an ALTER TABLE that renames no table took away " + names(gone)
	}
	if len(added) > 0 {
		return "an ALTER TABLE made " + names(added)
	}
	if renames {
		// a column renamed is renamed in every index, trigger and view too
		return ""
	}
	tables := 0
	for _, o := range altered {
		if o.kind == "table" {
			tables++
		}
	}
	if tables > 1 {
		return "an ALTER TABLE altered more than one table - " + names(altered)
	}
	if adds && len(altered) == 1 {
		// ADD COLUMN writes the column into the table's text and takes
		// nothing out of it
		was, is := altered[0].sql, after[altered[0].kind+" "+altered[0].name].sql
		head := 0
		for head < len(was) && head < len(is) && was[head] == is[head] {
			head++
		}
		tail := 0
		for tail < len(was)-head && tail < len(is)-head && was[len(was)-1-tail] == is[len(is)-1-tail] {
			tail++
		}
		if head+tail < len(was) {
			return "an ADD COLUMN took something out of the table's definition - altered by it: " + names(altered)
		}
	}
	return ""
}
