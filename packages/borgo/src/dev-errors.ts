// What borgo dev knows about the errors of a session, and the three doors a
// browser or an agent reads them through. Dev only: server.ts reaches this
// file behind its `dev` switch and the go front passes the addresses on in
// dev alone, so a production process never imports it and answers 404.
//
//   GET  /__borgo/dev/errors.json   the last errors, a versioned shape
//   POST /__borgo/dev/error         the browser reports one; answered with it resolved to source
//   POST /__borgo/dev/open          opens file:line in the editor; inside the app root only
//
// All three answer a loopback Host and a same-origin caller, nothing else.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { errorCodeOf, ERRORS } from "./errors";

export const DEV_ERRORS_VERSION = 1;
export const DEV_ERRORS_PATH = "/__borgo/dev/errors.json";
export const DEV_REPORT_PATH = "/__borgo/dev/error";
export const DEV_OPEN_PATH = "/__borgo/dev/open";
const KEPT = 20;
const AROUND = 5;

export type DevFrame = { file: string; line: number; column: number; fn?: string; app: boolean };
export type DevErrorKind = "render" | "client" | "rejection" | "hydration" | "build";
export type DevError = {
  id: number;
  at: string;
  kind: DevErrorKind;
  // BORGO_E####, when the failure is one borgo names (docs/errors.md)
  code?: string;
  name: string;
  message: string;
  causes: { name: string; message: string }[];
  // the first frame in the app's own source, with the lines around it
  source?: { file: string; line: number; column: number; lines: { line: number; text: string }[] };
  frames: DevFrame[];
  // "GET /tasks/3"
  route?: string;
  // what React said did not match, when it said it: lines of a diff
  hydration?: string[];
  borgo: string;
  // the page of the installed docs that is about this kind of failure
  docs: string;
};

// one per process: a page of this session reads it from its own origin, a
// page of another origin cannot
export const devToken: string = crypto.randomUUID().replaceAll("-", "");

let nextId = 1;
const kept: DevError[] = [];

export function devErrors(): { version: typeof DEV_ERRORS_VERSION; errors: DevError[] } {
  return { version: DEV_ERRORS_VERSION, errors: [...kept].reverse() };
}

export function clearDevErrors(): void {
  kept.length = 0;
}

const borgoVersion: string = (() => {
  try {
    return (JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as { version: string }).version;
  } catch {
    return "0.0.0";
  }
})();

const DOCS = "node_modules/borgo-framework/docs/";
const DOCS_BY_KIND: Record<DevErrorKind, string> = {
  render: "pages-and-routing.md",
  client: "dev-experience.md#the-error-overlay",
  rejection: "dev-experience.md#the-error-overlay",
  hydration: "faq-and-troubleshooting.md",
  build: "dev-experience.md#the-error-overlay",
};

