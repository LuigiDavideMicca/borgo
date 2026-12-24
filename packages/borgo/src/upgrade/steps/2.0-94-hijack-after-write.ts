// A handler that took the connection through http.ResponseController after it
// had written lost what it wrote, with nothing said, in 1.x. Since 2.0 every
// writer of borgo's has a Hijack that refuses once the response has begun
// (borgo.ErrCommitted). Whether a call comes after a write is the order of a
// handler's own statements, which no rewrite can decide: each call is named,
// and stays pending until a person has looked at it.
import type { Finding, Step } from "../../upgrade";

const CALL = /\.Hijack\(\)/;

const step: Step = {
  id: "2.0/hijack-after-write",
  from: "1.0.0",
  to: "2.0.0",
  title: "Hijack refuses once the response has begun",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  detect(app) {
    const found: Finding[] = [];
    for (const file of app.files((f) => f.endsWith(".go") && !f.endsWith("_test.go"))) {
      const lines = (app.read(file) ?? "").split(/\r?\n/);
      lines.forEach((text, at) => {
        const code = text.replace(/\/\/.*$/, "");
        const column = code.search(CALL);
        if (column < 0) return;
        found.push({
          file,
          line: at + 1,
          column: column + 2,
          manual: true,
          confirm: true,
          message:
            "this handler takes the connection. Under borgo's writers the call now answers borgo.ErrCommitted [BORGO_E3101] once a status, a body byte or a flush came first, or a Set-Cookie is staged - in 1.x it succeeded and dropped them. " +
            "Call Hijack before anything is written and handle its error; a request with a body is read to its end first (borgo.ErrBodyUnread). Then: borgo upgrade --confirm 2.0/hijack-after-write",
        });
      });
    }
    return found;
  },
};

export default step;
