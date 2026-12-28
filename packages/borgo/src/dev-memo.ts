// What a rebuild of `borgo dev` does not do again.
//
// Every save starts a render service of its own, with nothing of the one
// before in memory, and that is what keeps a stale module out of it. The build
// in it used to begin from nothing as well: a bun per config file - i18n.ts,
// images.ts, sitemap.ts, ten of them in examples/tasks -, sass, and every
// Markdown file rendered again, for the save of a page none of them reads.
//
// What is kept here is an answer, never a module, and it is kept only where it
// is a function of things that can be read again and compared:
//
//   - every file the config file reaches through its imports, by its bytes, and
//     where each import leads now;
//   - the packages it takes, by name and version, out of a short list that
//     answers the same to the same call (PURE_PACKAGES);
//   - the environment of the process, whole;
//   - this session: another `borgo dev` begins with nothing kept.
//
// A config file may also read the disk, the clock, the network or anything
// else. Nothing here can say what those will answer, so a file that names any
// of them (IMPURE) - in a string or not, a doubt is a no - is read again at every
// rebuild, as all of them were. `borgo build`, `start` and `export` never ask.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

export const DEV_MEMO = ".borgo/dev-memo.json";

// names through which a module reaches something other than its imports
const IMPURE =
  /\b(?:process|Bun|globalThis|global|self|window|fetch|Date|performance|crypto|eval|Function|constructor|require|module|import\.meta|setTimeout|setInterval|setImmediate|queueMicrotask|Intl|navigator|WebSocket|XMLHttpRequest|Worker|SharedArrayBuffer|WeakRef|FinalizationRegistry|__dirname|__filename)\b|\bMath\s*(?:\.\s*random|\[|[^.\s])|\bimport\s*\(|\\u/;

// packages whose functions answer the same to the same call. Whatever else a
// file imports from node_modules, or from node: and bun:, is read again
const PURE_PACKAGES = new Set(["react", "react-dom", "zod", "valibot", "clsx"]);
// of borgo itself: the define* functions, which check what they are given and
// hand it back - defineEnv, which reads the environment, is not one of them -
// and `content`, which reads what the content build wrote
const PURE_BORGO = /^(?:define(?!Env)[A-Z]\w*|field|content)$/;
const PURE_BORGO_MODULES = new Set(["borgo-framework/tailwind"]);

const BUILT_CONTENT = ".borgo/content.json";

const loaderOf: Record<string, "ts" | "tsx" | "js" | "jsx" | undefined> = { ".ts": "ts", ".mts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".jsx": "jsx" };

const bytesOf = (path: string): Buffer | null => {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
};

type Hash = ReturnType<typeof createHash>;
// each part with its length, so that two parts are never read as another two
const put = (hash: Hash, ...parts: (string | Buffer | null)[]) => {
  for (const part of parts) {
    if (part === null) hash.update("-;");
    else hash.update(`${Buffer.byteLength(part)}:`).update(part).update(";");
  }
};

// the names a statement takes from a module, "*" for all of it
export function importedNames(js: string, from: string): string[] {
  const names: string[] = [];
  const quoted = from.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  for (const m of js.matchAll(new RegExp(`\\b(?:import|export)\\b([^;"']*?)\\bfrom\\s*["']${quoted}["']`, "g"))) {
    const clause = m[1]!.trim();
    // "x", "x, { a }", "x, * as y", "{ a }", "* as y", "*"
    const [, first, rest] = /^(?:([\w$]+)\s*(?:,\s*|$))?(.*)$/s.exec(clause)!;
    if (first) names.push("default");
    const braces = /^\{([^}]*)\}$/.exec(rest!);
    if (braces) for (const one of braces[1]!.split(",")) if (one.trim()) names.push(one.trim().split(/\s+as\s+/)[0]!);
    if (!braces && (rest || !first)) names.push("*");
  }
  return names;
}

function namesakes(file: string): string {
  const stem = `${basename(file).split(".")[0]}.`;
  try {
    return readdirSync(dirname(file)).filter((name) => `${name}.`.startsWith(stem)).sort().join("\n");
  } catch {
    return "";
  }
}

/**
 * The files `entry` reaches and everything its answer is a function of, as one
 * hash. null when it cannot be said: something it names reaches further.
 */
export function pureKey(root: string, entry: string): string | null {
  const hash = createHash("sha256");
  const seen = new Set<string>();
  // where "@/lib/x" leads
  put(hash, bytesOf(join(root, "tsconfig.json")), bytesOf(join(root, "package.json")));
  const walk = (file: string): boolean => {
    if (seen.has(file)) return true;
    seen.add(file);
    const bytes = bytesOf(file);
    if (!bytes) return false;
    put(hash, file, bytes);
    const ext = extname(file).toLowerCase();
    if (ext === ".json") return true;
    const loader = loaderOf[ext];
    if (!loader) return false;
    let js: string;
    let imports: { path: string; kind: string }[];
    try {
      // types and comments are gone after this: what is left is what runs
      const transpiler = new Bun.Transpiler({ loader });
      js = transpiler.transformSync(bytes.toString("utf8"));
      imports = new Bun.Transpiler({ loader: "js" }).scanImports(js);
    } catch {
      return false;
    }
    if (IMPURE.test(js)) return false;
    for (const { path, kind } of imports) {
      if (kind !== "import-statement") return false;
      if (path === "borgo-framework") {
        const names = importedNames(js, path);
        if (!names.length || !names.every((name) => PURE_BORGO.test(name))) return false;
        if (names.includes("content")) put(hash, bytesOf(join(root, BUILT_CONTENT)));
        continue;
      }
      if (PURE_BORGO_MODULES.has(path)) continue;
      const relative = /^\.{1,2}\//.test(path);
      let found: string;
      try {
        found = Bun.resolveSync(path, dirname(file));
      } catch {
        return false;
      }
      const at = found.replaceAll("\\", "/").split("/");
      if (at.includes("node_modules")) {
        const name = path.startsWith("@") ? path.split("/").slice(0, 2).join("/") : path.split("/")[0]!;
        // react's own jsx runtime comes with every .tsx
        if (relative || !PURE_PACKAGES.has(name)) return false;
        put(hash, path, found);
        put(hash, bytesOf(join(at.slice(0, at.lastIndexOf(name)).join("/"), name, "package.json")));
        continue;
      }
      // a builtin, or whatever else is no file
      if (!existsSync(found)) return false;
      // bun keeps what it saw of a folder for as long as a process lives: a
      // file beside this one that would answer for the same name is asked for here
      put(hash, namesakes(found));
      if (!walk(resolve(found))) return false;
    }
    return true;
  };
  return walk(resolve(root, entry)) ? hash.digest("hex") : null;
}

// names and bytes of what a content folder holds; an image by its name alone,
// since what the image build made of it is in the key beside this
export function folderKey(root: string, dir: string): string {
  const hash = createHash("sha256");
  const walk = (at: string) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch {
      put(hash, "gone", at);
      return;
    }
    for (const entry of entries) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) put(hash, "dir", full), walk(full);
      else if (!entry.isFile()) put(hash, "other", full);
      else put(hash, full, /\.(?:jpe?g|png|webp|avif|gif|svg)$/i.test(entry.name) ? "image" : readFileSync(full));
    }
  };
  const top = resolve(root, dir);
  try {
    if (lstatSync(top).isFile()) put(hash, "file", top, readFileSync(top));
    else walk(top);
  } catch {
    put(hash, "gone", top);
  }
  return hash.digest("hex");
}

