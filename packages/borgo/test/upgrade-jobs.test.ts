// What 2.0 changed in package jobs and no compiler, or only the compiler,
// says: the states Counts tells apart, and the field jobs.Dead gained.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSteps, upgrade } from "../src/upgrade";

const BORGO = "github.com/LuigiDavideMicca/borgo";
let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function found(step: string, files: Record<string, string>, confirm = false) {
  root = mkdtempSync(join(tmpdir(), "borgo-upgrade-jobs-"));
  const all = { "package.json": JSON.stringify({ dependencies: { "borgo-framework": "^1.7.0" } }), "go.mod": `module shop\n\ngo 1.27.5\n\nrequire ${BORGO} v1.7.0\n`, ...(confirm ? { "borgo-upgrade.json": JSON.stringify({ version: 1, confirmed: { [step]: "2027-01-01" } }) } : {}), ...files };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  // the step alone: the others build a Go program to read the same files
  const steps = (await loadSteps()).filter((one) => one.id === step);
  expect(steps).toHaveLength(1);
  return (await upgrade(root, { to: "2.0.0", steps })).steps[0]?.findings ?? [];
}
const at = (all: Awaited<ReturnType<typeof found>>) => all.map((one) => `${one.kind} ${one.file}:${one.line}`);
const go = (...lines: string[]) => ["package api", "", "import (", '\t"context"', "", `\t"${BORGO}/jobs"`, ")", "", ...lines, ""].join("\n");

describe("2.0/jobs-counts", () => {
  const COUNTS = go(
    "func backlog(ctx context.Context, q *jobs.Queue) (n int) {", // 9
    "\tcounts, _ := q.Counts(ctx)",
    "\tfor _, c := range counts {",
    '\t\tif c.State == "ready" { // "ready" alone', // 12
    "\t\t\tn += c.N",
    "\t\t}",
    "\t}",
    '\t// where state = "ready"',
    '\tby := map[string]int{"ready": n}', // 17
    '\tctx.Value("select 1 where state = \'ready\'")',
    "\treturn by[`ready`]", // 19
    "}",
  );
  test("each line that reads the state ready of what Counts answers, once, and closed by a person", async () => {
    const all = await found("2.0/jobs-counts", { "api/work.go": COUNTS });
    expect(at(all)).toEqual(["confirm api/work.go:12", "confirm api/work.go:17", "confirm api/work.go:19"]);
    for (const word of ['"scheduled"', '"retrying"', '"waiting"', "borgo upgrade --confirm 2.0/jobs-counts"]) expect(all[0]!.message).toContain(word);
    rmSync(root, { recursive: true, force: true });
    expect(await found("2.0/jobs-counts", { "api/work.go": COUNTS }, true)).toEqual([]);
  });

  test("counts handed on whole: the call is named, and the page that reads them", async () => {
    const files = {
      "api/work.go": go("func work(ctx context.Context) ([]jobs.Count, error) {", "\treturn queue().Counts(ctx)", "}"),
      "api/stream.go": 'package api\n\nfunc open(s interface{ Send(string) }) { s.Send("ready") }\n',
      "pages/admin.tsx": "const of = (state: string) => 0;\nexport default () => (\n  <p>\n    {of(\"ready\")} {of('running')}\n  </p>\n);\n",
      "pages/index.tsx": 'export default () => <p title="ready">x</p>;\n',
    };
    expect(at(await found("2.0/jobs-counts", files))).toEqual(["confirm api/work.go:10", "confirm pages/admin.tsx:4"]);
  });

  test("an app that never asks for the counts, or has no jobs, is told nothing", async () => {
    expect(await found("2.0/jobs-counts", { "api/work.go": go("var q *jobs.Queue", "", 'func is(state string) bool { return state == "ready" || state == "running" }') })).toEqual([]);
    rmSync(root, { recursive: true, force: true });
    expect(await found("2.0/jobs-counts", { "api/x.go": 'package api\n\nfunc is(s stats) bool { return s.Counts(1)["ready"] }\n' })).toEqual([]);
  });
});

describe("2.0/jobs-dead", () => {
  const FIELDS = ['\tID        int64     `json:"id"`', "\tKind, Key string", "\t// how many runs", "\tAttempts  int", "", '\tLastError string `json:"lastError"`', "\tCreatedAt time.Time // and", "\tDiedAt    time.Time"];
  const dead = (fields: string[], use = "\t\tout = append(out, DeadJob(d))") => go("type DeadJob struct {", ...fields, "}", "", "func all(ctx context.Context, q *jobs.Queue) (out []DeadJob) {", "\tdead, _ := q.Dead(ctx, 50)", "\tfor _, d := range dead {", use, "\t}", "\treturn out", "}");
  const lineOf = (text: string, word: string) => text.slice(0, text.indexOf(word)).split("\n").length;

  test("a conversion to a struct with the fields of 1.x is named, with both ways out", async () => {
    const text = dead(FIELDS);
    const all = await found("2.0/jobs-dead", { "api/work.go": text });
    expect(at(all)).toEqual([`manual api/work.go:${lineOf(text, "DeadJob(d)")}`]);
    expect(all[0]!.message).toContain(`api/work.go:9`);
    expect(all[0]!.message).toContain("Tenant string");
  });

  test("the struct in a type block and the conversion in another file of the app", async () => {
    const types = ["package views", "", 'import "time"', "", "type (", "\tDeadJob struct {", ...FIELDS, "\t}", ")", ""].join("\n");
    const work = go("func one(d jobs.Dead) views.DeadJob { return views.DeadJob(d) }", "", "func back(d views.DeadJob) { _ = jobs.Dead(d) }");
    expect(at(await found("2.0/jobs-dead", { "views/types.go": types, "api/work.go": work }))).toEqual(["manual api/work.go:9", "manual api/work.go:11"]);
  });

  test("closed by either way out, and never opened by what compiles", async () => {
    for (const text of [
      dead([...FIELDS.slice(0, 2), "\tTenant string", ...FIELDS.slice(2)]),
      dead(FIELDS, "\t\tout = append(out, DeadJob{ID: d.ID, Kind: d.Kind, Key: d.Key})"),
      dead(["\tID int64", "\tKind string"], "\t\tout = append(out, DeadJob(d.ID))"),
      go("type DeadJob jobs.Dead", "", "func one(d jobs.Dead) DeadJob { return DeadJob(d) }"),
    ]) {
      expect(await found("2.0/jobs-dead", { "api/work.go": text })).toEqual([]);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
