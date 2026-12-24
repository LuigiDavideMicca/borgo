import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  agentText,
  clearDevErrors,
  DEV_ERRORS_VERSION,
  describeError,
  devErrors,
  devToken,
  devTools,
  editorArgv,
  editorTarget,
  hydrationDiff,
  loopbackCaller,
  openInEditor,
  originalPosition,
  parseStack,
  recordError,
  resolveFrame,
  thrownOf,
} from "../src/dev-errors";
import { DEV_FILE, DEV_FILE_VERSION, writeDevFile } from "../src/dev";
import { overlayHtml, overlayPanel } from "../src/overlay";

let root: string;
let outside: string;
let builtFile: string;
let builtLine: number;
let builtColumn: number;

const PAGE = [
  'import { helper } from "../lib/helper";',
  "",
  "export default function Page() {",
  "  const a = 1;",
  "  const b = 2;",
  "  const c = a + b;",
  "  // six",
  "  // seven",
  "  helper(c);",
  "  // nine",
  "  return null;",
  "}",
  "// thirteen",
  "// fourteen",
  "// fifteen",
  "// sixteen",
].join("\n");

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "borgo-deverrors-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "borgo-outside-")));
  mkdirSync(join(root, "pages/tasks"), { recursive: true });
  mkdirSync(join(root, "lib"), { recursive: true });
  mkdirSync(join(root, "node_modules/dep"), { recursive: true });
  mkdirSync(join(root, "public/assets"), { recursive: true });
  writeFileSync(join(root, "pages/index.tsx"), PAGE);
  writeFileSync(join(root, "pages/tasks/[id].tsx"), "export default () => null;\n");
  writeFileSync(join(root, "lib/helper.ts"), 'export function helper(n: number) {\n  if (n > 2) throw new Error("MARKER_BOOM");\n  return n;\n}\n');
  writeFileSync(join(root, "node_modules/dep/index.js"), "module.exports = 1;\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  // a dev build as build.ts makes it: unminified, a map beside the file, no comment naming it
  const built = await Bun.build({
    entrypoints: [join(root, "pages/index.tsx")],
    outdir: join(root, "public/assets"),
    sourcemap: "external",
    minify: false,
    naming: { entry: "page.[ext]" },
  });
  expect(built.success).toBe(true);
  builtFile = join(root, "public/assets/page.js");
  const js = readFileSync(builtFile, "utf8");
  expect(js).not.toContain("sourceMappingURL");
  // and the map kept out of what is served, where build.ts puts dev's
  mkdirSync(join(root, ".borgo/sourcemaps"), { recursive: true });
  renameSync(`${builtFile}.map`, join(root, ".borgo/sourcemaps/page.js.map"));
  // an entry of client/ carries its map inline
  const inline = await Bun.build({ entrypoints: [join(root, "lib/helper.ts")], outdir: join(root, "public/assets"), sourcemap: "inline", naming: { entry: "widget.[ext]" } });
  expect(inline.success).toBe(true);
  const lines = js.split("\n");
  builtLine = lines.findIndex((line) => line.includes("MARKER_BOOM")) + 1;
  builtColumn = lines[builtLine - 1]!.indexOf("throw") + 1;
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

beforeEach(() => clearDevErrors());

describe("a stack, read", () => {
  test("the frames of the three engines", () => {
    expect(
      parseStack(
        [
          "Error: x",
          "    at loader (C:\\app\\pages\\tasks\\[id].tsx:12:9)",
          "    at async /srv/app/lib/db.ts:3:1",
          "    at <anonymous> (file:///srv/app/pages/index.tsx:7:15)",
          "    at processTicksAndRejections (native)",
          "helper@http://localhost:3000/assets/chunk-abc.js:40:11",
          "@http://localhost:3000/assets/page.js:2:1",
        ].join("\n"),
      ),
    ).toEqual([
      { file: "C:\\app\\pages\\tasks\\[id].tsx", line: 12, column: 9, fn: "loader" },
      { file: "/srv/app/lib/db.ts", line: 3, column: 1 },
      { file: "file:///srv/app/pages/index.tsx", line: 7, column: 15 },
      { file: "http://localhost:3000/assets/chunk-abc.js", line: 40, column: 11, fn: "helper" },
      { file: "http://localhost:3000/assets/page.js", line: 2, column: 1 },
    ]);
  });

  test("a place in a built file is found in the app's source through the dev build's map", () => {
    const map = JSON.parse(readFileSync(join(root, ".borgo/sourcemaps/page.js.map"), "utf8"));
    const at = originalPosition(map, builtLine, builtColumn - 1)!;
    expect(basename(at.source)).toBe("helper.ts");
    expect(at.line).toBe(2);
    const frame = resolveFrame(root, { file: "http://localhost:3000/assets/page.js", line: builtLine, column: builtColumn, fn: "helper" });
    expect(frame).toMatchObject({ file: "lib/helper.ts", line: 2, fn: "helper", app: true });
    // an entry of client/, whose map is inside the file
    const widget = readFileSync(join(root, "public/assets/widget.js"), "utf8").split("\n");
    const line = widget.findIndex((l) => l.includes("MARKER_BOOM")) + 1;
    expect(resolveFrame(root, { file: "http://localhost:3000/assets/widget.js", line, column: widget[line - 1]!.indexOf("throw") + 1 })).toMatchObject({ file: "lib/helper.ts", line: 2, app: true });
  });

  test("a built file with no map, and one outside public/assets, stay what they were", () => {
    expect(resolveFrame(root, { file: "http://localhost:3000/assets/none.js", line: 1, column: 1 })).toMatchObject({ file: "/assets/none.js", app: false });
    expect(resolveFrame(root, { file: "http://localhost:3000/assets/../../secret.js", line: 1, column: 1 }).app).toBe(false);
    expect(resolveFrame(root, { file: join(root, "node_modules/dep/index.js"), line: 1, column: 1 })).toMatchObject({ file: "node_modules/dep/index.js", app: false });
    expect(resolveFrame(root, { file: join(outside, "x.ts"), line: 1, column: 1 }).app).toBe(false);
  });
});

describe("an error, described", () => {
  const thrown = () => {
    const error = new Error("the task has no owner", { cause: new TypeError("owner is undefined", { cause: "row 7" }) });
    error.stack = `Error: the task has no owner\n    at dep (${join(root, "node_modules/dep/index.js")}:1:1)\n    at Page (${join(root, "pages/index.tsx")}:9:3)\n    at render (${join(outside, "react.js")}:5:5)`;
    return error;
  };

  test("a server error: the cause chain, the first frame of the app, five lines either side with the line marked", () => {
    const e = describeError(root, thrownOf(thrown()), { kind: "render", route: "GET /tasks/3" });
    expect(e).toMatchObject({ kind: "render", name: "Error", message: "the task has no owner", route: "GET /tasks/3" });
    expect(e.causes).toEqual([
      { name: "TypeError", message: "owner is undefined" },
      { name: "cause", message: "row 7" },
    ]);
    expect(e.source).toMatchObject({ file: "pages/index.tsx", line: 9, column: 3 });
    expect(e.source!.lines.map((l) => l.line)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(e.source!.lines.find((l) => l.line === 9)!.text).toBe("  helper(c);");
    expect(e.frames.map((f) => [f.file, f.app])).toEqual([
      ["node_modules/dep/index.js", false],
      ["pages/index.tsx", true],
      [join(outside, "react.js").replaceAll("\\", "/"), false],
    ]);
    expect(e.docs).toBe("node_modules/borgo-framework/docs/pages-and-routing.md");
    expect(e.borgo).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("a browser error: the built frame becomes the source's, with its lines", () => {
    const e = describeError(
      root,
      { name: "Error", message: "MARKER_BOOM", stack: `Error: MARKER_BOOM\n    at helper (http://localhost:3000/assets/page.js:${builtLine}:${builtColumn})` },
      { kind: "client", route: "GET /" },
    );
    expect(e.source).toMatchObject({ file: "lib/helper.ts", line: 2 });
    expect(e.source!.lines.find((l) => l.line === 2)!.text).toContain("MARKER_BOOM");
  });

  test("a hydration mismatch carries what React said did not match, as a diff", () => {
    const message =
      "Hydration failed because the server rendered text didn't match the client.\n\nhttps://react.dev/link/hydration-mismatch\n\n  <Page>\n    <p>\n+     client\n-     server\n";
    expect(hydrationDiff(message)).toEqual(["  <Page>", "    <p>", "+     client", "-     server"]);
    expect(hydrationDiff("x is not a function")).toBeUndefined();
    expect(hydrationDiff("Hydration failed, and no tree was given")).toBeUndefined();
    const e = describeError(root, { name: "Error", message }, { kind: "client" });
    expect(e.kind).toBe("hydration");
    expect(overlayPanel(e)).toContain('<span class="add">+     client</span>');
    expect(overlayPanel(e)).toContain('<span class="del">-     server</span>');
  });

  test("the text for an agent: the error, the frame, the route, the version, the docs page - and nobody's name", () => {
    const text = agentText(describeError(root, thrownOf(thrown()), { kind: "render", route: "GET /tasks/3" }));
    for (const said of [
      "borgo dev: render error",
      "Error: the task has no owner",
      "caused by TypeError: owner is undefined",
      "route: GET /tasks/3",
      "pages/index.tsx:9:3",
      ">  9 |   helper(c);",
      "  10 |   // nine",
      "frames:",
      "docs: node_modules/borgo-framework/docs/pages-and-routing.md",
    ]) {
      expect(text).toContain(said);
    }
    expect(text).toMatch(/\nborgo \d+\.\d+\.\d+/);
    for (const name of ["claude", "anthropic", "openai", "copilot", "cursor", "gpt", "gemini"]) expect(text.toLowerCase()).not.toContain(name);
  });

  test("the last twenty are kept, newest first, in a versioned shape", () => {
    for (let i = 0; i < 25; i++) recordError(new Error(`e${i}`), { kind: "render" }, root);
    const report = devErrors();
    expect(report.version).toBe(DEV_ERRORS_VERSION);
    expect(DEV_ERRORS_VERSION).toBe(1);
    expect(report.errors).toHaveLength(20);
    expect(report.errors[0]!.message).toBe("e24");
    expect(report.errors[19]!.message).toBe("e5");
    expect(report.errors[0]!.id).toBeGreaterThan(report.errors[1]!.id);
  });
});

describe("the overlay's page", () => {
  test("what the error says is text, never markup; no handler is written into the page", () => {
    const error = new Error('<img src=x onerror="alert(1)"> </script><script>alert(2)</script>');
    error.stack = `Error: x\n    at Page (${join(root, "pages/index.tsx")}:9:3)`;
    const html = overlayHtml(error, new Request("http://localhost:3000/tasks/3?q=%3Cb%3E"), root);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    // no on*= attribute in the markup: what is left when the escaped words of the error are taken out
    const panel = html.slice(html.indexOf('<div class="borgo-ov">'), html.indexOf('<script type="application/json"'));
    expect(panel.replaceAll("onerror=&quot;", "")).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html).not.toContain("javascript:");
    for (const said of ["open in editor", "copy for an agent", 'data-borgo-open="pages/index.tsx|9|3"', "route <b>GET /tasks/3?q=%3Cb%3E</b>", "errors.json", devToken]) {
      expect(html).toContain(said);
    }
    // the data block cannot be ended from inside
    const data = /<script type="application\/json" id="borgo-error">(.*?)<\/script>/s.exec(html)![1]!;
    expect(JSON.parse(data).text).toContain("</script><script>alert(2)</script>");
    // and the render is in the record an agent reads
    expect(devErrors().errors[0]).toMatchObject({ kind: "render", route: "GET /tasks/3?q=%3Cb%3E" });
  });

  test("a policy that asks for a nonce in dev gets it on every element that needs one", () => {
    const html = overlayHtml(new Error("x"), { kind: "build", nonce: "abc123" });
    expect(html.match(/<script[^>]*>/g)!.every((tag) => tag.includes('nonce="abc123"'))).toBe(true);
    expect(html).toContain("the build failed");
  });
});

describe("who may ask", () => {
  const ask = (headers: Record<string, string>) => loopbackCaller(new Request("http://x/__borgo/dev/errors.json", { headers }));
  test("a loopback name, from the same origin or from no page", () => {
    expect(ask({ host: "localhost:3000" })).toBe(true);
    expect(ask({ host: "127.0.0.1:3000" })).toBe(true);
    expect(ask({ host: "[::1]:3000" })).toBe(true);
    expect(ask({ host: "app.localhost:3000", origin: "http://app.localhost:3000" })).toBe(true);
    expect(ask({ host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" })).toBe(true);
  });
  test("not a public name, another origin, another port's page, or a cross-site request", () => {
    expect(ask({ host: "evil.example" })).toBe(false);
    expect(ask({ host: "192.168.1.10:3000" })).toBe(false);
    expect(ask({ host: "localhost.evil.example:3000" })).toBe(false);
    expect(ask({ host: "127.0.0.1.evil.example" })).toBe(false);
    expect(ask({ host: "localhost:3000", origin: "https://evil.example" })).toBe(false);
    expect(ask({ host: "localhost:3000", origin: "http://localhost:8080" })).toBe(false);
    expect(ask({ host: "localhost:3000", origin: "null" })).toBe(false);
    expect(ask({ host: "localhost:3000", "sec-fetch-site": "cross-site" })).toBe(false);
    expect(ask({ host: "localhost:3000", "sec-fetch-site": "same-site" })).toBe(false);
    expect(ask({})).toBe(false);
  });
});

describe("open in editor", () => {
  test("a file of the app, by its path from the root", () => {
    expect(editorTarget(root, "pages/index.tsx")).toEqual({ ok: true, path: join(root, "pages/index.tsx") });
    expect(editorTarget(root, "pages/tasks/[id].tsx")).toEqual({ ok: true, path: join(root, "pages/tasks/[id].tsx") });
    expect(editorTarget(root, "pages/../lib/helper.ts")).toEqual({ ok: true, path: join(root, "lib/helper.ts") });
  });

  test("nothing outside the app: not by stepping up, not by an absolute path, a drive, a share or an address", () => {
    const refused = [
      "../" + basename(outside) + "/secret.txt",
      "pages/../../" + basename(outside) + "/secret.txt",
      "..\\" + basename(outside) + "\\secret.txt",
      join(outside, "secret.txt"),
      join(root, "pages/index.tsx"),
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      "C:pages/index.tsx",
      "\\\\server\\share\\x",
      "//server/share/x",
      "file:///etc/passwd",
      "vscode://file/etc/passwd",
      "pages/index.tsx\0.txt",
      "pages/index.tsx\n",
      "",
      "pages",
      "pages/none.tsx",
      "x".repeat(2000),
    ];
    for (const file of refused) expect(editorTarget(root, file).ok).toBe(false);
    for (const file of [undefined, null, 7, {}, ["pages/index.tsx"]]) expect(editorTarget(root, file).ok).toBe(false);
  });

  test("a link inside the app that points outside it is outside", () => {
    try {
      symlinkSync(join(outside, "secret.txt"), join(root, "lib/link.txt"));
    } catch {
      return; // no right to make links here (Windows without developer mode)
    }
    expect(editorTarget(root, "lib/link.txt")).toEqual({ ok: false, reason: "outside the app" });
  });

  test("the editor is an argv: the file is one argument, whatever it is called", () => {
    expect(editorArgv({}, "/app/a b.tsx", 3, 7)).toEqual(["code", "-g", "/app/a b.tsx:3:7"]);
    expect(editorArgv({ EDITOR: "vim" }, "/app/x.ts", 3, 7)).toEqual(["vim", "+3", "/app/x.ts"]);
    expect(editorArgv({ EDITOR: "vim", BORGO_EDITOR: "cursor" }, "/app/x.ts", 3, 7)).toEqual(["cursor", "-g", "/app/x.ts:3:7"]);
    expect(editorArgv({ BORGO_EDITOR: "code --reuse-window -g" }, "/app/x.ts", 1, 1)).toEqual(["code", "--reuse-window", "-g", "/app/x.ts:1:1"]);
    expect(editorArgv({ BORGO_EDITOR: "zed" }, "/app/x.ts", 2, 4)).toEqual(["zed", "/app/x.ts:2:4"]);
    expect(editorArgv({ BORGO_EDITOR: "webstorm" }, "/app/x.ts", 2, 4)).toEqual(["webstorm", "--line", "2", "/app/x.ts"]);
    expect(editorArgv({ BORGO_EDITOR: "my-editor" }, "/app/$(rm -rf).ts", 2, 4)).toEqual(["my-editor", "/app/$(rm -rf).ts"]);
  });

  test("it starts the editor on a file of the app and on nothing else", () => {
    const started: string[][] = [];
    const spawn = (argv: string[]) => void started.push(argv);
    expect(openInEditor(root, { file: "lib/helper.ts", line: 2, column: 9 }, { BORGO_EDITOR: "code" }, spawn)).toEqual({
      ok: true,
      argv: ["code", "-g", `${join(root, "lib/helper.ts")}:2:9`],
    });
    expect(openInEditor(root, { file: "lib/helper.ts", line: "2; calc", column: -4 }, { BORGO_EDITOR: "code" }, spawn)).toMatchObject({
      argv: ["code", "-g", `${join(root, "lib/helper.ts")}:1:1`],
    });
    expect(started).toHaveLength(2);
    expect(openInEditor(root, { file: "../" + basename(outside) + "/secret.txt" }, {}, spawn).ok).toBe(false);
    expect(openInEditor(root, { file: join(outside, "secret.txt") }, {}, spawn).ok).toBe(false);
    expect(started).toHaveLength(2);
    const failing = openInEditor(root, { file: "lib/helper.ts" }, { BORGO_EDITOR: "nope" }, () => {
      throw new Error("ENOENT");
    });
    expect(failing).toMatchObject({ ok: false });
  });

  test("a name a command line would read is refused before anything starts", () => {
    writeFileSync(join(root, "lib/a&b.ts"), "");
    expect(editorTarget(root, "lib/a&b.ts").ok).toBe(false);
  });
});

describe("the three doors", () => {
  const started: string[][] = [];
  const options = () => ({ root, env: { BORGO_EDITOR: "code" }, spawn: (argv: string[]) => void started.push(argv), panel: overlayPanel });
  const call = (path: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}) => {
    const headers = { host: "localhost:3000", ...(init.headers ?? {}) };
    const req = new Request(`http://localhost:3000${path}`, { ...init, headers });
    return devTools(req, new URL(req.url), options());
  };
  const json = { "content-type": "application/json", "x-borgo-dev": "1" };

  test("any other address is not theirs", async () => {
    expect(await call("/__borgo/dev/css", { method: "POST" })).toBeNull();
    expect(await call("/__borgo/dev/errors.json/x")).toBeNull();
    expect(await call("/tasks")).toBeNull();
  });

  test("errors.json: the record of a render and of a browser's report, to this machine alone", async () => {
    recordError(new Error("render broke"), { kind: "render", route: "GET /a" }, root);
    const reported = await call("/__borgo/dev/error", {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        kind: "client",
        name: "Error",
        message: "MARKER_BOOM",
        stack: `Error: MARKER_BOOM\n    at helper (http://localhost:3000/assets/page.js:${builtLine}:${builtColumn})`,
        causes: [{ name: "TypeError", message: "inner" }],
        route: "GET /",
      }),
    });
    expect(reported!.status).toBe(200);
    const answer = await reported!.json();
    expect(answer.token).toBe(devToken);
    expect(answer.error).toMatchObject({ kind: "client", source: { file: "lib/helper.ts", line: 2 }, causes: [{ name: "TypeError", message: "inner" }] });
    expect(answer.html).toContain('data-borgo-open="lib/helper.ts|2|');
    expect(answer.text).toContain("lib/helper.ts:2:");

    const res = await call("/__borgo/dev/errors.json");
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toBe("no-store");
    const report = await res!.json();
    expect(report.version).toBe(1);
    expect(report.errors.map((e: { kind: string; message: string }) => [e.kind, e.message])).toEqual([
      ["client", "MARKER_BOOM"],
      ["render", "render broke"],
    ]);

    const strangers: Record<string, string>[] = [{ host: "evil.example" }, { host: "192.168.1.10:3000" }, { host: "localhost:3000", origin: "https://evil.example" }, { host: "localhost:3000", "sec-fetch-site": "cross-site" }];
    for (const headers of strangers) {
      const refused = await call("/__borgo/dev/errors.json", { headers });
      expect(refused!.status).toBe(403);
      expect(await refused!.text()).not.toContain("render broke");
    }
    expect((await call("/__borgo/dev/errors.json", { method: "POST", headers: json, body: "{}" }))!.status).toBe(405);
  });

  test("a report is JSON with the header a form cannot send", async () => {
    const body = JSON.stringify({ message: "x" });
    expect((await call("/__borgo/dev/error", { method: "POST", headers: { "content-type": "text/plain" }, body }))!.status).toBe(403);
    expect((await call("/__borgo/dev/error", { method: "POST", headers: { "content-type": "application/json" }, body }))!.status).toBe(403);
    expect((await call("/__borgo/dev/error", { method: "POST", headers: json, body: "not json" }))!.status).toBe(400);
    expect((await call("/__borgo/dev/error", { method: "POST", headers: json, body: "x".repeat(300_000) }))!.status).toBe(413);
    expect((await call("/__borgo/dev/error", { method: "GET" }))!.status).toBe(405);
    expect(devErrors().errors).toHaveLength(0);
  });

  test("open: this session's token, a loopback caller, a file of the app - or nothing starts", async () => {
    started.length = 0;
    const open = (body: unknown, headers: Record<string, string> = { ...json, "x-borgo-dev": devToken }) =>
      call("/__borgo/dev/open", { method: "POST", headers, body: JSON.stringify(body) });
    expect((await open({ file: "lib/helper.ts", line: 2, column: 9 }))!.status).toBe(204);
    expect(started).toEqual([["code", "-g", `${join(root, "lib/helper.ts")}:2:9`]]);

    expect((await open({ file: "lib/helper.ts" }, json))!.status).toBe(403);
    expect((await open({ file: "lib/helper.ts" }, { ...json, "x-borgo-dev": "0".repeat(32) }))!.status).toBe(403);
    expect((await open({ file: "lib/helper.ts" }, { "content-type": "application/x-www-form-urlencoded", "x-borgo-dev": devToken }))!.status).toBe(403);
    expect((await open({ file: "lib/helper.ts" }, { ...json, "x-borgo-dev": devToken, host: "evil.example" }))!.status).toBe(403);
    expect((await open({ file: "lib/helper.ts" }, { ...json, "x-borgo-dev": devToken, origin: "https://evil.example" }))!.status).toBe(403);
    expect((await open({ file: "../" + basename(outside) + "/secret.txt" }))!.status).toBe(400);
    expect((await open({ file: join(outside, "secret.txt") }))!.status).toBe(400);
    expect((await open({ file: "/etc/passwd" }))!.status).toBe(400);
    expect((await open({}))!.status).toBe(400);
    expect((await call("/__borgo/dev/open", { headers: { "x-borgo-dev": devToken } }))!.status).toBe(405);
    expect(started).toHaveLength(1);
  });
});

describe(".borgo/dev.json", () => {
  test("says where the session is, and goes when the session does - unless another wrote it since", () => {
    const drop = writeDevFile(root, { pid: 4242, port: 3000, apiPort: 3501, renderPort: 51000 }, new Date("2026-12-24T10:00:00Z"));
    expect(JSON.parse(readFileSync(join(root, DEV_FILE), "utf8"))).toEqual({
      version: DEV_FILE_VERSION,
      pid: 4242,
      port: 3000,
      apiPort: 3501,
      renderPort: 51000,
      url: "http://localhost:3000",
      errors: "http://localhost:3000/__borgo/dev/errors.json",
      startedAt: "2026-12-24T10:00:00.000Z",
    });
    drop();
    expect(existsSync(join(root, DEV_FILE))).toBe(false);
    const first = writeDevFile(root, { pid: 1, port: 3000, apiPort: 3501, renderPort: 51000 });
    writeDevFile(root, { pid: 2, port: 3000, apiPort: 3501, renderPort: 51000 });
    first();
    expect(existsSync(join(root, DEV_FILE))).toBe(true);
  });
});
