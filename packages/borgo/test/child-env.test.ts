// Two bugs from building 0.30, pinned where the repo pins orchestration: in
// the helper when there is one, in the source when the behaviour lives in a
// closure no test can reach without running the whole dev loop.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { frontTopology, renderEnv, withoutRenderEnv } from "../src/util";

const source = (file: string) => readFileSync(join(import.meta.dir, "../src", file), "utf8").replaceAll("\r\n", "\n");

// borgo start and borgo export make their own process the render service and
// then spread process.env into the go binary: every go child carried
// BORGO_RENDER=1 and the render port. Inert only while go reads neither name
describe("a go child is not handed the render half's switches", () => {
  test("withoutRenderEnv takes the two render switches and nothing else", () => {
    const topology = frontTopology({ API_PORT: "9000", BORGO_RENDER_PORT: "9100" });
    const env: Record<string, string> = { PATH: "/bin", SESSION_SECRET: "s", ...renderEnv(topology) };
    const child = withoutRenderEnv(env);
    expect(child.BORGO_RENDER).toBeUndefined();
    expect(child.BORGO_RENDER_PORT).toBeUndefined();
    // the key and the api port are go's too, and the app's own env is the app's
    expect(child.BORGO_INTERNAL_KEY).toBe(topology.key);
    expect(child.API_PORT).toBe("9000");
    expect(child.PATH).toBe("/bin");
    expect(child.SESSION_SECRET).toBe("s");
    // and the process's own environment is left as it was
    expect(env.BORGO_RENDER).toBe("1");
  });

  test("borgo start and borgo export spawn go from it", () => {
    expect(source("cli.ts")).toContain("...withoutRenderEnv(process.env),\n          ...goFrontEnv(topology),");
    expect(source("export.ts")).toContain("env: exportApiEnv(process.env, apiPort, frontPort, i18n ?? null),");
    expect(source("export.ts")).toContain("...withoutRenderEnv(env),\n    API_PORT: String(apiPort),");
  });
});

// The render service runs on the bun that runs the CLI: borgo dev spawns
// process.execPath, borgo start and borgo export are it. A spawn of "bun"
// asks PATH, which on Windows found ~/.bun/bin's 1.4.2 while the shell's
// bun was 1.4.5 - nothing in borgo may ask PATH for a bun to run
describe("the bun borgo runs is the bun that runs borgo", () => {
  test("borgo dev spawns the render service with process.execPath", () => {
    expect(source("dev.ts")).toContain("Bun.spawn([process.execPath, serverEntry], {");
  });

  test("no source spawns a bun found on PATH", () => {
    for (const file of ["build.ts", "cli.ts", "dev.ts", "export.ts", "util.ts", "server.ts", "app-module.ts", "env-app.ts"]) {
      expect(source(file), file).not.toMatch(/spawn(Sync)?\(\s*\[\s*["']bun["']/);
    }
  });
});

// Every hot restart printed "the front server exited on its own (143)": the
// exit handler asks whether the dying process is still the render service,
// and startFront killed it while frontProc still pointed at it. The one
// message that means the render service really died was being printed for a
// kill the same function had just sent.
describe("a restart borgo dev asked for is not reported as a crash", () => {
  test("the render service is detached before it is killed, as the api is", () => {
    const dev = source("dev.ts");
    expect(dev).toContain("const previous = frontProc;\n    frontProc = null;\n    previous?.kill();\n    await previous?.exited;");
    // the guard the detaching feeds, which is what stays silent for it
    expect(dev).toContain("if (frontProc !== proc) return;");
    // the api's restart already did this; the two must not drift apart again
    expect(dev).toContain("const previous = goProc;\n    goProc = null;");
  });
});

// borgo start's own order and stop, pinned where they live (hunt 3)
describe("borgo start", () => {
  const cli = source("cli.ts");
  const start = cli.slice(cli.indexOf('case "start"'), cli.indexOf('case "export"'));

  // the front indexes public/ at boot: started before a rebuild, it served
  // every new asset as one it had not vouched for
  test("the go front starts after the rebuild", () => {
    expect(start.indexOf("await build();")).toBeGreaterThan(-1);
    expect(start.indexOf("apiProc = Bun.spawn([bin]")).toBeGreaterThan(start.indexOf("await build();"));
  });

  // installed after the rebuild, a stop during it was the default action:
  // exit 143, which an on-failure supervisor restarts (found by the verifier)
  test("the stop is handled from before the rebuild", () => {
    expect(start.indexOf('process.on("SIGTERM", stop);')).toBeGreaterThan(-1);
    expect(start.indexOf('process.on("SIGTERM", stop);')).toBeLessThan(start.indexOf("await build();"));
  });

  // exiting on the first signal dropped every request in flight, and in a
  // container took the front's drain with it
  test("a stop is passed on and waited for, and a second one insists", () => {
    const stop = start.slice(start.indexOf("const stop = () => {"), start.indexOf('process.on("SIGINT", stop);'));
    expect(stop).toContain('apiProc.kill("SIGTERM");');
    expect(stop).toContain("apiProc.exited.then(() => process.exit(0));");
    expect(stop.indexOf("if (stopping || !apiProc) {")).toBeLessThan(stop.indexOf("stopping = true;"));
    expect(stop).toContain('apiProc?.kill("SIGKILL");');
    // the first signal does not exit on its own
    const first = stop.slice(stop.indexOf("stopping = true;"));
    expect(first).not.toMatch(/^\s*process\.exit\(0\);/m);
  });
});
