// The types borgo writes for the app are in .borgo/, a folder no "**/*" of a
// tsconfig reaches: .borgo/api-types.d.ts since 0.1, .borgo/page-routes.d.ts
// since 1.4. An app older than one of them has no line for it, and tsc then
// says nothing: api() and href() just take any string.
import { lineAt, type Step } from "../../upgrade";
import { API_TYPES, PAGE_TYPES, filesOfTsc, missingGeneratedTypes, tsconfigInclude, tsconfigWith } from "../../packages-types";

type App = Parameters<Step["detect"]>[0];
// tsc is asked of the files that are there; of the ones no build has written yet, the text
const missingOf = (app: App, text: string): string[] => {
  const files = [...(app.exists("api") ? [API_TYPES] : []), PAGE_TYPES];
  const there = files.filter((file) => app.exists(file));
  const read = there.length ? filesOfTsc(app.root) : null;
  const unread = read ? missingGeneratedTypes(text, there, read)! : null;
  return files.filter((file) => (unread && there.includes(file) ? unread.includes(file) : (missingGeneratedTypes(text, [file]) ?? []).length > 0));
};
const added = (app: App, text: string, missing: string[]) => tsconfigWith(app.root, text, missing, missing);

const step: Step = {
  id: "2.0/generated-types",
  from: "1.0.0",
  to: "2.0.0",
  title: "tsconfig.json includes the types borgo writes",
  docs: "errors.md#borgo_e6027",
  detect(app) {
    const text = app.read("tsconfig.json");
    if (text === null) return [];
    const missing = missingOf(app, text);
    if (!missing.length) return [];
    const names = missing.map((one) => `"${one}"`).join(" and ");
    const line = Math.max(1, lineAt(text, Math.max(0, text.indexOf('"include"'))));
    return added(app, text, missing) !== null
      ? [{ file: "tsconfig.json", line, manual: false, message: `add ${names} to include: tsc passes over a folder that starts with a dot, and the pages are checked without the types borgo writes there` }]
      : [{ file: "tsconfig.json", line, manual: true, message: `${tsconfigInclude(text) ? `add ${names} to what tsconfig.json reads: its include and exclude, or those of the config it extends, leave .borgo/ out in a way this does not mend` : `tsconfig.json has no include: write one, "include": ["**/*", ${missing.map((one) => `"${one}"`).join(", ")}]`} - tsc passes over a folder that starts with a dot, and the pages are checked without the types borgo writes there` }];
  },
  apply(app, findings) {
    if (!findings.length) return;
    const text = app.read("tsconfig.json");
    const next = text === null ? null : added(app, text, missingOf(app, text));
    if (next !== null && next !== text) app.write("tsconfig.json", next);
  },
};

export default step;
