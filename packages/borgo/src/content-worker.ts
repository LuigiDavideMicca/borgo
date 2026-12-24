// The content build, in a process of its own: content.ts holds schemas,
// which are code, and a dev rebuild after an edit to it must not be handed
// the module the first build imported. Started by the build with the app root
// as its directory and the path of a JSON file of options; it writes
// .borgo/content.json and the search indexes, and answers on stdout between
// two markers, since the app's own modules may print there too.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkContentShape, type ContentConfig } from "./content";
import { BUILT_CONTENT_PATH as BUILT_CONTENT } from "./content-runtime";
import { CONTENT_FILE, ContentRefused, compileContent, loadHighlighter, serializeContent, type ContentI18n } from "./content-build";
import type { StaticImage } from "./image-types";
import { packageCollections, withPackageCollections, type DeclaredCollections } from "./packages-content";
import type { TrailingSlash } from "./redirects";

export type WorkerInput = { marker: string; images: Record<string, StaticImage>; outDir: string };
export type WorkerAnswer =
  | { ok: true; files: string[]; notes: string[]; counts: Record<string, number> }
  | { ok: false; problems?: string[]; message?: string };

async function run(input: WorkerInput): Promise<WorkerAnswer> {
  const root = process.cwd();
  const module = existsSync(join(root, CONTENT_FILE)) ? ((await import(pathToFileURL(join(root, CONTENT_FILE)).href)) as { content?: unknown }) : null;
  if (module && !module.content) return { ok: false, message: 'content.ts must export const content = defineContent({ collections: { ... } }) from "borgo-framework"' };
  // the collections of the packages of packages.ts, compiled with the app's
  // own in one pass: imported here for their schemas, as content.ts is
  const listed = existsSync(join(root, "packages.ts")) ? ((await import(pathToFileURL(join(root, "packages.ts")).href)) as { default?: unknown }).default : null;
  const config = withPackageCollections((module?.content as ContentConfig | undefined) ?? null, Array.isArray(listed) ? packageCollections(listed as DeclaredCollections, root) : {});
  if (!config) return { ok: false, message: "no collection to build: neither content.ts nor a package of packages.ts names one" };
  // again here: defineContent is what refuses a malformed collection, and an object built by hand skipped it
  checkContentShape(config, true);
  let i18n: ContentI18n | null = null;
  if (Object.values(config.collections).some((c) => c.languages) && existsSync(join(root, "i18n.ts"))) {
    i18n = ((await import(pathToFileURL(join(root, "i18n.ts")).href)) as { i18n?: ContentI18n }).i18n ?? null;
  }
  // redirects.ts's trailing slash, as the manifest step of this build wrote it
  // a moment ago: read from there, not imported again
  let trailingSlash: TrailingSlash | null = null;
  try {
    const site = JSON.parse(readFileSync(join(root, ".borgo", "site.json"), "utf8")) as { trailingSlash?: unknown };
    if (site.trailingSlash === "always") trailingSlash = "always";
  } catch {}
  // sites.ts's ids, which a collection's `site` names; null in an app without one
  let sites: readonly string[] | null | undefined;
  if (Object.values(config.collections).some((c) => c.site !== undefined)) {
    sites = existsSync(join(root, "sites.ts"))
      ? (((await import(pathToFileURL(join(root, "sites.ts")).href)) as { sites?: { ids?: readonly string[] } }).sites?.ids ?? null)
      : null;
  }
  const result = await compileContent(config, { root, images: input.images, i18n, highlighter: loadHighlighter(root), trailingSlash, ...(sites !== undefined ? { sites } : {}) });
  mkdirSync(join(root, ".borgo"), { recursive: true });
  const text = serializeContent(result.content);
  const path = join(root, BUILT_CONTENT);
  // an unchanged file is left alone, so nothing that watches it reacts
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
  mkdirSync(join(root, input.outDir), { recursive: true });
  for (const file of result.search) writeFileSync(join(root, input.outDir, file.name), file.text);
  const counts = Object.fromEntries(Object.entries(result.content.collections).map(([name, c]) => [name, c.entries.length]));
  return { ok: true, files: result.search.map((f) => f.name), notes: result.notes, counts };
}

if (import.meta.main) {
  const input = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as WorkerInput;
  let answer: WorkerAnswer;
  try {
    answer = await run(input);
  } catch (error) {
    answer = error instanceof ContentRefused ? { ok: false, problems: error.problems } : { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  // written to the end before the exit: a pipe holds 64 kB on linux, and the
  // rest of a longer answer went with the process
  await new Promise<void>((done) => process.stdout.write(input.marker + JSON.stringify(answer) + input.marker, () => done()));
  process.exit(0);
}
