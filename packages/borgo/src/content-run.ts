// content.ts, from the build's side: the folders it names, read before the
// images are made, so the images beside the Markdown are made with the rest;
// then the content worker, in a process of its own, with what they became.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAppModule } from "./app-module";
import { c, fmtMs, g } from "./colors";
import { checkContentShape, type ContentConfig } from "./content";
import { CONTENT_FILE, ContentRefused, contentImagePaths } from "./content-build";
import { BUILT_CONTENT_PATH as BUILT_CONTENT } from "./content-runtime";
import type { WorkerAnswer, WorkerInput } from "./content-worker";
import { folderKey, keptAnswer, memoDigest, pureKey } from "./dev-memo";
import type { StaticImage } from "./image-types";

// the folders of content.ts and what each leaves out: its data without the
// schemas, which are code and do not cross a process
const PICK =
  "m.content && typeof m.content === 'object' ? { collections: Object.fromEntries(Object.entries(m.content.collections ?? {}).map(([k, v]) => " +
  "[k, v && typeof v === 'object' ? (v.file !== undefined ? { file: v.file, kind: v.kind } : { dir: v.dir, exclude: v.exclude, kind: v.kind }) : v])) } : null";

export async function readContentFolders(dir = process.cwd()): Promise<ContentConfig | null> {
  const read = await readAppModule(dir, CONTENT_FILE, PICK);
  if (!read) {
    // a content.ts removed takes what it built with it
    rmSync(join(dir, BUILT_CONTENT), { force: true });
    return null;
  }
  if (!read.value) throw new Error('content.ts must export const content = defineContent({ collections: { ... } }) from "borgo-framework"');
  checkContentShape(read.value);
  return read.value as ContentConfig;
}

export function contentImages(config: ContentConfig | null, dir = process.cwd()): string[] {
  return config ? contentImagePaths(dir, config) : [];
}

const WORKER = join(import.meta.dir, "content-worker.ts");

const CONFIGS = [CONTENT_FILE, "packages.ts", "i18n.ts", "sites.ts"];

// everything a render that found nothing wrong is made of (dev-memo.ts). The
// worker looks past the collections only for a link or an image it refuses,
// and a refusal is not kept. null: a schema nothing can be said about
function contentKey(config: ContentConfig, images: Record<string, StaticImage>, outDir: string, dir: string): string | null {
  const parts: string[] = [outDir, JSON.stringify(images), JSON.stringify(config)];
  for (const name of CONFIGS) {
    const key = existsSync(join(dir, name)) ? pureKey(dir, name) : "none";
    if (key === null) return null;
    parts.push(key);
  }
  for (const col of Object.values(config.collections)) parts.push(folderKey(dir, (col.file ?? col.dir)!));
  // beside them, the trailing slash of the addresses and the app's highlighter
  let highlighter: string | null = null;
  try {
    highlighter = Bun.resolveSync("highlight.js/package.json", dir);
  } catch {}
  for (const file of [join(dir, ".borgo/site.json"), highlighter]) parts.push(textOf(file) ?? "none");
  return memoDigest(...parts);
}

const textOf = (file: string | null): string | null => {
  try {
    return file === null ? null : readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

// renders every collection; the names of the search indexes it wrote into
// outDir. `config`: the collections as the build read them. With it, a
// rebuild of borgo dev that changed nothing of theirs renders nothing
export async function buildContent(images: Record<string, StaticImage>, outDir: string, dir = process.cwd(), timeout = 120_000, config: ContentConfig | null = null): Promise<string[]> {
  if (!config) return renderContent(images, outDir, dir, timeout);
  const built = () => memoDigest(textOf(join(dir, BUILT_CONTENT)));
  const render = async () => ({ files: await renderContent(images, outDir, dir, timeout), built: built() });
  const kept = await keptAnswer(dir, "content", () => contentKey(config, images, outDir, dir), render);
  // what it wrote is still there, as it wrote it
  if (kept.built === built() && kept.files.every((name) => existsSync(join(dir, outDir, name)))) return kept.files;
  return (await render()).files;
}

async function renderContent(images: Record<string, StaticImage>, outDir: string, dir: string, timeout: number): Promise<string[]> {
  const started = performance.now();
  const marker = `borgo-content-${crypto.randomUUID()}`;
  const input: WorkerInput = { marker, images, outDir };
  const inputPath = join(dir, ".borgo", `content-input-${process.pid}.json`);
  writeFileSync(inputPath, JSON.stringify(input));
  let out: string;
  let err: string;
  let code: number;
  try {
    const proc = Bun.spawn([process.execPath, WORKER, inputPath], { windowsHide: true, cwd: dir, stdout: "pipe", stderr: "pipe", timeout });
    [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (proc.signalCode) throw new Error(`content.ts did not finish in ${timeout / 1000}s - a timer or a connection left open in it, or in what it imports, keeps it running`);
  } finally {
    rmSync(inputPath, { force: true });
  }
  const parts = out.split(marker);
  if (code !== 0 || parts.length !== 3) throw new Error(`content.ts did not load:\n${err.trim() || out.trim().slice(0, 400)}`);
  const answer = JSON.parse(parts[1]!) as WorkerAnswer;
  if (!answer.ok) {
    if (answer.problems) throw new ContentRefused(answer.problems);
    throw new Error(`content.ts: ${answer.message}`);
  }
  for (const note of answer.notes) console.warn(`  ${c.yellow("!")} ${note}`);
  const counted = Object.entries(answer.counts).map(([name, n]) => `${name} ${n}`).join(", ");
  console.log(`  ${c.sage(g.ok)} content ${c.dim(`${g.dot} ${counted} ${g.dot} ${fmtMs(performance.now() - started)}`)}`);
  return answer.files;
}

export const hasContent = (dir = process.cwd()) => existsSync(join(dir, CONTENT_FILE));
