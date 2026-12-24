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
