// A handler that took the connection through http.ResponseController after it
// had written lost what it wrote, with nothing said, in 1.x. Since 2.0 every
// writer of borgo's has a Hijack that refuses once the response has begun
// (borgo.ErrCommitted). Whether a call comes after a write is the order of a
// handler's own statements, which no rewrite can decide: each call is named,
// and stays pending until a person has looked at it.
import type { Finding, Step } from "../../upgrade";

// a call, or the method taken as a value (take := h.Hijack)
const CALL = /\.Hijack\b/;
// an upgrade made by a library: the Hijack is in the library's files, and it
// is these calls that worked blindly in 1.x
const WEBSOCKET_IMPORT = /"(?:github\.com\/gorilla\/websocket|github\.com\/coder\/websocket|nhooyr\.io\/websocket|golang\.org\/x\/net\/websocket|github\.com\/gobwas\/ws(?:\/wsutil)?|github\.com\/lxzan\/gws)"/;
const LIBRARY_CALL = /\.Upgrade\(|\bwebsocket\.Accept\(|\bws\.UpgradeHTTP\(/;
const PROXY_IMPORT = /"net\/http\/httputil"/;
const PROXY = /\bReverseProxy\b/;

// the code of each line, with comments and the insides of strings blanked: a
// // inside a string is not a comment, and a call inside /* */ is not a call.
// Columns are kept.
function codeOf(lines: string[]): string[] {
  let block = false;
  let raw = false;
  return lines.map((text) => {
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const two = text.slice(i, i + 2);
      if (block) {
        if (two === "*/") {
          block = false;
          out += "  ";
          i++;
        } else out += " ";
        continue;
      }
      if (raw) {
        if (text[i] === "`") raw = false;
        out += " ";
        continue;
      }
      if (two === "//") break;
      if (two === "/*") {
        block = true;
        out += "  ";
        i++;
        continue;
      }
      if (text[i] === "`") {
        raw = true;
        out += " ";
        continue;
      }
      if (text[i] === '"' || text[i] === "'") {
        const quote = text[i];
        out += " ";
        for (i++; i < text.length && text[i] !== quote; i++) {
          if (text[i] === "\\") {
            out += " ";
            i++;
          }
          out += " ";
        }
        out += " ";
        continue;
      }
      out += text[i];
    }
    return out;
  });
}

const THEN = "Then: borgo upgrade --confirm 2.0/hijack-after-write";

const step: Step = {
  id: "2.0/hijack-after-write",
  from: "1.0.0",
  to: "2.0.0",
  title: "Hijack refuses once the response has begun",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  detect(app) {
    const found: Finding[] = [];
    for (const file of app.files((f) => f.endsWith(".go") && !f.endsWith("_test.go"))) {
      const source = app.read(file) ?? "";
      const websocket = WEBSOCKET_IMPORT.test(source);
      const proxy = PROXY_IMPORT.test(source);
      codeOf(source.split(/\r?\n/)).forEach((code, at) => {
        const name = (column: number, message: string) => found.push({ file, line: at + 1, column: column + 1, manual: true, confirm: true, message });
        let column = code.search(CALL);
        if (column >= 0) {
          name(
            column + 1,
            "this handler takes the connection. Under borgo's writers the call now answers borgo.ErrCommitted [BORGO_E3101] once a status, a body byte or a flush came first, or a Set-Cookie is staged - in 1.x it succeeded and dropped them. " +
              "Call Hijack before anything is written and handle its error; a request with a body is read to its end first (borgo.ErrBodyUnread). " +
              THEN,
          );
          return;
        }
        column = websocket ? code.search(LIBRARY_CALL) : -1;
        if (column >= 0) {
          name(
            column + 1,
            "this upgrade takes the connection through a library, whose Hijack now meets borgo's guard: it fails with borgo.ErrCommitted [BORGO_E3101] once the handler or a middleware wrote, set a status or staged a Set-Cookie - in 1.x it succeeded and dropped them - and with borgo.ErrBodyUnread for a body not read to its end. " +
              "Upgrade before anything is written, handle the error, and check borgo.OriginRefusal(r) first. " +
              THEN,
          );
          return;
        }
        column = proxy ? code.search(PROXY) : -1;
        if (column >= 0) {
          name(
            column,
            "a ReverseProxy takes the connection when what it proxies answers an upgrade (101). In a borgo handler that is now a guarded Hijack: refused with borgo.ErrCommitted [BORGO_E3101] when a Set-Cookie is staged or something was written, and counted against BORGO_MAX_HIJACKED. " +
              "Nothing to do if nothing behind it upgrades. " +
              THEN,
          );
        }
      });
    }
    return found;
  },
};

export default step;