const digest = (...parts: (string | Buffer | null)[]): string => {
  const hash = createHash("sha256");
  put(hash, ...parts);
  return hash.digest("hex");
};

type Kept = Record<string, { key: string; answer: string }>;
let session: { root: string; salt: string; kept: Kept; changed: boolean } | null = null;

// what differs from one rebuild to the next and says nothing to a config file
const OF_THE_REBUILD = new Set(["BORGO_CHANGED", "BORGO_RELOAD"]);

function opened(root: string): NonNullable<typeof session> | null {
  if (process.env.BORGO_DEV !== "1" || !process.env.BORGO_DEV_SECRET) return null;
  if (session?.root === root) return session;
  // the secret of the session is part of the environment, so nothing kept by
  // another session is ever an answer in this one
  const salt = digest(
    Bun.version,
    bytesOf(join(import.meta.dir, "../package.json")),
    ...Object.entries(process.env)
      .filter(([name]) => !OF_THE_REBUILD.has(name))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([name, value]) => [name, value ?? null]),
  );
  let kept: Kept = {};
  try {
    const read = JSON.parse(readFileSync(join(root, DEV_MEMO), "utf8")) as { salt?: string; kept?: Kept };
    if (read.salt === salt && read.kept && typeof read.kept === "object") kept = read.kept;
  } catch {}
  return (session = { root, salt, kept, changed: false });
}

