// borgo upgrade names every .gif of images/, which 2.0 makes and publishes
// and 1.x left alone, and leaves the question to a person until confirmed.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upgrade } from "../src/upgrade";

const app = (files: string[]): string => {
  const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-gif-"));
  writeFileSync(join(root, "index.html"), "<html><head></head><body></body></html>");
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "borgo-framework": "^1.7.0", react: "^19.3.1", "react-dom": "^19.3.1" } }));
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "GIF89a");
  }
  return root;
};

describe("2.0/images-gif", () => {
  test("names each .gif under images/, and none elsewhere", async () => {
    const root = app(["images/hero.gif", "images/team/Wave.GIF", "images/photo.png", "public/spinner.gif", "content/images/x.gif"]);
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      const step = report.steps.find((s) => s.id === "2.0/images-gif")!;
      expect(step.docs).toBe("upgrading.md#tightened-defaults-and-conventions");
      expect(step.findings.map((f) => [f.file, f.kind])).toEqual([
        ["images/hero.gif", "confirm"],
        ["images/team/Wave.GIF", "confirm"],
      ]);
      expect(step.findings[0]!.message).toContain("public/assets");
      expect(step.findings[0]!.message).toContain("borgo upgrade --confirm 2.0/images-gif");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an app with no .gif in images/ has nothing to be told", async () => {
    const root = app(["images/photo.png", "public/spinner.gif"]);
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      expect(report.steps.find((s) => s.id === "2.0/images-gif")?.findings ?? []).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
