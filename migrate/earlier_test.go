package migrate

// earlier is what the files of the package kit before the one a test reads
// have created: the tables and the indexes the tests' statements alter, index
// and drop. A statement on a table no file created is refused before its form
// is read (TestAPackageAltersAndDropsOnlyWhatItsFilesCreated), and these tests
// are about the forms.
func earlier() *created {
	names := newCreated()
	for _, t := range []string{"kit_t", "kit_a", "kit_b", "kit_u", "kit_notes"} {
		names.tables[t] = true
	}
	for index, table := range map[string]string{"kit_i": "kit_t", "kit_j": "kit_t", "kit_notes_title": "kit_notes"} {
		names.indexes[index] = table
	}
	return names
}

// oneFile is a migrator whose one package has the file a test is about,
// 0001_x.sql, after an earlier one that created the tables and the index the
// tests' statements are written on - so that what is refused is refused for
// what the test wrote, not for a table nobody made.
func oneFile(dialect Dialect, pkg, sql string) *Migrator {
	p := TablePrefix(pkg)
	before := ""
	for _, t := range []string{"t", "a", "b", "u", "views", "notes"} {
		before += "create table " + p + t + " (id int);\n"
	}
	before += "create index " + p + "i on " + p + "t (id);\n"
	return &Migrator{FS: files(nil), Dialect: dialect, Sources: []Source{{Name: pkg, FS: files(map[string]string{"0000_earlier.sql": before, "0001_x.sql": sql})}}}
}