// "    at loader (C:\app\pages\x.tsx:12:9)", "at async file:///app/x.ts:3:1",
// "loader@http://localhost:3000/assets/x.js:10:4"
export function parseStack(stack: string): { file: string; line: number; column: number; fn?: string }[] {
  const frames: { file: string; line: number; column: number; fn?: string }[] = [];
  for (const raw of stack.split("\n")) {
    const line = raw.trim();
    let found = /^at (?:async )?(?:(.*?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    let fn: string | undefined;
    let file: string;
    if (found) {
      fn = found[1];
      file = found[2]!;
    } else {
      found = /^(.*?)@(.+?):(\d+):(\d+)$/.exec(line);
      if (!found) continue;
      fn = found[1] || undefined;
      file = found[2]!;
    }
    if (file === "native" || file.startsWith("node:") || file.startsWith("bun:")) continue;
    frames.push({ file, line: Number(found[3]), column: Number(found[4]), ...(fn && fn !== "<anonymous>" ? { fn } : {}) });
  }
  return frames;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// where a place of a built file was written, by the file's source map
// (version 3). Lines are 1-based, columns 0-based, as a map has them
export function originalPosition(
  map: { sources: string[]; mappings: string; sourcesContent?: (string | null)[] },
  line: number,
  column: number,
): { source: string; line: number; column: number; content?: string } | null {
  let source = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let best: { source: number; line: number; column: number } | null = null;
  const lines = map.mappings.split(";");
  for (let i = 0; i < lines.length && i < line; i++) {
    let generated = 0;
    for (const segment of lines[i]!.split(",")) {
      if (!segment) continue;
      const fields: number[] = [];
      let value = 0;
      let shift = 0;
      for (const char of segment) {
        const digit = B64.indexOf(char);
        if (digit < 0) return null;
        value += (digit & 31) << shift;
        if (digit & 32) {
          shift += 5;
          continue;
        }
        fields.push(value & 1 ? -(value >> 1) : value >> 1);
        value = 0;
        shift = 0;
      }
      generated += fields[0] ?? 0;
      if (fields.length < 4) continue;
      source += fields[1]!;
      sourceLine += fields[2]!;
      sourceColumn += fields[3]!;
      if (i === line - 1 && generated <= column) best = { source, line: sourceLine + 1, column: sourceColumn };
      // the first segment of the line stands for a column before it
      if (i === line - 1 && best === null) best = { source, line: sourceLine + 1, column: sourceColumn };
    }
  }
  if (!best || map.sources[best.source] === undefined) return null;
  const content = map.sourcesContent?.[best.source];
  return { source: map.sources[best.source]!, line: best.line, column: best.column, ...(typeof content === "string" ? { content } : {}) };
}

const maps = new Map<string, { mtime: number; map: { sources: string[]; mappings: string; sourcesContent?: (string | null)[] } | null }>();

function readMap(path: string) {
  try {
    const mtime = statSync(path).mtimeMs;
    const cached = maps.get(path);
    if (cached && cached.mtime === mtime) return cached.map;
    const map = JSON.parse(readFileSync(path, "utf8"));
    maps.set(path, { mtime, map });
    return map as { sources: string[]; mappings: string; sourcesContent?: (string | null)[] };
  } catch {
    return null;
  }
}

function inlineMap(built: string) {
  try {
    const mtime = statSync(built).mtimeMs;
    const cached = maps.get(built);
    if (cached && cached.mtime === mtime) return cached.map;
    const js = readFileSync(built, "utf8");
    const at = js.lastIndexOf("//# sourceMappingURL=data:application/json;base64,");
    const map = at < 0 ? null : JSON.parse(Buffer.from(js.slice(at + 50).trim(), "base64").toString("utf8"));
    maps.set(built, { mtime, map });
    return map as { sources: string[]; mappings: string; sourcesContent?: (string | null)[] } | null;
  } catch {
    return null;
  }
}

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

// a frame as the stack had it, turned into a file of the app where it is one:
// a path on disk as it is, a file:// address, or a built file of
// public/assets read back through its map
export function resolveFrame(root: string, frame: { file: string; line: number; column: number; fn?: string }): DevFrame & { content?: string } {
  let file = frame.file;
  let line = frame.line;
  let column = frame.column;
  let content: string | undefined;
  if (/^https?:\/\//.test(file)) {
    let pathname = "";
    try {
      pathname = decodeURIComponent(new URL(file).pathname);
    } catch {}
    const built = join(root, "public", pathname);
    const served = pathname.startsWith("/assets/") && inside(join(root, "public", "assets"), built);
    // the dev build keeps its maps out of what is served (build.ts,
    // DEV_SOURCEMAPS); an entry of client/ carries its own, inline
    const map = served ? (readMap(join(root, ".borgo", "sourcemaps", `${pathname.slice("/assets/".length).replaceAll("/", "-")}.map`)) ?? inlineMap(built)) : null;
    const original = map ? originalPosition(map, line, Math.max(0, column - 1)) : null;
    if (!original) return { ...frame, file: pathname || file, app: false };
    file = resolve(join(root, "public", "assets"), original.source);
    line = original.line;
    column = original.column + 1;
    content = original.content;
  } else if (file.startsWith("file://")) {
    try {
      file = fileURLToPath(file);
    } catch {}
  }
  const absolute = isAbsolute(file) ? file : resolve(root, file);
  const app = inside(root, absolute) && !absolute.split(sep).includes("node_modules");
  const shown = inside(root, absolute) ? relative(root, absolute).replaceAll("\\", "/") : file.replaceAll("\\", "/");
  return { file: shown, line, column, ...(frame.fn ? { fn: frame.fn } : {}), app, ...(content === undefined ? {} : { content }) };
}

function excerpt(root: string, frame: DevFrame & { content?: string }): DevError["source"] {
  let text = frame.content;
  if (text === undefined) {
    try {
      text = readFileSync(join(root, frame.file), "utf8");
    } catch {
      return undefined;
    }
  }
  const all = text.split(/\r?\n/);
  if (frame.line < 1 || frame.line > all.length) return undefined;
  const lines: { line: number; text: string }[] = [];
  for (let n = Math.max(1, frame.line - AROUND); n <= Math.min(all.length, frame.line + AROUND); n++) lines.push({ line: n, text: all[n - 1]! });
  return { file: frame.file, line: frame.line, column: frame.column, lines };
}

// the part of React's message that is the tree it compared: the lines from
// the first tag on, where a "+" is what the browser had and a "-" the server
export function hydrationDiff(message: string): string[] | undefined {
  if (!/hydrat/i.test(message)) return undefined;
  const lines = message.split("\n");
  const start = lines.findIndex((line) => /^\s*(<|\+\s|-\s)/.test(line));
  if (start < 0 || !lines.slice(start).some((line) => /^\s*[+-]\s/.test(line))) return undefined;
  const diff = lines.slice(start);
  while (diff.length > 0 && diff[diff.length - 1]!.trim() === "") diff.pop();
  return diff.slice(0, 60);
}

export type Thrown = { name?: string; message: string; stack?: string; code?: string; causes?: { name: string; message: string }[] };

export function thrownOf(error: unknown): Thrown {
  const causes: { name: string; message: string }[] = [];
  let cause: unknown = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && cause !== null && depth < 8; depth++) {
    causes.push(cause instanceof Error ? { name: cause.name, message: cause.message } : { name: "cause", message: String(cause) });
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  if (error instanceof Error) {
    const code = errorCodeOf(error);
    return { name: error.name, message: error.message, stack: error.stack, causes, ...(code ? { code } : {}) };
  }
  return { name: "Error", message: String(error), causes };
}

export function describeError(root: string, thrown: Thrown, context: { kind: DevErrorKind; route?: string }): DevError {
  const frames = parseStack(thrown.stack ?? "").map((frame) => resolveFrame(root, frame));
  const first = frames.find((frame) => frame.app);
  const hydration = context.kind === "render" ? undefined : hydrationDiff(thrown.message);
  const kind = hydration || (context.kind !== "render" && context.kind !== "build" && /hydrat/i.test(thrown.message)) ? "hydration" : context.kind;
  const code = thrown.code ?? /\bBORGO_E\d{4}\b/.exec(thrown.message)?.[0];
  const known = code ? ERRORS[code] : undefined;
  const source = first ? excerpt(root, first) : undefined;
  return {
    id: 0,
    at: new Date().toISOString(),
    kind,
    ...(code ? { code } : {}),
    name: (thrown.name || "Error").slice(0, 200),
    message: thrown.message.slice(0, 8000),
    causes: (thrown.causes ?? []).slice(0, 8).map((c) => ({ name: String(c.name).slice(0, 200), message: String(c.message).slice(0, 2000) })),
    ...(source ? { source } : {}),
    frames: frames.slice(0, 40).map(({ file, line, column, fn, app }) => ({ file, line, column, ...(fn ? { fn } : {}), app })),
    ...(context.route ? { route: context.route.slice(0, 500) } : {}),
    ...(hydration ? { hydration } : {}),
    borgo: borgoVersion,
    docs: DOCS + (known ? `errors.md#${code!.toLowerCase()}` : DOCS_BY_KIND[kind]),
  };
}

export function recordError(error: unknown, context: { kind: DevErrorKind; route?: string }, root = process.cwd()): DevError {
  return keep(describeError(root, thrownOf(error), context));
}

function keep(record: DevError): DevError {
  record.id = nextId++;
  kept.push(record);
  if (kept.length > KEPT) kept.shift();
  return record;
}

// the error as text for whoever is asked to fix it: an agent, an issue, a colleague
export function agentText(e: DevError): string {
  const out: string[] = [`borgo dev: ${e.kind} error${e.code ? ` ${e.code}` : ""}`, "", `${e.name}: ${e.message}`];
  for (const cause of e.causes) out.push(`  caused by ${cause.name}: ${cause.message}`);
  if (e.route) out.push("", `route: ${e.route}`);
  if (e.source) {
    out.push("", `${e.source.file}:${e.source.line}:${e.source.column}`, "");
    const width = String(e.source.lines[e.source.lines.length - 1]!.line).length;
    for (const { line, text } of e.source.lines) out.push(`${line === e.source.line ? ">" : " "} ${String(line).padStart(width)} | ${text}`);
  }
  if (e.hydration) out.push("", "what did not match (+ the browser, - the server):", ...e.hydration);
  if (e.frames.length > 0) {
    out.push("", "frames:");
    for (const frame of e.frames.slice(0, 15)) out.push(`  ${frame.file}:${frame.line}:${frame.column}${frame.fn ? ` ${frame.fn}` : ""}${frame.app ? "" : " (not the app's)"}`);
  }
  out.push("", `borgo ${e.borgo}`, `docs: ${e.docs}`);
  return out.join("\n");
}

const LOOPBACK = /^(localhost|[a-z0-9-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

// a caller on this machine, speaking to this machine by a loopback name, from
// a page of this same origin or from no page at all. A page of another site
// open in the same browser - or a name that resolves here by a trick of DNS -
// is none of these
export function loopbackCaller(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  const name = host.replace(/:\d+$/, "");
  if (!LOOPBACK.test(name)) return false;
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.get("origin");
  if (origin !== null) {
    let from: URL;
    try {
      from = new URL(origin);
    } catch {
      return false;
    }
    if (from.host.toLowerCase() !== host.toLowerCase()) return false;
  }
  return true;
}

export type EditorSpawn = (argv: string[]) => void;

// the argv that opens file:line:column in an editor. The command comes from
// the developer's own environment and is split on spaces; the file is one
// argument of its own, never a piece of a command line
export function editorArgv(env: Record<string, string | undefined>, file: string, line: number, column: number): string[] {
  const command = (env.BORGO_EDITOR?.trim() || env.EDITOR?.trim() || "code -g").split(/\s+/);
  const name = command[0]!.replaceAll("\\", "/").split("/").pop()!.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  if (/^(code|code-insiders|codium|vscodium|cursor|windsurf|zed|subl|sublime_text)$/.test(name)) {
    const flag = /^(zed|subl|sublime_text)$/.test(name) || command.includes("-g") || command.includes("--goto") ? [] : ["-g"];
    return [...command, ...flag, `${file}:${line}:${column}`];
  }
  if (/^(vim|nvim|vi|nano|emacs|emacsclient|kak|hx|helix|micro)$/.test(name)) return [...command, `+${line}`, file];
  if (/^(idea|webstorm|goland|phpstorm|pycharm|rubymine|clion)(64)?$/.test(name)) return [...command, "--line", String(line), file];
  return [...command, file];
}

// the file an "open in editor" may name: one that exists, inside the app
// root once links are followed, said as a path from the root. Anything else
// is a reason, and nothing is started
export function editorTarget(root: string, file: unknown): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof file !== "string" || file === "" || file.length > 1024 || /[\0-\x1f]/.test(file)) return { ok: false, reason: "not a file name" };
  if (isAbsolute(file) || /^[a-zA-Z]:/.test(file) || file.startsWith("\\\\") || file.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(file)) {
    return { ok: false, reason: "a path from the app root is expected, not an absolute one" };
  }
  let base: string;
  let path: string;
  try {
    base = realpathSync(root);
    path = realpathSync(resolve(base, file));
  } catch {
    return { ok: false, reason: "no such file in the app" };
  }
  if (!inside(base, path)) return { ok: false, reason: "outside the app" };
  if (!statSync(path).isFile()) return { ok: false, reason: "not a file" };
  // a .cmd launcher on Windows is run by cmd.exe, which reads these in an argument
  if (/["&|<>^%!`]/.test(path)) return { ok: false, reason: "the file's name has a character a command line would read" };
  return { ok: true, path };
}

const defaultSpawn: EditorSpawn = (argv) => {
  const found = Bun.which(argv[0]!) ?? argv[0]!;
  const viaCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(found);
  const child = Bun.spawn(viaCmd ? ["cmd.exe", "/d", "/s", "/c", found, ...argv.slice(1)] : [found, ...argv.slice(1)], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  child.unref();
};

export function openInEditor(
  root: string,
  request: { file?: unknown; line?: unknown; column?: unknown },
  env: Record<string, string | undefined> = process.env,
  spawn: EditorSpawn = defaultSpawn,
): { ok: true; argv: string[] } | { ok: false; reason: string } {
  const target = editorTarget(root, request.file);
  if (!target.ok) return target;
  const number = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value > 0 && value < 10_000_000 ? value : 1);
  const argv = editorArgv(env, target.path, number(request.line), number(request.column));
  try {
    spawn(argv);
  } catch (error) {
    return { ok: false, reason: `could not start ${argv[0]}: ${(error as Error).message} - set BORGO_EDITOR to your editor's command` };
  }
  return { ok: true, argv };
}

// a body read up to a size and no further: null past it, and the rest is not read
async function boundedText(stream: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

// the three doors. null: not one of them
export async function devTools(
  req: Request,
  url: URL,
  options: { root?: string; env?: Record<string, string | undefined>; spawn?: EditorSpawn; panel?: (error: DevError) => string } = {},
): Promise<Response | null> {
  const path = url.pathname;
  if (path !== DEV_ERRORS_PATH && path !== DEV_REPORT_PATH && path !== DEV_OPEN_PATH) return null;
  if (!loopbackCaller(req)) return json({ error: "the dev tools answer this machine only, by a loopback name, from the app's own pages" }, 403);
  const root = options.root ?? process.cwd();
  if (path === DEV_ERRORS_PATH) {
    if (req.method !== "GET") return json({ error: "GET" }, 405);
    return json(devErrors());
  }
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  // a header a form cannot send and another origin cannot add without asking
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json") || req.headers.get("x-borgo-dev") === null) {
    return json({ error: "the dev tools take JSON with the X-Borgo-Dev header" }, 403);
  }
  let body: Record<string, unknown>;
  try {
    const text = await boundedText(req.body, 256 * 1024);
    if (text === null) return json({ error: "too large" }, 413);
    body = JSON.parse(text);
    if (body === null || typeof body !== "object") throw new Error("not an object");
  } catch {
    return json({ error: "not JSON" }, 400);
  }
  if (path === DEV_OPEN_PATH) {
    if (req.headers.get("x-borgo-dev") !== devToken) return json({ error: "this is not the token of the running dev session" }, 403);
    const opened = openInEditor(root, body, options.env, options.spawn);
    return opened.ok ? new Response(null, { status: 204 }) : json({ error: opened.reason }, 400);
  }
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");
  const kind = body.kind === "rejection" ? "rejection" : "client";
  const causes = Array.isArray(body.causes)
    ? body.causes.slice(0, 8).map((c) => ({ name: text((c as { name?: unknown })?.name, 200) || "cause", message: text((c as { message?: unknown })?.message, 2000) }))
    : [];
  const record = keep(
    describeError(
      root,
      { name: text(body.name, 200) || "Error", message: text(body.message, 8000), stack: text(body.stack, 64_000), causes },
      { kind, route: text(body.route, 500) || undefined },
    ),
  );
  return json({ error: record, text: agentText(record), token: devToken, ...(options.panel ? { html: options.panel(record) } : {}) });
}
