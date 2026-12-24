// The two manifests that name borgo move together: borgo-framework in
// package.json and the Go module in go.mod. The ranges are rewritten; the
// install and the tidy that fetch them are a person's.
import { BORGO_GO_MODULE, compareVersions, dependencyLine, lineAt, parseVersion, replaceDependency, type Finding, type Step } from "../../upgrade";

const REQUIRE = new RegExp(`(^|[\\s(])(${BORGO_GO_MODULE.replaceAll(".", "\\.")}[ \\t]+)v(\\d+\\.\\d+\\.\\d+[^\\s]*)`, "m");

const step: Step = {
  id: "versions",
  from: "1.0.0",
  to: "*",
  title: "The versions of borgo in package.json and go.mod",
  docs: "upgrading.md",
  detect(app) {
    const found: Finding[] = [];
    const pkg = app.pkg();
    for (const group of ["dependencies", "devDependencies"]) {
      const range = pkg?.json[group]?.["borgo-framework"];
      const low = typeof range === "string" ? parseVersion(range) : null;
      if (!low || compareVersions(low.join("."), app.target) >= 0) continue;
      found.push({
        file: "package.json",
        line: dependencyLine(pkg!.text, "borgo-framework"),
        manual: false,
        message: `borgo-framework "${range}" becomes "^${app.target}"`,
        data: { npm: true },
      });
    }
    const mod = app.read("go.mod");
    const required = mod === null ? null : REQUIRE.exec(mod);
    if (mod !== null && required && compareVersions(required[3]!, app.target) < 0) {
      found.push({
        file: "go.mod",
        line: lineAt(mod, required.index + required[1]!.length),
        manual: false,
        message: `${BORGO_GO_MODULE} v${required[3]} becomes v${app.target}`,
        data: { go: true },
      });
    }
    return found;
  },
  apply(app, findings) {
    for (const finding of findings) {
      const data = finding.data as { npm?: boolean; go?: boolean };
      if (data.npm) {
        const pkg = app.pkg();
        if (pkg) app.write("package.json", replaceDependency(pkg.text, "borgo-framework", `^${app.target}`));
      }
      if (data.go) {
        const mod = app.read("go.mod");
        if (mod !== null) app.write("go.mod", mod.replace(REQUIRE, `$1$2v${app.target}`));
      }
    }
  },
  commands(findings) {
    const commands: string[] = [];
    if (findings.some((f) => (f.data as { npm?: boolean }).npm)) commands.push("bun install");
    if (findings.some((f) => (f.data as { go?: boolean }).go)) commands.push("go mod tidy");
    if (findings.length > 0) commands.push("bun run typecheck", "bun run build");
    return commands;
  },
};

export default step;
