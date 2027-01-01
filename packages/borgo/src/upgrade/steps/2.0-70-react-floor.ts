// The React floor is 19.3.1 in 2.0 (GHSA-xqc2-xf4c-x3h3 in 19.3.0), and the
// Solid recipe's parser needs an override. Ranges are rewritten in
// package.json; the install is a person's.
import { compareVersions, dependencyLine, parseVersion, replaceDependency, type Finding, type Step } from "../../upgrade";

export const REACT_FLOOR = "19.3.1";

const step: Step = {
  id: "2.0/react-floor",
  from: "1.0.0",
  to: "2.0.0",
  title: "The React floor is 19.3.1",
  docs: "upgrading.md#floors-and-dependencies",
  detect(app) {
    const pkg = app.pkg();
    if (!pkg) return [];
    const found: Finding[] = [];
    for (const name of ["react", "react-dom"]) {
      for (const group of ["dependencies", "devDependencies"]) {
        const range = pkg.json[group]?.[name];
        if (typeof range !== "string") continue;
        const low = parseVersion(range);
        if (!low) {
          if (!/^(workspace|catalog|link|file):|^latest$|^\*$/.test(range)) {
            found.push({ file: "package.json", line: dependencyLine(pkg.text, name), manual: true, message: `${name} is "${range}": make sure it resolves to ${REACT_FLOOR} or later` });
          }
          continue;
        }
        if (compareVersions(low.join("."), REACT_FLOOR) >= 0) continue;
        found.push({
          file: "package.json",
          line: dependencyLine(pkg.text, name),
          manual: false,
          message: `${name} "${range}" becomes "^${REACT_FLOOR}"`,
          data: { name },
        });
      }
    }
    const all = { ...pkg.json.dependencies, ...pkg.json.devDependencies };
    if (all["babel-preset-solid"] && !pkg.json.overrides?.parse5) {
      found.push({
        file: "package.json",
        line: dependencyLine(pkg.text, "babel-preset-solid"),
        manual: true,
        message: 'babel-preset-solid brings parse5 7 (GHSA-wp8c-jm64-5g84): add "overrides": { "parse5": "^8.1.1" }',
      });
    }
    return found;
  },
  apply(app, findings) {
    const pkg = app.pkg();
    if (!pkg) return;
    let text = pkg.text;
    for (const finding of findings) text = replaceDependency(text, (finding.data as { name: string }).name, `^${REACT_FLOOR}`);
    if (text !== pkg.text) app.write("package.json", text);
  },
  commands: (findings) => (findings.length > 0 ? ["bun install"] : []),
};

export default step;
