// verifies the docs mechanically: every internal link (markdown, html
// href/src, bare docs/*.md mention) points at a file that exists with the
// anchors it names, and every ts/tsx fenced block typechecks against the
// example app's tsconfig and generated types. blocks marked `no-check` in
// the fence info string are intentionally partial and skipped; one marked
// `continues` is the next lines of the block before it - "and in the same
// file" - and is compiled as part of that file; one marked `alone` is
// compiled in a program of its own, for a file that augments a type the
// example app augments another way. no deps.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const repoBlob = "https://github.com/LuigiDavideMicca/borgo/blob/main/";
const sources = [
  "README.md",
  "VISION.md",
  "CONTRIBUTING.md",
  // every docs/*.md is picked up here, new pages included: listing one
  // explicitly would check it twice and collide in the go scratch package,
  // where the package directory is named after the source's first index
  ...readdirSync("docs")
    .filter((f) => f.endsWith(".md"))
    .map((f) => `docs/${f}`),
  "packages/borgo/README.md",
  "packages/create-borgo/README.md",
  "packages/create-borgo/templates/base/README.md",
  "packages/create-borgo/templates/minimal/README.md",
  "packages/create-borgo/templates/full/README.md",
  "examples/tasks/README.md",
];

// the ids GitHub gives headings, as site/scripts/content.ts's slugger reads
// them: letters, marks, digits, hyphens and connector punctuation stay - the
// underscore of "What /_image answers" is in its id, what-_image-answers.
// This check dropped it, so a link it passed was one the site's own check,
// and GitHub, did not find
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[`*]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .trim()
    .replace(/ /g, "-");

const anchorsOf = (file: string) => {
  const anchors = new Set<string>();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^#{1,6}\s+(.*)$/);
    if (m) anchors.add(slug(m[1]));
  }
  return anchors;
};

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`  x ${msg}`);
};

const stripFences = (text: string) => text.replace(/```[\s\S]*?```/g, "");

const checkTarget = (source: string, raw: string) => {
  let target = raw;
  if (target.startsWith(repoBlob)) target = resolve(target.slice(repoBlob.length));
  else if (/^[a-z]+:/i.test(target)) return;

  const [path, anchor] = target.split("#");
  const file = path === "" ? resolve(source) : path.startsWith("/") || /^[A-Za-z]:/.test(path) ? path : join(dirname(source), path);
  if (!existsSync(file)) {
    fail(`${source}: broken link ${raw}`);
    return;
  }
  if (anchor && file.endsWith(".md") && !anchorsOf(file).has(anchor)) {
    fail(`${source}: missing anchor #${anchor} in ${raw}`);
  }
};

for (const source of sources) {
  if (!existsSync(source)) {
    fail(`${source}: file listed for checking does not exist`);
    continue;
  }
  const raw = readFileSync(source, "utf8");
  // code spans and fenced blocks are not links: borgo.Bind[T](r) is code
  const text = stripFences(raw).replace(/`[^`\n]*`/g, "");
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) checkTarget(source, m[1]);
  // html rides in markdown too: <a href>, <img src>
  for (const m of text.matchAll(/<[a-z][^>]*\s(?:href|src)="([^"]+)"/g)) checkTarget(source, m[1]);
  // a row that a blank line cuts off its table is drawn as a paragraph full of pipes
  const blocks = raw.replace(/\r/g, "").replace(/^\s*```[\s\S]*?^\s*```/gm, "").split(/\n\s*\n/);
  for (const block of blocks) {
    const [row, under] = block.replace(/^\n+/, "").split("\n");
    if (row.startsWith("|") && !/^\|[-| :]+\|\s*$/.test(under ?? "")) fail(`${source}: a table row with no table above it: ${row.slice(0, 80)}`);
  }
  // bare prose mentions like `docs/realtime.md` are root-relative promises
  for (const m of stripFences(raw).matchAll(/(?<![\w/.([])docs\/[\w.-]+\.md/g)) {
    if (!existsSync(m[0])) fail(`${source}: mentions ${m[0]}, which does not exist`);
  }
}

// ts/tsx snippets become one module each in a scratch dir inside the example
// app, so "borgo-framework" and "../.borgo/api-types" resolve exactly as they
// do from a real pages/ file, and one tsc pass checks them all
const appDir = "examples/tasks";
const scratch = join(appDir, ".doc-snippets");
const goScratch = join(appDir, "docsnippets");

// both are gitignored, and `gofmt -l .` does not read gitignore - nor do `go
// build ./...`, `go vet` or `go test`, which walk the example app's module and
// compile whatever is sitting in it. so a failed run used to hand the next
// person ten unformatted files they did not write and a red gofmt that stayed
// red until someone deleted the directory by hand. removing them only where
// the run succeeds is not enough for the same reason a `finally` exists: the
// path that leaves the mess is the path that fails. an empty snippet list
// leaked too - the mkdir below is unconditional, the old rmSync was not.
process.on("exit", () => {
  const dirs = [scratch, goScratch];
  if (process.env.BORGO_KEEP_DOC_SNIPPETS) {
    const kept = dirs.filter(existsSync);
    if (kept.length) console.error(`\nkept for inspection: ${kept.join(" ")}`);
    return;
  }
  for (const dir of dirs) {
    // retried, and never allowed to fail the check. On windows a file held
    // open by something else - an editor's go language server loads
    // docsnippets/*.go the moment they appear - refuses deletion for a
    // moment, and a throw here exited 1 after "docs ok" had printed: a green
    // check reported red, twice in two days, with nothing to reproduce it
    // on a quiet machine. node retries EBUSY, EPERM and ENOTEMPTY itself.
    // A directory that still cannot go is named, because the reason this
    // cleanup exists is that a leftover breaks gofmt for the next person
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      console.error(`\ncould not remove ${dir} (${(error as Error).message}) - delete it before running gofmt`);
    }
  }
});

