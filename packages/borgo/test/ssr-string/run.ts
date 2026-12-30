// The renderer is compared with react-dom/server's PRODUCTION build, which is what `borgo start` runs:
// react picks its build from NODE_ENV when it is first loaded, `bun test` runs every file in one process
// with NODE_ENV=test, and the development build writes other bytes (data-msg on a failed boundary) and
// warns on half the corpus. So each comparison is a program under ./programs, run here in a process of its
// own with NODE_ENV=production, or with what `env` says (borgo dev draws beside the development build); it prints one RESULT line and the test file asserts on it.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// the react being tried is one of the pinned, for the job that tries it: try-react.ts
export const TRY_REACT = process.env.BORGO_SSR_TRY_REACT === "1" ? ["--preload", fileURLToPath(new URL("./try-react.ts", import.meta.url))] : [];

export async function program(name: string, args: string[] = [], env: Record<string, string> = {}, timeoutMs = 240_000): Promise<any> {
  const file = fileURLToPath(new URL(`./programs/${name}`, import.meta.url));
  const proc = Bun.spawn([process.execPath, ...TRY_REACT, existsSync(file + ".tsx") ? file + ".tsx" : file + ".ts", ...args], {
    env: { ...process.env, NODE_ENV: "production", ...env },
    windowsHide: true,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  const line = out.split("\n").findLast((l) => l.startsWith("RESULT "));
  if (code !== 0 || !line) throw new Error(`program ${name} exited ${code}\n${out.slice(-2000)}\n${err.slice(-2000)}`);
  return JSON.parse(line.slice(7));
}
// BORGO_SSR_FULL=1: the fuzzers at the counts the scheduled job runs them at
export const FULL = process.env.BORGO_SSR_FULL === "1";
