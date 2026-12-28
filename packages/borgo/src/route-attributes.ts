// The guards a //borgo:route declares - permit=, limit= - and the ones
// api/borgo.gen.go mounts. borgo build writes the file each time; a go build
// alone compiles it as it was, and a route given permit= since is open. The
// binary refuses to boot on the same difference where it finds the sources
// (route_attributes.go): the two read a file in the same way, the go command's,
// and test/fixtures/go-files.json holds both to it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function guardedDirective(line: string): string {
  if (!/^\/\/borgo:route[ \t]/.test(line)) return "";
  const [method, path, ...attributes] = line.slice("//borgo:route".length).trim().split(/\s+/);
  if (!attributes.some((a) => /^(permit|limit)=/.test(a))) return "";
  return [method, path, ...attributes.sort()].join(" ");
}

const OS = new Set("aix android darwin dragonfly freebsd hurd illumos ios js linux nacl netbsd openbsd plan9 solaris wasip1 windows zos".split(" "));
const ARCH = new Set("386 amd64 amd64p32 arm armbe arm64 arm64be loong64 mips mipsle mips64 mips64le mips64p32 mips64p32le ppc ppc64 ppc64le riscv riscv64 s390 s390x sparc sparc64 wasm".split(" "));
const UNIX = new Set("aix android darwin dragonfly freebsd hurd illumos ios linux netbsd openbsd solaris".split(" "));

export type GoTarget = { os: string; arch: string; tags: string[] };

// what the go command builds for here: its variables, or this machine. A tag
// set with go env -w is not seen, nor whether cgo has a compiler: it is taken
// to be on unless CGO_ENABLED says 0
export function goTarget(env: Record<string, string | undefined> = process.env): GoTarget {
  const os = { win32: "windows", sunos: "solaris" }[process.platform as string] ?? process.platform;
  const arch = { x64: "amd64", ia32: "386", ppc64: "ppc64le" }[process.arch as string] ?? process.arch;
  const tags = /(?:^|\s)-?-tags[= ]"?([^\s"]+)/.exec(env.GOFLAGS ?? "")?.[1]?.split(",") ?? [];
  return { os: env.GOOS || os, arch: env.GOARCH || arch, tags: [...tags, ...(env.CGO_ENABLED === "0" ? [] : ["cgo"])] };
}

const hasTag = (tag: string, { os, arch, tags }: GoTarget): boolean =>
  tag === os ||
  tag === arch ||
  tag === "gc" ||
  (tag === "unix" && UNIX.has(os)) ||
  (tag === "linux" && os === "android") ||
  (tag === "solaris" && os === "illumos") ||
  (tag === "darwin" && os === "ios") ||
  // the version of go is not asked for: one of this decade is taken to be there
  (/^go1\.\d+$/.test(tag) && Number(tag.slice(4)) < 100) ||
  tags.includes(tag);

function builtHere(name: string, target: GoTarget): boolean {
  if (/^[_.]/.test(name) || !name.endsWith(".go") || name.endsWith("_test.go")) return false;
  const parts = name.split(".")[0]!.split("_").slice(1);
  const [before = "", last = ""] = [parts.at(-2), parts.at(-1)];
  if (OS.has(before) && ARCH.has(last)) return hasTag(before, target) && hasTag(last, target);
  return !(OS.has(last) || ARCH.has(last)) || hasTag(last, target);
}

/** What a //go:build line comes to; one that cannot be read is no build. */
function constraint(text: string, target: GoTarget): boolean {
  const tokens = text.match(/&&|\|\||[!()]|[\w.]+|\S/g) ?? [];
  let at = 0;
  const one = (): boolean => {
    const token = tokens[at++];
    if (token === "!") return !one();
    if (token === "(") {
      const inside = either();
      if (tokens[at++] !== ")") throw new Error("no )");
      return inside;
    }
    if (!token || !/^[\w.]+$/.test(token)) throw new Error("no tag");
    return hasTag(token, target);
  };
  const both = (): boolean => {
    let yes = one();
    while (tokens[at] === "&&") (at++, (yes = one() && yes));
    return yes;
  };
  const either = (): boolean => {
    let yes = both();
    while (tokens[at] === "||") (at++, (yes = both() || yes));
    return yes;
  };
  try {
    const yes = either();
    return yes && at === tokens.length;
  } catch {
    return false;
  }
}

/** The guards one file mounts, each with its line. */
export function directivesOf(source: string, target: GoTarget): Array<{ route: string; line: number }> {
  const lines = source.split(/\r?\n/);
  // whether a line begins outside of a block comment and a raw string
  const code: boolean[] = [];
  let within = "";
  for (const line of lines) {
    code.push(!within);
    for (let at = 0; at < line.length; ) {
      if (within) {
        const end = line.indexOf(within, at);
        if (end === -1) break;
        at = end + within.length;
        within = "";
      } else if (line.startsWith("//", at)) break;
      else if (line.startsWith("/*", at)) (at += 2), (within = "*/");
      else if (line[at] === "`") at++, (within = "`");
      else if (line[at] === '"' || line[at] === "'") {
        const quote = line[at++];
        while (at < line.length && line[at] !== quote) at += line[at] === "\\" ? 2 : 1;
        at++;
      } else at++;
    }
  }
  const text = lines.map((line) => line.replace(/^[ \t]+/, ""));
  for (const [i, line] of text.entries()) {
    if (!code[i] || !line.trim() || line.startsWith("/*")) continue;
    if (!line.startsWith("//")) break;
    const build = /^\/\/go:build[ \t]+(.*)/.exec(line);
    if (build && !constraint(build[1]!, target)) return [];
    if (build) break;
  }
  return text.flatMap((line, i) => {
    const route = code[i] ? guardedDirective(line) : "";
    if (!route) return [];
    // the rest of the comment, and then the function it is about
    let next = i + 1;
    while (next < lines.length && (!code[next] || /^\/[/*]/.test(text[next]!))) next++;
    return text[next]?.startsWith("func") ? [{ route, line: i + 1 }] : [];
  });
}

export type StaleGuard = { file: string; line: number; route: string };

export function staleGuards(root = process.cwd(), target = goTarget()): StaleGuard[] {
  const dir = join(root, "api");
  if (!existsSync(dir)) return [];
  const generated = join(dir, "borgo.gen.go");
  const mounted = existsSync(generated) ? readFileSync(generated, "utf8") : "";
  return readdirSync(dir)
    .filter((file) => builtHere(file, target) && file !== "borgo.gen.go")
    .sort()
    .flatMap((file) =>
      directivesOf(readFileSync(join(dir, file), "utf8"), target)
        .filter(({ route }) => !mounted.includes(JSON.stringify(route)))
        .map(({ route, line }) => ({ file: `api/${file}`, line, route })),
    );
}
