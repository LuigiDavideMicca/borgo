// content.ts, from the build's side: the folders it names, read before the
// images are made, so the images beside the Markdown are made with the rest;
// then the content worker, in a process of its own, with what they became.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAppModule } from "./app-module";
import { c, fmtMs, g } from "./colors";
import { checkContentShape, type ContentConfig } from "./content";
import { CONTENT_FILE, ContentRefused, contentImagePaths } from "./content-build";
import { BUILT_CONTENT_PATH as BUILT_CONTENT } from "./content-runtime";
import type { WorkerAnswer, WorkerInput } from "./content-worker";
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

// renders every collection; the names of the search indexes it wrote into outDir
export async function buildContent(images: Record<string, StaticImage>, outDir: string, dir = process.cwd(), timeout = 120_000): Promise<string[]> {
  const started = performance.now();
  const marker = `borgo-content-${crypto.randomUUID()}`;
  const input: WorkerInput = { marker, images, outDir };
  const inputPath = join(dir, ".borgo", `content-input-${process.pid}.json`);
  writeFileSync(inputPath, JSON.stringify(input));
  let out: string;
  let err: string;
  let code: number;
  try {
    const proc = Bun.spawn([process.execPath, WORKER, inputPath], { cwd: dir, stdout: "pipe", stderr: "pipe", timeout });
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