/**
 * `make`'s answer, or the one kept for the same `key` in this session. A null
 * key, or no session, is a thing to do again. What throws is kept by nobody.
 */
export async function keptAnswer<T>(root: string, label: string, key: () => string | null, make: () => Promise<T>): Promise<T> {
  const memo = opened(root);
  const now = memo ? key() : null;
  if (!memo || now === null) return make();
  const held = Object.hasOwn(memo.kept, label) ? memo.kept[label] : undefined;
  if (held?.key === now) return JSON.parse(held.answer) as T;
  const made = await make();
  // a file saved while it was being read: the answer may be of either text
  if (key() === now) {
    memo.kept[label] = { key: now, answer: JSON.stringify(made) };
    memo.changed = true;
  }
  return made;
}

// written once, when the build is over
export function saveKept(): void {
  if (!session?.changed) return;
  try {
    writeFileSync(join(session.root, DEV_MEMO), JSON.stringify({ salt: session.salt, kept: session.kept }));
    session.changed = false;
  } catch {
    // the next rebuild does it all again
  }
}

// the stylesheets a compile read, by their bytes, and the names beside each:
// a file added there may be the one an @use now finds first
export function stylesKey(files: readonly string[]): string {
  const dirs = [...new Set(files.map((file) => dirname(file)))].sort();
  return digest(
    ...[...files].sort().flatMap((file) => [file, bytesOf(file)]),
    ...dirs.flatMap((dir) => {
      let names: string[] = [];
      try {
        names = readdirSync(dir).filter((name) => /\.(?:scss|sass|css)$/i.test(name) || !basename(name).includes("."));
      } catch {}
      return [dir, names.sort().join("\n")];
    }),
  );
}

/**
 * `compile`'s stylesheet, or the one kept while every file it was made of is
 * as it was. Which files those are, the compile says; a name it cannot be
 * asked about again is one more reason not to keep it.
 */
export async function keptStyles(root: string, label: string, compile: () => Promise<{ css: string; files: string[] | null }>): Promise<string> {
  const memo = opened(root);
  const held = memo && Object.hasOwn(memo.kept, label) ? memo.kept[label] : undefined;
  if (held) {
    const was = JSON.parse(held.answer) as { css: string; files: string[] };
    if (stylesKey(was.files) === held.key) return was.css;
  }
  const from = Date.now();
  const { css, files } = await compile();
  if (!memo || !files) return css;
  // known only now, so a file saved a moment ago may have been read before
  // the save or after it: kept by the next compile, if nothing moves
  const settled = files.every((file) => {
    try {
      const { mtimeMs, ctimeMs } = statSync(file);
      return Math.max(mtimeMs, ctimeMs) < from - 2_000;
    } catch {
      return false;
    }
  });
  if (settled) {
    memo.kept[label] = { key: stylesKey(files), answer: JSON.stringify({ css, files }) };
    memo.changed = true;
  }
  return css;
}

export const forgetSession = (): void => void (session = null);
export { digest as memoDigest };
