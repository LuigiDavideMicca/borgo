// The types a package writes are under .borgo/packages/, a folder no "**/*"
// reaches: an app with packages names it in the include of its tsconfig.json.
// Added at the end of the list, in the file's own hand; an include this
// cannot read is a line a person adds.
import { lineAt, type Finding, type Step } from "../../upgrade";
import { PACKAGE_TYPES_INCLUDE, coversPackageTypes, tsconfigInclude, withPackageTypes } from "../../packages-types";

const step: Step = {
  id: "2.0/package-types",
  from: "1.0.0",
  to: "2.0.0",
  title: "tsconfig.json includes the types packages write",
  docs: "upgrading.md#packages",
  detect(app) {
    if (!app.exists("packages.ts")) return [];
    const text = app.read("tsconfig.json");
    if (text === null) return [];
    const include = tsconfigInclude(text);
    if (include && coversPackageTypes(include)) return [];
    const found: Finding[] = [];
    const line = Math.max(1, lineAt(text, Math.max(0, text.indexOf('"include"'))));
    if (include && withPackageTypes(text) !== null) {
      found.push({ file: "tsconfig.json", line, manual: false, message: `add "${PACKAGE_TYPES_INCLUDE}" to include: the types the packages of packages.ts write are in a folder "**/*" does not reach` });
    } else {
      found.push({
        file: "tsconfig.json",
        line,
        manual: true,
        message: `tsconfig.json has no include this can add to: name "${PACKAGE_TYPES_INCLUDE}" in the include of the config that checks the app, so the types the packages of packages.ts write are read`,
      });
    }
    return found;
  },
  apply(app, findings) {
    if (!findings.length) return;
    const text = app.read("tsconfig.json");
    if (text === null) return;
    const include = tsconfigInclude(text);
    if (!include || coversPackageTypes(include)) return;
    const next = withPackageTypes(text);
    if (next !== null) app.write("tsconfig.json", next);
  },
};

export default step;
