// borgo upgrade names each port a compose file of the app publishes on every
// interface - what 1.x wrote and 2.0's own files no longer do - and edits
// nothing: who reaches a port is a person's to decide.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upgrade } from "../src/upgrade";
import { portsOnEveryInterface } from "../src/upgrade/steps/2.0-45-compose-port";

const app = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-port-"));
  writeFileSync(join(root, "index.html"), "<html><head></head><body></body></html>");
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "borgo-framework": "^1.7.0", react: "^19.3.1", "react-dom": "^19.3.1" } }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
};

const ONE = ["services:", "  app:", "    build: .", "    ports:", '      - "3000:3000"', "    environment:", '      PORT: "3000"', ""].join("\n");

describe("2.0/compose-port", () => {
  test("the line of a 1.x compose file is named, asked about and left as it is", async () => {
    const root = app({ "docker-compose.yml": ONE });
    try {
      const report = await upgrade(root, { to: "2.0.0", write: true });
      const step = report.steps.find((s) => s.id === "2.0/compose-port")!;
      expect(step.docs).toBe("upgrading.md#cli-and-tooling");
      expect(step.findings.map((f) => [f.file, f.line, f.kind])).toEqual([["docker-compose.yml", 5, "confirm"]]);
      expect(step.findings[0]!.message).toContain('"127.0.0.1:3000:3000"');
      expect(step.findings[0]!.message).toContain("borgo upgrade --confirm 2.0/compose-port");
      expect(readFileSync(join(root, "docker-compose.yml"), "utf8")).toBe(ONE);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a file that names an address, and an app with no compose file, are told nothing", async () => {
    for (const files of [{ "docker-compose.yml": ONE.replace('"3000:3000"', '"127.0.0.1:3000:3000"') }, {} as Record<string, string>]) {
      const root = app(files);
      try {
        const report = await upgrade(root, { to: "2.0.0" });
        expect(report.steps.find((s) => s.id === "2.0/compose-port")?.findings ?? []).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test("which entries of a ports list are on every interface", () => {
    const text = [
      "services:",
      "  app:",
      "    ports:",
      '      - "3000:3000"', // 4
      "      - 8080:3000 # the old one", // 5
      "      - '9000:9000/tcp'", // 6
      '      - "127.0.0.1:3001:3001"',
      '      - "[::1]:3002:3002"',
      '      - "3003"',
      "    expose:",
      '      - "4000:4000"',
      "  db:",
      '    ports: ["5432:5432", "127.0.0.1:5433:5432"]', // 13
      "    volumes:",
      '      - "10:20"',
      "    # ports:",
      '    #   - "7000:7000"',
    ].join("\r\n");
    expect(portsOnEveryInterface(text)).toEqual([
      { line: 4, mapping: "3000:3000" },
      { line: 5, mapping: "8080:3000" },
      { line: 6, mapping: "9000:9000/tcp" },
      { line: 13, mapping: "5432:5432" },
    ]);
  });
});
