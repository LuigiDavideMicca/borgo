// The two manifests that name borgo move together: borgo-framework in
// package.json and the Go module in go.mod. The ranges are rewritten; the
// install and the tidy that fetch them are a person's. borgo's modules of
// their own are in go.mod too, and carry its version. A line at another major
// than the target's is not this step's: its path moves with it
// (2.0-05-module-path.ts).
import { BORGO_GO_MODULE, compareVersions, dependencyLine, lineAt, majorSuffix, parseVersion, replaceDependency, type Finding, type Step } from "../../upgrade";

const REQUIRE = new RegExp(`(^|\\n|\\r)((?:[ \\t]*require)?[ \\t]*"?)(${BORGO_GO_MODULE.replaceAll(".", "\\.")}(?:/(?:imagecodec|saml|ldap))?)(/v\\d+)?("?[ \\t]+)v(\\d+\\.\\d+\\.\\d+[^\\s]*)(?![^\\r\\n]*=>)`, "g");

const behind = (major: string | undefined, version: string, target: string) => (major ?? "") === majorSuffix(target) && compareVersions(version, target) < 0;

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
    for (const required of mod?.matchAll(REQUIRE) ?? []) {
      const [, before, lead, path, major, , version] = required;
      if (!behind(major, version!, app.target)) continue;
      found.push({
        file: "go.mod",
        line: lineAt(mod!, required.index + before!.length + lead!.length),
        manual: false,
        message: `${path}${major ?? ""} v${version} becomes v${app.target}`,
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
        if (mod !== null) {
          app.write("go.mod", mod.replace(REQUIRE, (whole, before, lead, path, major, gap, version) => (behind(major, version, app.target) ? `${before}${lead}${path}${major ?? ""}${gap}v${app.target}` : whole)));
        }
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
