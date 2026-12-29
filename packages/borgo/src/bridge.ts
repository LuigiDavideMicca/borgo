// The bridge of a build: the twelve hex digits borgogen writes into
// .borgo/api-routes.json for the routes, their shapes and their rules
// (cmd/borgogen/rules.go). `borgo build` puts it in the three things it makes,
// so that each can say which it is from: the Go binary (go-build.ts), what
// the render service starts from, and the browser's bundle. bridge.go compares.
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(path: string): string {
  try {
    const { bridge } = JSON.parse(readFileSync(path, "utf8")) as { bridge?: unknown };
    return typeof bridge === "string" && /^[0-9a-f]{12}$/.test(bridge) ? bridge : "";
  } catch {
    return "";
  }
}

// of the sources, as borgogen last read them; "" for an app without an api
export const sourceBridge = (root = "."): string => read(join(root, ".borgo", "api-routes.json"));
// of the build that is here, "" for one of borgo dev or of an older borgo
export const builtBridge = (root = "."): string => read(join(root, ".borgo", "build-output.json"));

// what api() sends with every call (api.ts), in the browser's bundle. A build
// of borgo dev names none: there the two halves are apart at every edit
export const bridgeDefine = (bridge: string): Record<string, string> => ({ "globalThis.__BORGO_BRIDGE__": JSON.stringify(bridge) });
