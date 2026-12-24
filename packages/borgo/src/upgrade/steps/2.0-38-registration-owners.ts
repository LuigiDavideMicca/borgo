// 2.0 reads who registered each route, middleware, export, schedule and
// readiness check, and refuses to start when one was registered by a Go
// package that is not the app's own module and not a mounted package
// (BORGO_E9067): a dependency whose init() calls borgo.Handle. No file shows
// whether a dependency does that; what a file shows is the idiom for it, an
// import for its side effects alone. This step names those imports and is
// closed by a person, once the app starts or the dependency is allowed.
import { lineAt, type Finding, type Step } from "../../upgrade";

// imported for their init() by every app that uses a database: they register
// with database/sql, not with borgo
const DRIVER = /(?:^|\/)(?:sqlite3?|pq|pgx|mysql|go-sqlite3|stdlib|pgdriver|sqliteshim)(?:\/v\d+)?$|^modernc\.org\/sqlite|^github\.com\/jackc\/pgx|^embed$/;
const BLANK_IMPORT = /^[ \t]*_[ \t]+"([^"\n]+)"/gm;

const step: Step = {
  id: "2.0/registration-owners",
  from: "1.0.0",
  to: "2.0.0",
  title: "A dependency that registers with borgo by being imported is named by the app",
  docs: "upgrading.md#packages",
  detect(app) {
    if (!app.hasGoFiles()) return [];
    const module = /^module[ \t]+(\S+)/m.exec(app.read("go.mod") ?? "")?.[1] ?? "";
    const found: Finding[] = [];
    for (const file of app.files((name) => name.endsWith(".go") && !name.endsWith("_test.go") && !name.endsWith(".gen.go"))) {
      const text = app.read(file);
      if (text === null) continue;
      // the app says it already: nothing to ask
      if (/\bborgo\.AllowRegistrations\(/.test(text)) return [];
      for (const match of text.matchAll(BLANK_IMPORT)) {
        const path = match[1]!;
        // the standard library, the app's own packages, borgo's, a database driver
        if (!path.split("/")[0]!.includes(".") || (module && (path === module || path.startsWith(`${module}/`)))) continue;
        if (path.startsWith("github.com/LuigiDavideMicca/borgo") || DRIVER.test(path)) continue;
        found.push({
          file,
          line: lineAt(text, match.index ?? 0),
          manual: true,
          confirm: true,
          message:
            `${path} is imported for what its init() does. If that registers a route, a middleware, an export, a schedule or a readiness check with borgo, 2.0 refuses to start (BORGO_E9067, naming the package): ` +
            `mount it as a package, or allow it in main() with borgo.AllowRegistrations(${JSON.stringify(path)}). Start the app once on 2.0, then close this with --confirm`,
        });
      }
    }
    return found;
  },
};

export default step;
