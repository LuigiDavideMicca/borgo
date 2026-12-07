import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// An app file read at build in a process of its own: a dev rebuild after an
// edit must not get the module the first build imported, and a list computed
// from content files is computed again. `pick` is an expression over `m`, the
// module; its JSON is what comes back. null when the file is not there.
export async function readAppModule(dir: string, name: string, pick: string, timeout = 30_000): Promise<{ value: unknown } | null> {
  const file = join(dir, name);
  if (!existsSync(file)) return null;
  // between two markers: the file and what it imports print on this stdout too, before and after
  const marker = `borgo-module-${crypto.randomUUID()}`;
  const script =
    `const m = await import(${JSON.stringify(pathToFileURL(file).href)});` +
    `process.stdout.write(${JSON.stringify(marker)} + JSON.stringify(${pick}) + ${JSON.stringify(marker)});`;
  // a timer left running in the file would hold the build forever
  const proc = Bun.spawn([process.execPath, "-e", script], { cwd: dir, stdout: "pipe", stderr: "pipe", timeout });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (proc.signalCode) throw new Error(`${name} did not finish in ${timeout / 1000}s - a timer or a connection left open in it, or in what it imports, keeps it running`);
  if (code !== 0) throw new Error(`${name} did not load:\n${err.trim()}`);
  const parts = out.split(marker);
  if (parts.length !== 3) throw new Error(`${name} did not load: it ended without a word${out.trim() ? `, after printing ${out.trim().slice(0, 200)}` : ""}`);
  return { value: JSON.parse(parts[1]!) };
}