// parts: a snippet a `continues` block was appended to has one per block -
// the line of the scratch file its body starts after, and the line of its fence
type Snippet = { file: string; source: string; fenceLine: number; body?: string[]; parts?: { after: number; fenceLine: number }[]; alone?: boolean };
const snippets: Snippet[] = [];

// the line of the docs a line of a scratch file is
const docLine = (s: Snippet, line: number) => {
  const part = [...(s.parts ?? [])].reverse().find((p) => line > p.after) ?? { after: 0, fenceLine: s.fenceLine };
  return part.fenceLine + (line - part.after);
};

// retried like the cleanup on exit, and for the same holder - measured the
// same day: EBUSY on docsnippets while an editor's language server had it
// open. Not swallowed here: running on stale snippets would pass a check
// that did not look at the current docs
rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
mkdirSync(scratch, { recursive: true });

for (const source of sources) {
  if (!existsSync(source)) continue;
  const lines = readFileSync(source, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const fence = lines[i].match(/^```(ts|tsx|typescript)\b(.*)$/);
    if (!fence) continue;
    const start = i;
    const body: string[] = [];
    while (++i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i]);
    if (fence[2].includes("no-check")) continue;
    // "and in the same file": the lines that follow the block before it, in
    // one module with it. A block that was marked no-check to say so was
    // checked by nothing - docs/content.md's `declare module` used a type
    // the file above it never imported, and an app that copied the two got
    // TS2304 from the page that taught it
    if (/(^|\s)continues(\s|$)/.test(fence[2])) {
      const before = snippets.at(-1);
      if (!before || before.source !== source || !before.body) {
        fail(`${source}:${start + 1}: a block marked continues follows no checked ts block of this file`);
        continue;
      }
      before.parts ??= [{ after: 0, fenceLine: before.fenceLine }];
      // a blank line between the two, as a file would have
      before.body.push("");
      before.parts.push({ after: before.body.length, fenceLine: start + 1 });
      before.body.push(...body);
      continue;
    }
    const ext = fence[1] === "tsx" ? "tsx" : "ts";
    // a content.ts with its `declare module` beside the example app's own
    // would be two declarations of one interface that disagree: such a file
    // is a program of its own, where its augmentation is the only one
    const alone = /(^|\s)alone(\s|$)/.test(fence[2]);
    const file = alone ? `alone-${snippets.length}/snippet-${snippets.length}.${ext}` : `snippet-${snippets.length}.${ext}`;
    snippets.push({ file, source, fenceLine: start + 1, body, ...(alone ? { alone } : {}) });
  }
}
for (const s of snippets) {
  const body = s.body!;
  // a block without imports or exports must still be a module, not a
  // global script: snippets cannot collide, augmentations must augment
  const isModule = body.some((l) => /^(import|export)[\s{]/.test(l));
  mkdirSync(dirname(join(scratch, s.file)), { recursive: true });
  writeFileSync(join(scratch, s.file), body.join("\n") + (isModule ? "\n" : "\nexport {};\n"));
  if (s.alone) {
    writeFileSync(
      join(scratch, dirname(s.file), "tsconfig.json"),
      JSON.stringify({ extends: "../../tsconfig.json", include: ["./*", "../../.borgo/api-types.d.ts", "../../ws-events.d.ts"] }, null, 2),
    );
  }
}

if (snippets.length) {
  writeFileSync(
    join(scratch, "tsconfig.json"),
    JSON.stringify(
      { extends: "../tsconfig.json", include: ["./**/*", "../.borgo/api-types.d.ts", "../ws-events.d.ts", "../content.ts"], exclude: ["./alone-*"] },
      null,
      2,
    ),
  );
  // one pass for the snippets that share a program, and one for each that is alone, all at once
  const projects = [".doc-snippets", ...snippets.filter((s) => s.alone).map((s) => `.doc-snippets/${dirname(s.file)}`)];
  const runs = await Promise.all(
    projects.map(async (project) => {
      const tsc = Bun.spawn(["bunx", "tsc", "--noEmit", "-p", project], { cwd: appDir, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, exitCode] = await Promise.all([new Response(tsc.stdout).text(), new Response(tsc.stderr).text(), tsc.exited]);
      return { exitCode, out: stdout + stderr };
    }),
  );
  for (const { exitCode, out } of runs) {
    if (exitCode === 0) continue;
    const before = failures;
    for (const line of out.split(/\r?\n/)) {
      // .doc-snippets/snippet-3.tsx(12,5): error ... -> doc file and line
      const m = line.match(/snippet-(\d+)\.tsx?\((\d+),(\d+)\)(.*)$/);
      if (!m) continue;
      const s = snippets[Number(m[1])];
      fail(`${s.source}:${docLine(s, Number(m[2]))}${m[4]}`);
    }
    if (failures === before) fail(`snippet typecheck failed:\n${out}`);
  }
}

// go snippets get the same treatment: each becomes one file in a scratch
// package inside the example app's module, so "github.com/LuigiDavideMicca/borgo/v2"
// resolves as it does from a real api/ file, and one `go build` checks them
// all. a block that is a fragment (no package-level declaration to hang the
// imports off) marks itself no-check, like its typescript siblings
const goSnippets: Snippet[] = [];
rmSync(goScratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
mkdirSync(goScratch, { recursive: true });

// go imports are file-scoped, so every snippet file carries the block; the
// blank bindings keep an unused import from failing the build and can be
// repeated across files because the blank identifier never collides
const GO_IMPORTS = `import (
	"bytes"
	"context"
	"crypto/tls"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/account"
	"github.com/LuigiDavideMicca/borgo/v2/cron"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/limitpg"
	"github.com/LuigiDavideMicca/borgo/v2/mail/mailtest"
	"github.com/LuigiDavideMicca/borgo/v2/oidc"
	"github.com/LuigiDavideMicca/borgo/v2/passkey"
	"github.com/LuigiDavideMicca/borgo/v2/totp"
	"github.com/LuigiDavideMicca/borgo/v2/migrate"
	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

var (
	_ = bytes.NewBuffer
	_ = context.Background
	_ = tls.Dial
	_ = fmt.Sprintf
	_ = fs.Sub
	_ = os.Exit
	_ = mime.QEncoding
	_ = quotedprintable.NewWriter
	_ = mail.ParseAddress
	_ = smtp.NewClient
	_ = textproto.Error{}
	_ = regexp.MustCompile
	_ = strings.Cut
	_ = unicode.IsControl
	_ = utf16.RuneLen
	_ = utf8.RuneLen
	_ = sql.ErrNoRows
	_ = json.Marshal
	_ = errors.New
	_ = log.Printf
	_ = net.SplitHostPort
	_ = http.StatusOK
	_ = path.Clean
	_ = strconv.Itoa
	_ = sync.Mutex{}
	_ = time.Now
	_ = borgo.Serve
	_ = account.NewMemoryStore
	_ = cron.New
	_ = jobs.New
	_ = limitpg.New
	_ = oidc.Challenge
	_ = mailtest.Links
	_ = passkey.AlgES256
	_ = totp.NewSecret
	_ = storage.ValidKey
	_ = migrate.New
)
`;

// "mail" is the name of net/mail and of borgo's own package mail, and a block
// can mean only one: it gets net/mail when it uses what only net/mail has,
// and borgo's otherwise. The two blocks have as many lines, so a line of a
// failure is found the same way
const usesNetMail = (text: string) => /\bmail\.(ParseAddress|ParseAddressList|ReadMessage|Address\b|AddressParser\b)/.test(text);
const goImportsFor = (text: string) =>
  usesNetMail(text)
    ? GO_IMPORTS
    : GO_IMPORTS.replace('"net/mail"', '"github.com/LuigiDavideMicca/borgo/v2/mail"').replace("_ = mail.ParseAddress", "_ = mail.Compose");

// the domain the docs write about. a page gets only the ones it does not
// declare itself, so an example is free to define its own Task
const GO_DOMAIN: Record<string, string> = {
  Task: "type Task struct {\n\tID    int    `json:\"id\"`\n\tTitle string `json:\"title\"`\n\tBody  string `json:\"body\"`\n}",
  TaskList: "type TaskList struct {\n\tTasks []Task `json:\"tasks\"`\n}",
  TaskCreate: "type TaskCreate struct {\n\tTitle string `json:\"title\"`\n\tBody  string `json:\"body\"`\n}",
  User: "type User struct {\n\tUsername string `json:\"username\"`\n\tHash     string `json:\"-\"`\n}",
  Me: "type Me struct {\n\tUsername string `json:\"username\"`\n}",
  TaskItem: "type TaskItem struct {\n\tTask Task `json:\"task\"`\n}",
};

// the app-side pieces docs legitimately elide - a store, a handler, the data
// itself. stubbed so an example that names one still compiles
const GO_STUBS = `var tasks []Task

var db = struct {
	Order func(string) *struct{ Find func(any) *struct{ Error error } }
}{}

func lookupUser(ctx context.Context, username string) (User, string, error) { return User{}, "", nil }

func createUser(ctx context.Context, username, hash string) (User, error) { return User{}, nil }

func currentUser(w http.ResponseWriter, r *http.Request) {}
`;

for (const source of sources) {
  if (!existsSync(source)) continue;
  const lines = readFileSync(source, "utf8").split(/\r?\n/);
  const blocks: Array<{ text: string; fenceLine: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = lines[i].match(/^```go\b(.*)$/);
    if (!fence) continue;
    const start = i;
    const body: string[] = [];
    while (++i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i]);
    if (fence[1].includes("no-check")) continue;
    const text = body.join("\n");
    // only whole declarations compile on their own; a bare statement or an
    // expression is a fragment the reader will paste into a function
    if (!/^\s*(func|type|var|const)\b/m.test(text)) continue;
    blocks.push({ text, fenceLine: start + 1 });
  }
  if (!blocks.length) continue;

  // one package per page, one file per block: a page's blocks are written to
  // be read in order, so a type declared in an earlier one is in scope for
  // the later ones - exactly as it is for the reader
  const pkg = `p${sources.indexOf(source)}`;
  const dir = join(goScratch, pkg);
  mkdirSync(dir, { recursive: true });
  const declared = new Set<string>();
  for (const b of blocks) for (const m of b.text.matchAll(/^type (\w+)/gm)) declared.add(m[1]);
  for (const b of blocks) for (const m of b.text.matchAll(/^(?:func|var) (\w+)/gm)) declared.add(m[1]);
  const domain = Object.entries(GO_DOMAIN)
    .filter(([name]) => !declared.has(name))
    .map(([, decl]) => decl)
    .join("\n\n");
  const stubs = GO_STUBS.split("\n\n")
    .filter((decl) => {
      const name = decl.match(/^(?:func|var) (\w+)/)?.[1];
      return name && !declared.has(name);
    })
    .join("\n\n");
  writeFileSync(join(dir, "domain.go"), `package ${pkg}\n\n${GO_IMPORTS}\n${domain}\n\n${stubs}\n`);
  for (const b of blocks) {
    const n = goSnippets.length;
    writeFileSync(join(dir, `s${n}.go`), `package ${pkg}\n\n${goImportsFor(b.text)}\n${b.text}\n`);
    goSnippets.push({ file: `${pkg}/s${n}`, source, fenceLine: b.fenceLine });
  }
}

if (goSnippets.length) {
  const build = Bun.spawnSync(["go", "build", "./docsnippets/..."], {
    cwd: appDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (build.exitCode !== 0) {
    const out = build.stdout.toString() + build.stderr.toString();
    const before = failures;
    for (const line of out.split(/\r?\n/)) {
      // ./docsnippets/p7/s12.go:34:2: error -> doc file and line. the file
      // name is what the loop above writes, s<n>.go: matching anything else
      // silently drops every go failure into the raw dump below
      const m = line.match(/[\\/]s(\d+)\.go:(\d+):(\d+):(.*)$/);
      if (!m) continue;
      const s = goSnippets[Number(m[1])];
      // the generated file prepends a package clause and the import block
      const offset = GO_IMPORTS.split("\n").length + 2;
      fail(`${s.source}:${s.fenceLine + Number(m[2]) - offset}:${m[4]}`);
    }
    if (failures === before) fail(`go snippet build failed:\n${out}`);
  }
}

if (failures) {
  console.error(`\n${failures} doc problem(s)`);
  process.exit(1);
}
console.log(
  `docs ok (${sources.length} files, ${snippets.length} ts + ${goSnippets.length} go snippets compiled)`,
);
