package borgo

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/LuigiDavideMicca/borgo/migrate"
)

// The third review, T-5: the build hashed the directory of .sql files it
// found beside the package, and the boot kept whatever fs.FS the package
// handed to m.Migrations - another directory, files built in code - so the
// lock's count, tables and hash described files that are not the ones run.
// The digest of what was handed over is now compared with the build's.
func TestTheMigrationsAPackageHandsOverAreTheOnesTheBuildRead(t *testing.T) {
	freshOwners(t)
	prefix, name := freshMount(t)
	read := fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\n")}}
	digest, err := migrate.Digest(read)
	if err != nil || !strings.HasPrefix(digest, "sha256:") {
		t.Fatalf("digest = %q, %v", digest, err)
	}
	// a checkout on windows and one on linux embed the same file
	if crlf, _ := migrate.Digest(fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\r\n")}}); crlf != digest {
		t.Fatalf("CRLF: %s, LF: %s", crlf, digest)
	}
	m := Under(prefix)
	m.Package(name)
	// built in code: one file, the same name, another text
	m.Migrations(fstest.MapFS{"0001_notes.sql": {Data: []byte("create table " + name + "_notes (id integer);\ncreate table " + name + "_more (id integer);\n")}})
	var others []MountedPackage
	for _, p := range MountedPackages() {
		if p.Name != name {
			others = append(others, p)
		}
	}
	set := func(p MountedPackage) {
		owners.mu.Lock()
		owners.expected = &expectedMounts{packages: append(append([]MountedPackage(nil), others...), p)}
		owners.mu.Unlock()
	}
	set(MountedPackage{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: digest})
	err = checkRegistrations("")
	if err == nil || !strings.Contains(err.Error(), "[BORGO_E9077]") || !strings.Contains(err.Error(), name) {
		t.Fatalf("err = %v, want the refusal of migrations the build did not read", err)
	}
	// a generated file of before, which says migrations and no digest: built again, not taken on trust
	set(MountedPackage{Name: name, Prefix: prefix, Migrations: true})
	if err := checkRegistrations(""); err == nil || !strings.Contains(err.Error(), "[BORGO_E9077]") {
		t.Fatalf("no digest in the generated list: err = %v", err)
	}
	// the files the build read
	mounts.mu.Lock()
	m.migrations = read
	mounts.mu.Unlock()
	set(MountedPackage{Name: name, Prefix: prefix, Migrations: true, MigrationsHash: digest})
	if err := checkRegistrations(""); err != nil {
		t.Fatalf("the files the build read, and refused: %v", err)
	}
	// a file more, a file renamed: each is another digest
	for _, other := range []fstest.MapFS{
		{"0001_notes.sql": read["0001_notes.sql"], "0002_more.sql": {Data: []byte("create table " + name + "_more (id integer);\n")}},
		{"0001_other.sql": read["0001_notes.sql"]},
		{},
	} {
		mounts.mu.Lock()
		m.migrations = other
		mounts.mu.Unlock()
		if err := checkRegistrations(""); err == nil || !strings.Contains(err.Error(), "[BORGO_E9077]") {
			t.Fatalf("%v: err = %v", other, err)
		}
	}
}

