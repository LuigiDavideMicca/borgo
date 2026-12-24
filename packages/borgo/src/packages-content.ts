// The collections packages supply (packages.ts), beside content.ts's own.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PackageRecord } from "./packages";

const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });

// --- content -------------------------------------------------------------------

// The entries packages supply, as data collections beside content.ts's own in
// .borgo/content.json: read with content.list("cms-posts") like any other. A
// collection is named for its package - "cms" or "cms-..." - and one the app
// already has is refused, never merged into
export async function mergePackageContent(list: readonly PackageRecord[], dev: boolean, appDir = process.cwd(), appHasContent = existsSync(join(appDir, "content.ts"))): Promise<string[]> {
  const path = join(appDir, ".borgo/content.json");
  const withContent = list.filter((pkg) => pkg.content && Object.keys(pkg.content).length);
  if (!withContent.length) {
    // a package's collections of the last build, in an app with no content.ts to write the file again
    if (!appHasContent && existsSync(path)) rmSync(path, { force: true });
    return [];
  }
  const built = (appHasContent && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { collections: {} }) as { collections: Record<string, unknown> };
  const added: string[] = [];
  for (const pkg of withContent) {
    for (const [name, load] of Object.entries(pkg.content!)) {
      const at = `package ${pkg.name}: content.${name}`;
      if (Object.hasOwn(built.collections, name)) throw refused("BORGO_E8008", `${at} is a collection the app's content.ts already has - a package's collection is its own, and never merged into another`);
      const entries = await load({ dev });
      if (!Array.isArray(entries)) throw refused("BORGO_E8008", `${at} returns a list of entries, [{ slug: "hello", data: { title: "Hello" } }]`);
      const seen = new Set<string>();
      built.collections[name] = {
        entries: entries.map((entry, i) => {
          if (!entry || typeof entry.slug !== "string" || !/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(entry.slug) || seen.has(entry.slug)) {
            throw refused("BORGO_E8008", `${at}()[${i}] has the slug ${JSON.stringify(entry?.slug)}: letters, digits, - and _ in segments, once per collection`);
          }
          seen.add(entry.slug);
          const data = entry.data ?? {};
          try {
            if (typeof data !== "object" || Array.isArray(data) || JSON.stringify(data) === undefined) throw new Error("not an object");
          } catch {
            throw refused("BORGO_E8008", `${at}()[${i}].data is an object that JSON can carry`);
          }
          return { collection: name, slug: entry.slug, id: entry.slug.split("/").pop()!, file: `package:${pkg.name}`, data };
        }),
        search: {},
        url: false,
        languages: false,
        kind: "data",
      };
      added.push(name);
    }
  }
  mkdirSync(join(appDir, ".borgo"), { recursive: true });
  writeFileSync(path, JSON.stringify(built));
  return added;
}
