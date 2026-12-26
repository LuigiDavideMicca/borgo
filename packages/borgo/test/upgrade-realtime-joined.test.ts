// borgo upgrade names every place an app writes the event name "__joined",
// which the relay keeps for itself since 2.0, and edits none of them.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upgrade } from "../src/upgrade";

const app = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-joined-"));
  writeFileSync(join(root, "index.html"), "<html><head></head><body></body></html>");
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "borgo-framework": "^1.7.0", react: "^19.3.1", "react-dom": "^19.3.1" } }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
};

describe("2.0/realtime-joined", () => {
  test("names each line that writes the event, in Go and in the browser's code", async () => {
    const root = app({
      "api/rooms.go": 'package api\n\nfunc join() {\n\tborgo.Push("room:"+id, "__joined", who)\n}\n',
      "api/rooms_test.go": 'package api\n\nvar _ = "__joined"\n',
      "pages/room.tsx": "subscribe(topic, (event, data) => {\n  if (event === '__joined') add(data);\n});\nchannel.publish(`__joined`, me);\n",
      "pages/other.tsx": "// the member has __joined the room\nconst joined = user.__joined;\n",
    });
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      const step = report.steps.find((s) => s.id === "2.0/realtime-joined")!;
      expect(step.docs).toBe("upgrading.md#realtime");
      expect(step.findings.map((f) => [f.file, f.line, f.kind]).sort()).toEqual([
        ["api/rooms.go", 4, "manual"],
        ["pages/room.tsx", 2, "manual"],
        ["pages/room.tsx", 4, "manual"],
      ]);
      expect(step.findings[0]!.message).toContain("relay's own");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an app that never names it has nothing to be told", async () => {
    const root = app({ "api/rooms.go": 'package api\n\nfunc send() { borgo.Push("room", "message", 1) }\n', "pages/room.tsx": 'subscribe("room", () => {});\n' });
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      expect(report.steps.find((s) => s.id === "2.0/realtime-joined")?.findings ?? []).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