// The same in a binary of its own, through Serve: an app that mounts a
// package of its module, with the generated list a build would have written
// for the directory the package embeds. Handed those files the app gets past
// the check; handed files built in code, it does not start.
func TestABinaryWhosePackageHandsOverOtherMigrationsDoesNotServe(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	write := func(path, text string) {
		t.Helper()
		full := filepath.Join(dir, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mod, err := os.ReadFile(filepath.Join(root, "go.mod"))
	if err != nil {
		t.Fatal(err)
	}
	sum, _ := os.ReadFile(filepath.Join(root, "go.sum"))
	// borgo's own requirements, so that nothing is resolved from the network
	var requires []string
	goVersion := "1.24"
	for _, line := range strings.Split(strings.ReplaceAll(string(mod), "\r\n", "\n"), "\n") {
		f := strings.Fields(line)
		switch {
		case len(f) == 2 && f[0] == "go":
			goVersion = f[1]
		case len(f) >= 2 && strings.Contains(f[0], ".") && strings.HasPrefix(f[1], "v"):
			requires = append(requires, "\t"+f[0]+" "+f[1])
		case len(f) >= 3 && f[0] == "require" && strings.HasPrefix(f[2], "v"):
			requires = append(requires, "\t"+f[1]+" "+f[2])
		}
	}
	const sql = "create table kit_notes (id integer);\n"
	digest, err := migrate.Digest(fstest.MapFS{"0001_notes.sql": {Data: []byte(sql)}})
	if err != nil {
		t.Fatal(err)
	}
	write("go.mod", "module example.com/shop\n\ngo "+goVersion+"\n\nrequire (\n\t"+borgoImport+" v0.0.0\n"+strings.Join(requires, "\n")+"\n)\n\nreplace "+borgoImport+" => "+filepath.ToSlash(root)+"\n")
	write("go.sum", string(sum))
	write("kit/migrations/0001_notes.sql", sql)
	write("kit/kit.go", `package kit

import (
	"embed"
	"io/fs"
	"os"
	"testing/fstest"

	"`+borgoImport+`"
)

//go:embed migrations/*.sql
var embedded embed.FS

func Mount(m *borgo.Mounter) {
	m.Package("kit")
	files, _ := fs.Sub(embedded, "migrations")
	if os.Getenv("KIT_OTHER") == "1" {
		files = fstest.MapFS{"0001_notes.sql": {Data: []byte("create table kit_notes (id integer);\ncreate table kit_more (id integer);\n")}}
	}
	m.Migrations(files)
}
`)
	// as borgogen writes it for this app
	write("api/borgo.gen.go", "package api\n\nimport \""+borgoImport+"\"\n\nfunc init() {\n\tborgo.ExpectMounted(\"example.com/shop\",\n\t\tborgo.MountedPackage{Name: \"kit\", Prefix: \"/api/kit\", Import: \"example.com/shop/kit\", Migrations: true, MigrationsHash: \""+digest+"\"},\n\t)\n}\n")
	write("main.go", `package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"`+borgoImport+`"
	_ "example.com/shop/api"
	"example.com/shop/kit"
)

func main() {
	kit.Mount(borgo.Under("/api/kit"))
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	err := borgo.ServeContext(ctx)
	fmt.Println("serve:", err)
	if err != nil {
		os.Exit(3)
	}
}
`)
	bin := filepath.Join(dir, "shop.exe")
	build := exec.Command("go", "build", "-o", bin, ".")
	build.Dir = dir
	build.Env = append(os.Environ(), "GOFLAGS=-mod=mod", "GOPROXY=off", "GOWORK=off")
	if out, err := build.CombinedOutput(); err != nil {
		t.Skipf("the fixture does not build here (no network, or a module missing from the cache): %v\n%s", err, out)
	}
	run := func(other string) string {
		cmd := exec.Command(bin)
		cmd.Dir = dir
		// the loopback and a port of the system's choosing, should it get as far as listening
		cmd.Env = append(os.Environ(), "KIT_OTHER="+other, "BORGO_HOST=127.0.0.1", "API_PORT=0", "PORT=0", "SESSION_SECRET="+strings.Repeat("s", 40))
		out, _ := cmd.CombinedOutput()
		return string(out)
	}
	if out := run("1"); !strings.Contains(out, "[BORGO_E9077]") || !strings.Contains(out, "kit") {
		t.Errorf("files built in code: the binary said\n%s\nwant BORGO_E9077", out)
	}
	// the embedded directory the build read: not refused for its migrations, nor for its mounting
	if out := run("0"); strings.Contains(out, "BORGO_E9077") || strings.Contains(out, "BORGO_E906") {
		t.Errorf("the files the build read: the binary said\n%s", out)
	}
}
