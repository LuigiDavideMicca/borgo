// Several visitors of one tenant wait for one fill of a kept component, and the
// one it was begun for leaves: with them goes the name the front called their
// tenant by. The others are drawn it, and it is kept. Rest: keep-store.test.tsx.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freePorts, startEnv } from "../src/util";

const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
setDefaultTimeout(60_000);

const APP: Record<string, string> = {
  "package.json": `{"name":"keep-tenant","private":true,"type":"module"}`,
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }),
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "keeptenant/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Public struct { Name string \`json:"name"\` }
type Private struct { Key string }

//borgo:tenant
func whose(ctx context.Context, host string) (borgo.Tenant[Public, Private], error) {
	id, _, _ := strings.Cut(strings.ReplaceAll(host, ".0.0.1", "x"), ".")
	return borgo.Tenant[Public, Private]{ID: id, Origin: "http://" + host, Public: Public{id}}, nil
}

//borgo:tenant-by-id
func byID(ctx context.Context, id string) (borgo.Tenant[Public, Private], error) {
	return borgo.Tenant[Public, Private]{ID: id, Origin: "http://" + id + ".localhost", Public: Public{id}}, nil
}

var asked atomic.Int64

//borgo:route GET /api/slow
func slow(w http.ResponseWriter, r *http.Request) {
	time.Sleep(500 * time.Millisecond)
	borgo.JSON(w, http.StatusOK, asked.Add(1))
}
`,
  "lib/kept.tsx": `import { keep } from "borgo-framework/keep";
export const Slow = keep("slow", { revalidate: 3600 }, async (_: object, { api, tenant }) => <p>{tenant.id} {await api("GET /api/slow")} {await api("GET /api/slow")}</p>);
`,
  "pages/index.tsx": `import { Slow } from "../lib/kept";\nexport const hydrate = false;\nexport default () => <main><Slow /></main>;\n`,
  "pages/first.tsx": `export const hydrate = false;\nexport default () => <main>first</main>;\n`,
};

describe.skipIf(!able)("a visitor who leaves", () => {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string>) => {
    const all: Record<string, string | undefined> = { ...process.env, ...startEnv(process.env) };
    for (const name of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER", "BORGO_SSR", "BORGO_ENGINE", "BORGO_INTERNAL_KEY"]) delete all[name];
    return { ...all, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_RENDER_PROCESSES: "1", BORGO_CSRF: "0", SESSION_SECRET: "keep-tenant-0123456789abcdefghijklmn", NO_COLOR: "1", ...more };
  };
  const run = (args: string[]) => {
    const done = Bun.spawnSync(args, { cwd: dir, env: env({ BORGO_ENGINE: "2" }), stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    if (done.exitCode !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  };
  const stop = async (child: import("bun").Subprocess) => {
    if (child.exitCode !== null) return;
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGINT");
    await child.exited;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-keep-tenant-"));
    const mod = readFileSync(join(repo, "e2e/fixtures/ts-routes/go.mod"), "utf8").replace("tsroutesfixture", "keeptenant");
    for (const [path, body] of Object.entries({ ...APP, "go.mod": mod })) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    run(["go", "mod", "tidy"]);
    run([process.execPath, CLI, "build"]);
  }, 300_000);
  afterAll(async () => {
    for (const child of running) await stop(child);
    for (let i = 0; dir && existsSync(dir) && i < 40; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        await Bun.sleep(250);
      }
    }
  }, 60_000);

  test("takes neither the others who wait nor the copy along", async () => {
    const [port, apiPort] = await freePorts(2);
    const log = () => readFileSync(join(dir, "out.log"), "utf8") + readFileSync(join(dir, "err.log"), "utf8");
    const child = Bun.spawn([process.execPath, CLI, "start"], { cwd: dir, env: env({ BORGO_ENGINE: "2", PORT: String(port), API_PORT: String(apiPort) }), stdin: "ignore", stdout: Bun.file(join(dir, "out.log")), stderr: Bun.file(join(dir, "err.log")), windowsHide: true });
    running.push(child);
    const get = (path: string, tenant = "acme", signal = AbortSignal.timeout(20_000)) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { host: `${tenant}.localhost` }, signal });
    const main = async (path: string, tenant?: string, signal?: AbortSignal) => /<main>.*<\/main>/s.exec((await (await get(path, tenant, signal)).text()).replaceAll("<!-- -->", ""))?.[0];
    for (const deadline = Date.now() + 40_000; !(await get("/readyz").then((res) => res.ok, () => false)); await Bun.sleep(150)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`not ready\n${log()}`);
    }
    await main("/first");
    await Bun.sleep(1_500);
    const leaves = new AbortController();
    const first = main("/", "acme", leaves.signal).catch(() => "left");
    await Bun.sleep(150);
    const others = [main("/"), main("/")];
    await Bun.sleep(150);
    leaves.abort();
    expect(await first).toBe("left");
    const [one, two] = await Promise.all(others);
    expect(one).toMatch(/^<main><p>acme \d+ \d+<\/p><\/main>$/);
    expect(two).toBe(one!);
    // kept, with no rest; another tenant's is its own
    expect(await main("/")).toBe(one!);
    expect(await main("/", "globex")).toMatch(/^<main><p>globex /);
    expect(log()).not.toMatch(/E4210|8 MiB/);
    await stop(child);
  });
});
