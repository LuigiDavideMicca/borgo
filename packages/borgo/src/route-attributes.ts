// The guards a //borgo:route declares - permit=, limit= - and the ones
// api/borgo.gen.go mounts. borgo build writes the file each time; a go build
// alone compiles it as it was, and a route given permit= since is open. The
// binary refuses to boot on the same difference where it finds the sources
// (route_attributes.go): the two read a line in the same way.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function guardedDirective(line: string): string {
  if (!/^\/\/borgo:route[ \t]/.test(line)) return "";
  const [method, path, ...attributes] = line.slice("//borgo:route".length).trim().split(/\s+/);
  if (!attributes.some((a) => /^(permit|limit)=/.test(a))) return "";
  return [method, path, ...attributes.sort()].join(" ");
}

export type StaleGuard = { file: string; line: number; route: string };

export function staleGuards(root = process.cwd()): StaleGuard[] {
  const dir = join(root, "api");
  if (!existsSync(dir)) return [];
  const generated = join(dir, "borgo.gen.go");
  const mounted = existsSync(generated) ? readFileSync(generated, "utf8") : "";
  const stale: StaleGuard[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".go") && !f.endsWith("_test.go") && f !== "borgo.gen.go").sort()) {
    const lines = readFileSync(join(dir, file), "utf8").split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      if (line.startsWith("//go:build ")) break;
      const route = guardedDirective(line);
      if (route && !mounted.includes(JSON.stringify(route))) stale.push({ file: `api/${file}`, line: i + 1, route });
    }
  }
  return stale;
}
