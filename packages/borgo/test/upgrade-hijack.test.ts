// borgo upgrade names every call that takes a connection: since 2.0 it is
// refused once the response has begun, where 1.x dropped what was written.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upgrade } from "../src/upgrade";

const app = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-hijack-"));
  writeFileSync(join(root, "index.html"), "<html><head></head><body></body></html>");
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "borgo-framework": "^1.7.0", react: "^19.3.1", "react-dom": "^19.3.1" } }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
};

describe("2.0/hijack-after-write", () => {
  test("names each call that takes a connection, by file and line, and leaves it to a person", async () => {
    const root = app({
      "api/tunnel.go": "package api\n\nfunc tunnel(w http.ResponseWriter, r *http.Request) {\n\tw.WriteHeader(200)\n\tconn, _, err := http.NewResponseController(w).Hijack()\n\t_ = conn\n\t_ = err\n}\n",
      "api/ws.go": "package api\n\nfunc ws(w http.ResponseWriter) {\r\n\th := w.(http.Hijacker)\r\n\th.Hijack()\r\n}\r\n",
      "api/plain.go": "package api\n\n// a comment that says .Hijack() is not a call\nfunc plain() {}\n",
      "api/tunnel_test.go": "package api\n\nfunc x(h http.Hijacker) { h.Hijack() }\n",
    });
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      const step = report.steps.find((s) => s.id === "2.0/hijack-after-write")!;
      expect(step.docs).toBe("upgrading.md#tightened-defaults-and-conventions");
      expect(step.findings.map((f) => [f.file, f.line, f.kind])).toEqual([
        ["api/tunnel.go", 5, "confirm"],
        ["api/ws.go", 5, "confirm"],
      ]);
      expect(step.findings[0]!.message).toContain("borgo.ErrCommitted");
      expect(step.findings[0]!.message).toContain("BORGO_E3101");
      expect(step.findings[0]!.message).toContain("borgo upgrade --confirm 2.0/hijack-after-write");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("names an upgrade made through a library, which has no Hijack call in the app's own files", async () => {
    const root = app({
      "api/gorilla.go":
        'package api\n\nimport (\n\t"net/http"\n\n\t"github.com/gorilla/websocket"\n)\n\nvar upgrader = websocket.Upgrader{}\n\nfunc socket(w http.ResponseWriter, r *http.Request) {\n\tconn, err := upgrader.Upgrade(w, r, nil)\n\t_, _ = conn, err\n}\n',
      "api/coder.go":
        'package api\n\nimport (\n\t"net/http"\n\n\t"github.com/coder/websocket"\n)\n\nfunc live(w http.ResponseWriter, r *http.Request) {\n\tc, err := websocket.Accept(w, r, nil)\n\t_, _ = c, err\n}\n',
      "api/proxy.go":
        'package api\n\nimport (\n\t"net/http"\n\t"net/http/httputil"\n)\n\nfunc tunnel(w http.ResponseWriter, r *http.Request) {\n\tp := &httputil.ReverseProxy{}\n\tp.ServeHTTP(w, r)\n}\n',
      // Upgrade( of something that is no websocket, and a ReverseProxy in a comment: neither is named
      "api/other.go": 'package api\n\n// a ReverseProxy would do\nfunc plan(a account) { a.Upgrade(2) }\n',
      // a method value, a call after the // of an address in a string, and one inside a block comment
      "api/odd.go":
        'package api\n\nfunc odd(h http.Hijacker) {\n\ttake := h.Hijack\n\tlog("see https://example.com/x"); h.Hijack()\n\t/* h.Hijack()\n\t   h.Hijack() */\n\t_ = take\n}\n',
    });
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      const step = report.steps.find((s) => s.id === "2.0/hijack-after-write")!;
      expect(step.findings.map((f) => [f.file, f.line])).toEqual([
        ["api/coder.go", 10],
        ["api/gorilla.go", 12],
        ["api/odd.go", 4],
        ["api/odd.go", 5],
        ["api/proxy.go", 9],
      ]);
      expect(step.findings[1]!.message).toContain("a library");
      expect(step.findings[4]!.message).toContain("ReverseProxy");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an app that takes no connection has nothing to be told", async () => {
    const root = app({ "api/hello.go": "package api\n\nfunc hello() {}\n" });
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      expect(report.steps.find((s) => s.id === "2.0/hijack-after-write")?.findings ?? []).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
