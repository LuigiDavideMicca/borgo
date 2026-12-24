// borgo upgrade names every font of fonts.ts that 2.0 serves as another file
// than 1.x did, and leaves the question to a person until it is confirmed.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSteps, upgrade } from "../src/upgrade";

const app = (fonts: string | null): string => {
  const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-fonts-"));
  writeFileSync(join(root, "index.html"), "<html><head></head><body></body></html>");
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "borgo-framework": "^1.7.0", react: "^19.3.1", "react-dom": "^19.3.1" } }));
  if (fonts !== null) writeFileSync(join(root, "fonts.ts"), fonts);
  return root;
};

describe("2.0/font-conversion", () => {
  test("names each .ttf, .otf and .woff by its line, and not a .woff2 or an entry that says convert", async () => {
    const root = app(
      [
        'import { defineFont } from "borgo-framework";',
        "export const sans = defineFont({",
        '  family: "Inter",',
        "  src: [",
        '    { path: "fonts/inter-400.ttf", weight: 400 },',
        '    { path: "fonts/inter-700.woff2", weight: 700 },',
        "    { path: 'fonts/inter-900.WOFF', weight: 900 },",
        '    { path: "fonts/inter-italic.otf", style: "italic", convert: false },',
        "  ],",
        "});",
      ].join("\n"),
    );
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      const step = report.steps.find((s) => s.id === "2.0/font-conversion")!;
      expect(step.docs).toBe("upgrading.md#assets-and-content");
      expect(step.findings.map((f) => [f.file, f.line, f.kind])).toEqual([
        ["fonts.ts", 5, "confirm"],
        ["fonts.ts", 7, "confirm"],
      ]);
      expect(step.findings[0]!.message).toContain("fonts/inter-400.ttf is served as a woff2 since 2.0");
      expect(step.findings[0]!.message).toContain("convert: false");
      expect(step.findings[0]!.message).toContain("borgo upgrade --confirm 2.0/font-conversion");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an app of woff2 files, or with no fonts.ts, has nothing to be told", async () => {
    for (const fonts of [null, 'import { defineFont } from "borgo-framework";\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/inter.woff2" }] });\n']) {
      const root = app(fonts);
      try {
        const report = await upgrade(root, { to: "2.0.0" });
        expect(report.steps.find((s) => s.id === "2.0/font-conversion")).toBeUndefined();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
    expect((await loadSteps()).map((s) => s.id)).toContain("2.0/font-conversion");
  });
});
