// An app written in a folder of its own, built, and served by borgo start: Go's
// front, the render service and the api, on the loopback and on ports of its own.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freePorts, startEnv } from "../src/util";

const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
export const servable = existsSync(join(repo, "examples/tasks/node_modules/react"));

// what the browser shows once the late parts are in their places: on a busy machine any part may be late
export function settled(html: string): string {
  let out = html;
  for (const [all, plain, text, mark] of html.matchAll(/(?:<template>((?:(?!<template>).)*)<\/template>|<script type="application\/json">((?:(?!<\/script>).)*)<\/script>)<script[^>]*>\(function\(k,x\)(?:(?!<\/script>).)*\("(bl:[^"]+)"(?:,1)?\)<\/script>/gs)) {
    const inside = plain ?? (JSON.parse(text!) as string);
    const [open, close] = [`<!--${mark}-->`, `<!--/${mark}-->`];
    if (out.split(open).length !== 2) throw new Error(`${open} is not once in the page`);
    out = out.replace(all, "");
    out = out.slice(0, out.indexOf(open)) + inside + out.slice(out.indexOf(close) + close.length);
  }
  return out;
}

export type Served = Awaited<ReturnType<ReturnType<typeof builtApp>["serve"]>>;

// `modules`: a node_modules of its own, for what examples/tasks does not have
export function builtApp(name: string, files: Record<string, string>, fixed: Record<string, string>, modules?: string) {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string>) => {
    const all: Record<string, string | undefined> = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", SESSION_SECRET: `${name}-secret-0123456789abcdef`, NO_COLOR: "1", ...fixed };
    for (const one of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER_PROCESSES", "BORGO_RENDER", "BORGO_SSR", "BORGO_INTERNAL_KEY"]) delete all[one];
    // or borgo start starts itself again, and its pid is not the one here
    return { ...startEnv(process.env), ...all, NODE_ENV: "production", ...more };
  };
  // the server answers in this process's own loop, so a build beside it is waited for and not blocked on
  const run = async (args: string[]) => {
    const child = Bun.spawn(args, { cwd: dir, env: env({}), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(`${args.join(" ")} exited ${code}:\n${out}\n${err}`);
  };
  const stop = async (child: import("bun").Subprocess) => {
    if (child.exitCode !== null) return;
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGINT");
    await child.exited;
  };
  return {
    get dir() {
      return dir;
    },
    borgo: (...args: string[]) => run([process.execPath, CLI, ...args]),
    async make() {
      dir = mkdtempSync(join(repo, `examples/tasks/borgo-${name}-`));
      const mod = readFileSync(join(repo, "e2e/fixtures/ts-routes/go.mod"), "utf8").replace("tsroutesfixture", name.replaceAll("-", ""));
      for (const [path, body] of Object.entries({ "package.json": JSON.stringify({ name, private: true, type: "module" }), ...files, "go.mod": mod, "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }) })) {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), body);
      }
      if (modules) symlinkSync(modules, join(dir, "node_modules"), "junction");
      copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
      await run(["go", "mod", "tidy"]);
      await run([process.execPath, CLI, "build"]);
    },
    async serve(more: Record<string, string> = {}, warm = "/") {
      const [port, apiPort, renderPort] = await freePorts(3);
      const base = `http://127.0.0.1:${port}`;
      const child = Bun.spawn([process.execPath, CLI, "start"], { cwd: dir, env: env({ PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort), ...more }), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
      running.push(child);
      const app = {
        said: "",
        port: port!,
        renderPort: renderPort!,
        get: async (path: string, cookie = "", init: RequestInit = {}) => {
          const res = await fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(40_000), ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers } });
          const text = await res.text();
          return { status: res.status, headers: res.headers, cache: res.headers.get("x-borgo-cache"), text, main: /<main>.*<\/main>/s.exec(settled(text))?.[0] ?? "" };
        },
        // the cookies of a signed-in browser, with its form token, which its first page gives it
        login: async (as: string) => {
          const jar = async (from: Promise<{ headers: Headers }>) => (await from).headers.getSetCookie().map((one) => one.split(";")[0]!);
          const session = await jar(app.get(`/api/login/${as}`, "", { method: "POST" }));
          return [...new Set([...session, ...(await jar(app.get(warm, session.join("; "))))])].join("; ");
        },
        // until what the page is answered with is there: its first visits are drawn by react-dom
        kept: async (path: string) => {
          for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(200)) {
            const { cache } = await app.get(path);
            if (cache === "hit") return;
          }
          throw new Error(`${path} was never kept\n${app.said}`);
        },
        stop: () => (process.env.BORGO_TEST_SAID && console.log(app.said), stop(child)),
      };
      for (const stream of [child.stdout, child.stderr]) void (async () => {
        const decoder = new TextDecoder();
        for await (const chunk of stream) app.said += decoder.decode(chunk, { stream: true });
      })();
      for (const deadline = Date.now() + 40_000; ; await Bun.sleep(150)) {
        if (await app.get("/readyz").then((one) => one.status === 200, () => false)) break;
        if (Date.now() > deadline || child.exitCode !== null) throw new Error(`not ready\n${app.said}`);
      }
      // the renderer is loaded by the first page, which react-dom draws
      await app.get(warm);
      await Bun.sleep(1_500);
      return app;
    },
    async clean() {
      for (const child of running) await stop(child);
      // (the link first, and never what it leads to)
      if (modules && dir && existsSync(join(dir, "node_modules"))) (process.platform === "win32" ? rmdirSync : unlinkSync)(join(dir, "node_modules"));
      for (let i = 0; dir && existsSync(dir) && i < 40; i++) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          await Bun.sleep(250);
        }
      }
    },
  };
}
