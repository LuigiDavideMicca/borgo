// Real libraries through the renderer (sonner, Radix, react-aria-components, swr, react-hook-form, zustand,
// jotai). Their packages are not dependencies of this repository: ./libraries is an app of its own, and this
// file skips itself until `bun install` has been run there - the scheduled react-release job of
// .github/workflows/ci.yml does it, with the react it is testing.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TRY_REACT } from "./run";

const dir = fileURLToPath(new URL("./libraries/", import.meta.url));
const installed = existsSync(dir + "node_modules/sonner");

test.skipIf(!installed)("every library case is react-dom/server's bytes", async () => {
  const proc = Bun.spawn([process.execPath, ...TRY_REACT, dir + "program.tsx"], { cwd: dir, env: { ...process.env, NODE_ENV: "production" }, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), 120_000);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  const line = out.split("\n").findLast((l) => l.startsWith("RESULT "));
  if (code !== 0 || !line) throw new Error(`exited ${code}\n${out.slice(-2000)}\n${err.slice(-2000)}`);
  const r = JSON.parse(line.slice(7)) as { react: string; shape: string | null; results: { name: string; outcome: string }[] };
  // on a react the renderer is not pinned to, this is the report the job exists for
  expect(r.shape).toBeNull();
  expect(r.results.filter((x) => x.outcome !== "identical")).toEqual([]);
  expect(r.results.length).toBe(6);
}, 130_000);
