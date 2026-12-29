#!/usr/bin/env bun
// GET /api/hello in Go and in TypeScript, in one borgo app, asked in turns:
// what a route pays for being written in api/*.ts. Beside run.ts and not in
// it, whose scenarios are the ones every framework implements.
//
//   bun bench/ts-route.ts [flags of bench/tools/pair]
import { join } from "node:path";
import { appsDir, repoRoot } from "./lib/paths";
import { loadManifest, resolveArgv, resolveEnv } from "./lib/manifest";
import { installCleanupHooks, killTree, run, spawnServer } from "./lib/proc";

const cwd = join(appsDir(), "borgo");
const manifest = loadManifest(cwd);
const ports = { port: 43000, apiPort: 43501 };
installCleanupHooks();
for (const argv of [manifest.install!, ...manifest.build!]) {
  const done = await run(argv, { cwd, timeoutMs: 300_000 });
  if (done.code !== 0) throw new Error(`${argv.join(" ")}: ${done.stdout}\n${done.stderr}`);
}
const server = spawnServer(resolveArgv(manifest.start!, ports), { cwd, env: resolveEnv(manifest, ports) });
try {
  const base = `http://127.0.0.1:${ports.port}/api`;
  for (const deadline = Date.now() + 60_000; ; await Bun.sleep(100)) {
    if (await fetch(`${base}/hello-ts`).then((res) => res.ok, () => false)) break;
    if (Date.now() > deadline) throw new Error("the borgo app never answered");
  }
  const measured = await run(["go", "run", "./bench/tools/pair", ...process.argv.slice(2), `${base}/hello`, `${base}/hello-ts`], { cwd: repoRoot(), timeoutMs: 600_000 });
  console.log(measured.stdout + measured.stderr);
} finally {
  killTree(server.pid);
}
