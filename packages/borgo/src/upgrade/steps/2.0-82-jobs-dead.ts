// jobs.Dead gained a field in 2.0, Tenant, after Key. Go converts one struct
// into another when their fields are the same, so an app with a struct of its
// own of the fields 1.x had - a page's json, say - and a conversion of one into
// the other stops compiling.
import { lineAt, matchingLines, type Finding, type Step } from "../../upgrade";

const JOBS = /"github\.com\/LuigiDavideMicca\/borgo(?:\/v\d+)?\/jobs"/;
const FIELDS = "ID Kind Key Attempts LastError CreatedAt DiedAt";

// the names a struct's fields have, in order: its body has no struct inside it
const fieldsOf = (body: string): string =>
  body
    .split(/\r?\n/)
    .flatMap((line) => /^\s*(\w+(?:\s*,\s*\w+)*)\s+[^\s/]/.exec(line)?.[1]!.split(/\s*,\s*/) ?? [])
    .join(" ");

const step: Step = {
  id: "2.0/jobs-dead",
  from: "1.0.0",
  to: "2.0.0",
  title: "jobs.Dead has a Tenant",
  docs: "upgrading.md#data-to-migrate",
  detect(app) {
    if (!app.hasGoFiles()) return [];
    const go = app.files((name) => name.endsWith(".go") && !name.endsWith(".gen.go")).map((file) => ({ file, text: app.read(file) ?? "" }));
    if (!go.some(({ text }) => JOBS.test(text))) return [];
    const found: Finding[] = [];
    for (const { file: where, text } of go) {
      for (const declared of text.matchAll(/^[ \t]*(?:type[ \t]+)?(\w+)[ \t]+struct[ \t]*\{([^{}]*)\}/gm)) {
        const name = declared[1]!;
        if (fieldsOf(declared[2]!) !== FIELDS) continue;
        const own = `${where}:${lineAt(text, declared.index + declared[0].indexOf(name))}`;
        const conversion = new RegExp(`(?<![\\w])(?:${name}|jobs\\.Dead)\\(`);
        for (const { file, text } of go) {
          for (const { line, text: code } of matchingLines(text, conversion)) {
            if (/^\s*\/\//.test(code)) continue;
            found.push({
              file,
              line,
              manual: true,
              message: `jobs.Dead has one more field since 2.0, Tenant, so a conversion between it and ${name} (${own}) no longer compiles: give ${name} the field after its Key, Tenant string, or write the fields out - ${name}{ID: d.ID, Kind: d.Kind, ...}`,
            });
          }
        }
      }
    }
    return found;
  },
};

export default step;
