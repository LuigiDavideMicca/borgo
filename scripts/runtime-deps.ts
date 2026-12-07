// The packages an app's dependencies need at run time, copied flat beside them
// into the runtime image of examples/tasks. `cp -rL node_modules` copies each
// dependency of the app and nothing it depends on: under bun's isolated
// installs those sit beside it in node_modules/.bun, and satori found none of
// its own at run time. Usage: bun runtime-deps.ts <app dir> <out node_modules>
import { cpSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";

const [app, out] = process.argv.slice(2);
if (!app || !out) throw new Error("usage: bun runtime-deps.ts <app dir> <out node_modules>");

const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

// node's own walk: the package's node_modules, then each one above it
function find(from: string, name: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

const placed = new Map<string, string>(); // a package's real dir -> where it is in the image
for (const name of Object.keys(manifest(app).dependencies ?? {})) {
  const real = find(app, name);
  // a workspace package, borgo-framework here, brought its own with cp -rL
  if (real && real.includes(`${sep}node_modules${sep}`)) placed.set(real, join(out, name));
}

const queue = [...placed.keys()];
let copied = 0;
while (queue.length) {
  const real = queue.pop()!;
  const at = placed.get(real)!;
  const pkg = manifest(real);
  const wanted = { ...pkg.dependencies, ...pkg.optionalDependencies };
  for (const name of Object.keys(wanted)) {
    const dep = find(real, name);
    if (!dep) {
      if (pkg.optionalDependencies?.[name]) continue;
      throw new Error(`${pkg.name} needs ${name}, which is not installed`);
    }
    if (placed.has(dep)) continue;
    // flat when the name is free; under its dependent when another version took it
    const flat = join(out, name);
    const target = existsSync(join(flat, "package.json")) && manifest(flat).version !== manifest(dep).version ? join(at, "node_modules", name) : flat;
    if (!existsSync(join(target, "package.json"))) {
      cpSync(dep, target, { recursive: true, dereference: true });
      copied++;
    }
    placed.set(dep, target);
    queue.push(dep);
  }
}
console.log(`runtime-deps: ${copied} packages copied beside the app's dependencies`);
