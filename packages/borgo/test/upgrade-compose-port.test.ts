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
      '      - "3003"', // 9: a port docker picks, on every address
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
      { line: 4, mapping: "3000:3000", every: true },
      { line: 5, mapping: "8080:3000", every: true },
      { line: 6, mapping: "9000:9000/tcp", every: true },
      { line: 9, mapping: "3003", every: true },
      { line: 13, mapping: "5432:5432", every: true },
    ]);
  });

  // every way compose has to publish on every address, not the one 1.x
  // wrote alone; and a form that cannot be judged is said, never passed
  const judged = (entries: string[]) => portsOnEveryInterface(["services:", "  app:", "    ports:", ...entries.map((e) => `      ${e}`)].join("\n"));
  test.each([
    ['- "0.0.0.0:3000:3000"', "0.0.0.0:3000:3000"],
    ['- "[::]:3000:3000"', "[::]:3000:3000"],
    ["- 3000", "3000"],
    ['- "3000-3005:3000-3005"', "3000-3005:3000-3005"],
    ['- "3000-3005"', "3000-3005"],
    ['- "${PORT}:3000"', "${PORT}:3000"],
    ['- "${PORT:-3000}:3000"', "${PORT:-3000}:3000"],
    ['- "0.0.0.0:${PORT}:3000/udp"', "0.0.0.0:${PORT}:3000/udp"],
  ])("%s is on every interface", (entry, mapping) => {
    expect(judged([entry])).toEqual([{ line: 4, mapping, every: true }]);
  });

  test.each([['- "127.0.0.1:3000:3000"'], ['- "127.0.0.1:${PORT}:3000"'], ['- "[::1]:3000:3000"'], ['- "192.168.1.5:3000-3005:3000-3005"'], ['- "127.0.0.1::3000"']])("%s names an address and is left alone", (entry) => {
    expect(judged([entry])).toEqual([]);
  });

  test("the long form: on every interface without host_ip, or with the address of all", () => {
    expect(judged(["- target: 3000", "  published: 8080", "  protocol: tcp"])).toEqual([{ line: 4, mapping: "published 8080, target 3000", every: true }]);
    expect(judged(["- target: 3000", '  published: "8080"', "  host_ip: 0.0.0.0"])).toEqual([{ line: 4, mapping: "published 8080, target 3000", every: true }]);
    expect(judged(["- target: 3000"])).toEqual([{ line: 4, mapping: "target 3000", every: true }]);
    expect(judged(["- target: 3000", "  published: 8080", "  host_ip: 127.0.0.1"])).toEqual([]);
    expect(judged(["- target: 3000", "  published: 8080", "  host_ip: 127.0.0.1", '- "9000:9000"'])).toEqual([{ line: 7, mapping: "9000:9000", every: true }]);
  });

  test("what cannot be judged is named as that", () => {
    expect(judged(['- "${BIND}:3000:3000"'])).toEqual([{ line: 4, mapping: "${BIND}:3000:3000", every: false }]);
    expect(judged(['- "${PORTS}"'])).toEqual([{ line: 4, mapping: "${PORTS}", every: false }]);
    expect(judged(["- target: 3000", "  published: 8080", "  host_ip: ${BIND}"])).toEqual([{ line: 4, mapping: "published 8080, target 3000", every: false }]);
    expect(judged(["- { target: 3000, published: 8080 }"])).toEqual([{ line: 4, mapping: "{ target: 3000, published: 8080 }", every: false }]);
    expect(portsOnEveryInterface("services:\n  app:\n    ports: *shared\n")).toEqual([{ line: 3, mapping: "*shared", every: false }]);
    expect(portsOnEveryInterface("services:\n  app:\n    ports: [{ target: 3000 }]\n")).toEqual([{ line: 3, mapping: "{ target: 3000 }", every: false }]);
  });

  // what review 3 found still passed in silence
  test("a quoted key is the same key", () => {
    expect(portsOnEveryInterface('services:\n  app:\n    "ports":\n      - "3000:3000"\n')).toEqual([{ line: 4, mapping: "3000:3000", every: true }]);
    expect(portsOnEveryInterface("services:\n  app:\n    'ports': [\"3000:3000\"]\n")).toEqual([{ line: 3, mapping: "3000:3000", every: true }]);
  });

  test("a service written as a flow mapping is named as could not tell", () => {
    expect(portsOnEveryInterface('services:\n  app: { image: x, ports: ["3000:3000"] }\n')).toEqual([{ line: 2, mapping: 'app: { image: x, ports: ["3000:3000"] }', every: false }]);
    expect(portsOnEveryInterface('services: { app: { "ports": ["3000:3000"] } }\n')).toHaveLength(1);
  });

  test.each([['- "[0:0:0:0:0:0:0:0]:3000:3000"'], ['- "[::0]:3000:3000"'], ['- "[0::0]:3000:3000"']])("%s is the address of all, spelled another way", (entry) => {
    expect(judged([entry]).map((p) => p.every)).toEqual([true]);
  });

  test("the long form with the address of all spelled another way", () => {
    expect(judged(["- target: 3000", "  published: 8080", '  host_ip: "0:0:0:0:0:0:0:0"']).map((p) => p.every)).toEqual([true]);
    expect(judged(["- target: 3000", "  published: 8080", '  host_ip: "::0"']).map((p) => p.every)).toEqual([true]);
    expect(judged(["- target: 3000", "  published: 8080", '  host_ip: "::1"'])).toEqual([]);
  });

  test("network_mode: host puts every port of the container on the host", () => {
    expect(portsOnEveryInterface("services:\n  app:\n    build: .\n    network_mode: host\n")).toEqual([{ line: 4, mapping: "network_mode: host", every: true }]);
    expect(portsOnEveryInterface('services:\n  app:\n    "network_mode": "host"\n')).toEqual([{ line: 3, mapping: "network_mode: host", every: true }]);
    expect(portsOnEveryInterface("services:\n  app:\n    network_mode: bridge\n")).toEqual([]);
  });

  test("a hostile line costs no more than its length", () => {
    for (const line of ["    ports: [" + "${".repeat(200_000) + "]", "    ports: [" + "{".repeat(200_000), "      - " + "${".repeat(200_000), " ".repeat(400_000) + "#", "    ports: " + "[".repeat(200_000)]) {
      const began = performance.now();
      const found = portsOnEveryInterface("services:\n  app:\n    ports:\n" + line + "\n");
      expect(performance.now() - began).toBeLessThan(500);
      // and a line too long to read is said, not skipped
      for (const p of found) expect(p.mapping.length).toBeLessThan(200);
    }
    const long = portsOnEveryInterface("services:\n  app:\n    ports: [" + "${".repeat(200_000) + "]\n");
    expect(long).toHaveLength(1);
    expect(long[0]!.every).toBe(false);
  });

  test("what is printed of the file carries no control or escape character", () => {
    const found = portsOnEveryInterface('services:\n  app:\n    ports:\n      - "${X}\u001b[2J\u0007\u009b31m:3000:3000"\n      - { a: "\u001b]0;title\u0007" }\n');
    expect(found).toHaveLength(2);
    for (const p of found) expect(p.mapping).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  test("a form that cannot be judged reaches the person as could not tell", async () => {
    const root = app({ "compose.yaml": ONE.replace('"3000:3000"', '"${BIND}:3000:3000"') });
    try {
      const report = await upgrade(root, { to: "2.0.0" });
      const step = report.steps.find((s) => s.id === "2.0/compose-port")!;
      expect(step.findings.map((f) => [f.file, f.line, f.kind])).toEqual([["compose.yaml", 5, "confirm"]]);
      expect(step.findings[0]!.message).toContain("could not tell");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
