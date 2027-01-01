// borgo audit, code/fill-unguarded: what it says of a middleware, and what of
// the ordinary uses of borgo.IsFill it does not.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { realAuditEnv, runAudit } from "../src/audit";
import { fillGuards } from "../src/audit-fill";
import { tempParent } from "./audit-temp";

const TEMP = tempParent("audit-fill");
afterAll(() => TEMP.remove());
const middleware = (body: string, imported = `"github.com/LuigiDavideMicca/borgo/v2"`) => `package api

import (
	"net/http"

	${imported}
)

// if !borgo.IsFill(r) { http.Error(w, "no", 401) }
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
${body.trim().split("\n").map((line) => `\t\t${line}`).join("\n")}
	})
}
`;
const NEXT = "\nnext.ServeHTTP(w, r)";
const GUARD = `u, ok := borgo.GetSession[User](r)
if !ok {
	borgo.Error(w, http.StatusUnauthorized, "sign in")
	return
}`;
const inside = (head: string, body: string) => `${head} {\n${body}\n}`;

describe("lets a fill past a check", () => {
  const cases: Record<string, string> = {
    "the check, for all but a fill": inside("if !borgo.IsFill(r)", GUARD) + NEXT,
    "a fill goes on, above the check": "if borgo.IsFill(r) {\n\tnext.ServeHTTP(w, r)\n\treturn\n}\n" + GUARD + NEXT,
    "in one condition": `_, ok := borgo.GetSession[User](r)\nif !ok && !borgo.IsFill(r) {\n\thttp.Error(w, "no", 403)\n\treturn\n}` + NEXT,
    "the check in the other branch": `if borgo.IsFill(r) {\n\tnext.ServeHTTP(w, r)\n} else {\n${GUARD}\n\tnext.ServeHTTP(w, r)\n}`,
    "by a name": `fill := borgo.IsFill(r)\nlog.Println("x")\nif !fill {\n${GUARD}\n}` + NEXT,
    "by a name of the condition's own": inside("if fill := borgo.IsFill(r); !fill", GUARD) + NEXT,
    "a redirect to sign in": inside("if !borgo.IsFill(r)", `if user(r) == nil {\n\thttp.Redirect(w, r, "/login", 303)\n\treturn\n}`) + NEXT,
    "a function that is given the answer and says it guards": inside("if !borgo.IsFill(r)", "requireSession(w, r)") + NEXT,
    "an answer of its own, by a return": inside("if !borgo.IsFill(r)", `if s := session(r); s == nil {\n\tnotSignedIn(w)\n\treturn\n}`) + NEXT,
    "a plain call of next": "if borgo.IsFill(r) {\n\tnext(w, r)\n\treturn\n}\n" + GUARD + "\nnext(w, r)",
    "a status alone": inside("if !borgo.IsFill(r) && r.Header.Get(\"Authorization\") == \"\"", "w.WriteHeader(401)\nreturn") + NEXT,
    "compared with false": inside("if borgo.IsFill(r) == false", GUARD) + NEXT,
    "compared with true": inside("if borgo.IsFill(r) != true", GUARD) + NEXT,
    "compared the other way round": inside("if false == borgo.IsFill(r)", GUARD) + NEXT,
    "compared with true, the other way round": inside("if true != borgo.IsFill(r)", GUARD) + NEXT,
    "in parentheses": inside("if !(borgo.IsFill(r))", GUARD) + NEXT,
    "a name compared with false": `fill := borgo.IsFill(r)\n${inside("if fill == false", GUARD)}` + NEXT,
    "allowed, or a fill": `_, ok := borgo.GetSession[User](r)\nallowed := ok || borgo.IsFill(r)\nif !allowed {\n\thttp.Error(w, "no", 401)\n\treturn\n}` + NEXT,
    "a fill, or allowed": `_, ok := borgo.GetSession[User](r)\nallowed := borgo.IsFill(r) || ok\nif !allowed {\n\thttp.Error(w, "no", 401)\n\treturn\n}` + NEXT,
  };
  for (const [what, body] of Object.entries(cases)) test(what, () => expect(fillGuards(middleware(body))).toHaveLength(1));
  test("by another name of the package, with its line", () => {
    expect(fillGuards(middleware(cases["the check, for all but a fill"]!.replaceAll("borgo.", "bg."), `bg "github.com/LuigiDavideMicca/borgo/v2"`))).toEqual([{ line: 12, text: "if !bg.IsFill(r) {" }]);
    expect(fillGuards(middleware(cases["the check, for all but a fill"]!.replaceAll("borgo.", ""), `. "github.com/LuigiDavideMicca/borgo/v2"`))).toHaveLength(1);
  });
});
describe("does not, and nothing is said", () => {
  const cases: Record<string, string> = {
    "the read is skipped, and no check is": inside("if !borgo.IsFill(r)", "logVisit(borgo.GetSession[User](r))") + NEXT,
    "the read is skipped above": "if borgo.IsFill(r) {\n\tnext.ServeHTTP(w, r)\n\treturn\n}\nu, _ := borgo.GetSession[User](r)\nlog.Println(u.Name)" + NEXT,
    "with the visitor in the context": inside("if !borgo.IsFill(r)", `if u, ok := borgo.GetSession[User](r); ok {\n\tnext.ServeHTTP(w, r.WithContext(with(r.Context(), u)))\n\treturn\n}`) + NEXT,
    "the check stands before, for all": GUARD + "\n" + inside("if !borgo.IsFill(r)", "count(u)") + NEXT,
    "the check stands after, for all": inside("if !borgo.IsFill(r)", "count(r)") + "\n" + GUARD + NEXT,
    "a limit on how often": inside("if !borgo.IsFill(r)", `if tooMany(r) {\n\tborgo.Error(w, http.StatusTooManyRequests, "slow down")\n\treturn\n}`) + NEXT,
    "a fill is answered here, with what is everybody's": `if borgo.IsFill(r) {\n\tborgo.JSON(w, 200, public())\n\treturn\n}\n` + GUARD + NEXT,
    "a fill is refused more": inside("if borgo.IsFill(r)", `http.Error(w, "no", 403)\nreturn`) + "\n" + GUARD + NEXT,
    "written in a text": `log.Println("if !borgo.IsFill(r) { http.Error(w, 401) }")\n` + GUARD + NEXT,
    "refused more, compared with true": inside("if borgo.IsFill(r) == true", `http.Error(w, "no", 403)\nreturn`) + "\n" + GUARD + NEXT,
    "a name for the log": `plain := r.Method == "GET" || borgo.IsFill(r)\nif !plain {\n\tcount(r)\n}\n` + GUARD + NEXT,
    "no use of it": GUARD + NEXT,
  };
  for (const [what, body] of Object.entries(cases)) test(what, () => expect(fillGuards(middleware(body))).toEqual([]));
  test("another package's IsFill", () => expect(fillGuards(middleware(inside("if !paint.IsFill(r)", GUARD) + NEXT, `"example.com/paint"`))).toEqual([]));
  test("a function that says something of a fill, and answers nobody", () => expect(fillGuards(`package api\nimport "github.com/LuigiDavideMicca/borgo/v2"\nfunc who(r *http.Request) *User {\n\tif borgo.IsFill(r) {\n\t\treturn nil\n\t}\n\tu, ok := borgo.GetSession[User](r)\n\tif !ok {\n\t\treturn nil\n\t}\n\treturn &u\n}\n`)).toEqual([]));
  test("a file made to keep it busy", () => {
    const began = performance.now();
    for (const body of [",\n".repeat(300_000), "if !borgo.IsFill(r) {\n}\n".repeat(30_000), "if a {".repeat(100_000), "x := borgo.IsFill(r)\n".repeat(30_000), "x := a || ".repeat(60_000), "x = ".repeat(150_000), "if ".repeat(200_000), "(".repeat(300_000), "/* ".repeat(300_000), "func ".repeat(200_000) + "{"]) fillGuards(middleware(body));
    expect(performance.now() - began).toBeLessThan(10_000);
  });
  test("what a half-written file holds does not stop it", () => {
    const whole = middleware(inside("if !borgo.IsFill(r)", GUARD) + NEXT);
    for (let i = 0; i < whole.length; i += 7) expect(() => fillGuards(whole.slice(0, i))).not.toThrow();
  });
});
describe("in the report", () => {
  const app = (files: Record<string, string>) => {
    const root = TEMP.dir();
    for (const [file, text] of Object.entries({ "package.json": "{}", ...files })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return runAudit({ ...realAuditEnv(root), git: { tracked: () => Object.keys(files), ignored: () => [] }, which: () => null, exec: () => null }, { only: ["code"] });
  };
  const bad = middleware(inside("if !borgo.IsFill(r)", GUARD) + NEXT);
  test("a warning, with the file, the line and what to write", async () => {
    const { findings } = await app({ "api/middleware.go": bad, "api/other_test.go": bad, "internal/doors/doors.go": bad });
    expect(findings.map(({ id, severity, file, line }) => [id, severity, file, line])).toEqual([["code/fill-unguarded", "medium", "api/middleware.go", 12], ["code/fill-unguarded", "medium", "internal/doors/doors.go", 12]]);
    expect(findings[0]!.message).toContain("kept and shown to everybody");
    expect(findings[0]!.message).toContain("inside another function");
    expect(findings[0]!.fix).toContain("401");
  });
  test("an app that asks IsFill and shows no such thing is told what was not looked into", async () => {
    const said = async (body: string) => (await app({ "api/middleware.go": middleware(body) })).notChecked.filter((one) => one.group === "code").map((one) => one.why);
    expect((await said(inside("if !borgo.IsFill(r)", "check(r)") + NEXT)).join()).toContain("inside another function");
    expect(await said(GUARD + NEXT)).toEqual([]);
  });
  test("nothing of it in what borgo ships", () => {
    const repo = resolve(import.meta.dir, "../../..");
    const files = ["*.go", "{examples,site,packages/create-borgo,e2e,jobs}/**/*.go"].flatMap((glob) => [...new Bun.Glob(glob).scanSync(repo)]).filter((file) => !file.includes("node_modules"));
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) expect([file, fillGuards(readFileSync(join(repo, file), "utf8"))]).toEqual([file, []]);
  });
});
