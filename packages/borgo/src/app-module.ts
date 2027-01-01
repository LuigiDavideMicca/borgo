import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { keptAnswer, pureKey } from "./dev-memo";

// An app file read at build in a process of its own: a dev rebuild after an
// edit must not get the module the first build imported, and a list computed
// from content files is computed again. `pick` is an expression over `m`, the
// module; its JSON is what comes back. null when the file is not there.
// the build asks for all of them at once, and each is a bun of its own
const READ_AT_ONCE = 4;

// bun 1.5 ends a program whose top-level await nothing is left to settle,
// with this code and a warning: before it, the same file was waited on until
// the timeout. The warning is asked for too - 13 may be the file's own exit
export const neverSettled = (code: number | null, stderr: string): boolean => code === 13 && stderr.includes("unsettled top-level await");

let reading = 0;
const queued: Array<() => void> = [];

export async function readAppModule(dir: string, name: string, pick: string, timeout = 30_000): Promise<{ value: unknown } | null> {
  if (!existsSync(join(dir, name))) return null;
  // under borgo dev, a file whose answer cannot have changed is not asked again (dev-memo.ts)
  return keptAnswer(dir, `${name}\n${pick}`, () => pureKey(dir, name), () => readApart(dir, name, pick, timeout));
}

async function readApart(dir: string, name: string, pick: string, timeout: number): Promise<{ value: unknown }> {
  const file = join(dir, name);
  // between two markers: the file and what it imports print on this stdout too, before and after
  const marker = `borgo-module-${crypto.randomUUID()}`;
  const script =
    `const m = await import(${JSON.stringify(pathToFileURL(file).href)});` +
    `process.stdout.write(${JSON.stringify(marker)} + JSON.stringify(${pick}) + ${JSON.stringify(marker)});`;
  if (reading >= READ_AT_ONCE) await new Promise<void>((resolve) => queued.push(resolve));
  else reading++;
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  let out: string, err: string, code: number;
  try {
    // a timer left running in the file would hold the build forever
    proc = Bun.spawn([process.execPath, "-e", script], { windowsHide: true, cwd: dir, stdout: "pipe", stderr: "pipe", timeout });
    [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  } finally {
    // the place goes to the next in line, or back
    const next = queued.shift();
    if (next) next();
    else reading--;
  }
  if (proc.signalCode) throw new Error(`${name} did not finish in ${timeout / 1000}s - a timer or a connection left open in it, or in what it imports, keeps it running`);
  if (neverSettled(code, err)) throw new Error(`${name} did not finish - it waits, at its top level, on something that can never answer`);
  if (code !== 0) throw new Error(`${name} did not load:\n${err.trim()}`);
  const parts = out.split(marker);
  if (parts.length !== 3) throw new Error(`${name} did not load: it ended without a word${out.trim() ? `, after printing ${out.trim().slice(0, 200)}` : ""}`);
  return { value: JSON.parse(parts[1]!) };
}
