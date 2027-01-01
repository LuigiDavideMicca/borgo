// The typed bridge of 2.0: ApiError has a public `route`, the generated types
// carry each route's errors, and borgogen writes `borgogen: note:` lines.
// None of it is an edit a command should make: each is named, with its line.
import { lineAt, matchingLines, scriptLine, type Finding, type Step } from "../../upgrade";

// the members a class body declares at its own depth, by name and offset
function membersOf(text: string, open: number): { name: string; at: number }[] {
  const members: { name: string; at: number }[] = [];
  let depth = 0;
  let lineStart = true;
  for (let i = open; i < text.length; i++) {
    const char = text[i]!;
    if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) break;
    } else if (char === "\n") {
      lineStart = true;
      continue;
    }
    if (depth === 1 && lineStart && !/\s/.test(char)) {
      lineStart = false;
      const member = /^(?:(?:public|private|protected|readonly|static|declare|override|accessor|get|set)\s+)*([A-Za-z_$][\w$]*)\s*[?!]?\s*[:=;(<]/.exec(text.slice(i, i + 200));
      if (member) members.push({ name: member[1]!, at: i });
    } else if (!/\s/.test(char)) lineStart = false;
  }
  return members;
}

const step: Step = {
  id: "2.0/typed-bridge",
  from: "1.0.0",
  to: "2.0.0",
  title: "The typed bridge: ApiError.route, errors in the generated types, borgogen's notes",
  docs: "upgrading.md#the-typed-bridge",
  detect(app) {
    const found: Finding[] = [];
    for (const file of app.files((name) => /\.(ts|tsx|mts)$/.test(name) && !name.endsWith(".d.ts"))) {
      const text = app.read(file) ?? "";
      if (!text.includes("ApiError")) continue;
      for (const declared of text.matchAll(/class\s+[A-Za-z_$][\w$]*\s+extends\s+ApiError\b[^{]*\{/g)) {
        const member = membersOf(text, declared.index! + declared[0].length - 1).find((m) => m.name === "route");
        if (!member) continue;
        found.push({
          file,
          line: lineAt(text, member.at),
          manual: true,
          message: "this subclass of ApiError declares `route`, which ApiError itself has since 2.0 (a string: the route's key): rename the member, or tsc stops on it (TS2416)",
        });
      }
    }
    const types = app.read(".borgo/api-types.d.ts");
    // an app whose routes refuse with nothing borgogen can read has no errors
    // in its types, whoever wrote them: what 2.0 alone writes is in the file
    // beside them, which the same run writes for every app
    const by2 = /\.ExpectMounted\(/.test(app.read("api/borgo.gen.go") ?? "");
    if (!by2 && types !== null && app.exists("api") && /^\s*"[A-Z]+ \/[^"]*": \{/m.test(types) && !/^\s*"[A-Z]+ \/[^"]*": \{[^\n]*\berrors: /m.test(types)) {
      found.push({
        file: ".borgo/api-types.d.ts",
        line: 1,
        manual: true,
        message: "written by a 1.x borgogen: no route has its `errors`. Run `go tool borgogen` (after `go mod tidy`) and commit the file; a cast on an api() result whose route is no longer `unknown` can go",
      });
    }
    const pkg = app.pkg();
    for (const [name, script] of Object.entries((pkg?.json.scripts ?? {}) as Record<string, unknown>)) {
      if (typeof script === "string" && /grep[^|;&]*borgogen:(?! warning)/.test(script)) {
        found.push({ file: "package.json", line: scriptLine(pkg!.text, name), manual: true, message: `script "${name}" searches borgogen's output for "borgogen:", which 2.0 also writes before a note: match "borgogen: warning:" or the exit code` });
      }
    }
    for (const file of app.deployFiles()) {
      for (const { line } of matchingLines(app.read(file) ?? "", /grep[^|;&]*borgogen:(?! warning)/)) {
        found.push({ file, line, manual: true, message: 'this searches borgogen\'s output for "borgogen:", which 2.0 also writes before a note: match "borgogen: warning:" or the exit code' });
      }
    }
    return found;
  },
};

export default step;
