#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildAssets,
  debugEnabled,
  readBuildImages,
  rebuildBeforeServing,
  reportBuildFailure,
  tailwindFlagNotice,
  warnDeadRoutes,
  type BuildResult,
} from "./build";
import { banner, c, fmtMs, g } from "./colors";
import { exportArgv, parseInitArgv, unknownArg } from "./deploy";
import { registerImageImports } from "./images-build";
import { goBinName, runBorgogen, startEnv, startNeedsReexec } from "./util";
import { GO_MISSING, goBuildBeside, goBuildWasRefused, hasGo } from "./go-build";

const command = process.argv[2];

// the stylesheet's first import decides whether Tailwind compiles it (2.0).
// The flag is still taken, so that a script written for 1.x runs, and says
// once that it does nothing: a child that inherits the mark stays quiet
const tailwindNotice = tailwindFlagNotice(process.argv);
if (tailwindNotice && process.env.BORGO_TAILWIND !== "1") {
  process.env.BORGO_TAILWIND = "1";
  console.warn(`  ${c.terracotta(g.change)} ${tailwindNotice}`);
}

const debug = debugEnabled(process.argv);

// an unknown flag is refused, not ignored: a build that ignores it exits 0
// having done something other than what was asked
// export's one valued option is taken off before the check every command gets
const exportArgs = command === "export" ? exportArgv(process.argv.slice(3)) : null;
const badArg = exportArgs?.ok === false ? exportArgs.reason : unknownArg(command, process.argv.slice(3).filter((arg) => !exportArgs?.ok || exportArgs.rest.includes(arg)));
if (badArg) {
  console.log(`\n  ${banner(command)}\n`);
  console.log(`  ${c.red(g.err)} ${badArg}`);
  console.log(`  usage: borgo ${command} [--tailwind]\n`);
  process.exit(1);
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} kB`;

async function build(dev = false): Promise<BuildResult> {
  try {
    return await buildAssets(dev);
  } catch (error) {
    reportBuildFailure(error, debug);
    process.exit(1);
  }
}

// serve() builds on its own when it finds a tree it cannot serve
async function framed<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    reportBuildFailure(error, debug);
    process.exit(1);
  }
}

async function assetLine(path: string, note = "") {
  const file = Bun.file(path);
  if (!(await file.exists())) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const gzip = Bun.gzipSync(bytes).length;
  const label = note ? c.dim(note) : c.dim(`gzip: ${kb(gzip)}`);
  console.log(`  ${c.sage(g.ok)} ${path.padEnd(40)} ${kb(bytes.length).padStart(9)} ${label}`);
}

// `start` runs itself again below for the same reason and two more. These run
// again only where an env file depends on the mode: with no NODE_ENV bun read
// .env.development, and its values went into the bundle of production
if ((command === "build" || command === "export" || command === "mirror") && !process.env.NODE_ENV?.trim()) {
  if (existsSync(".env.development") || existsSync(".env.production")) {
    const { envOutsideFiles } = await import("./dev");
    const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], {
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
      env: { ...(await envOutsideFiles(process.cwd(), process.env)), NODE_ENV: "production" },
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
    process.exit(await child.exited);
  }
}

switch (command) {
  case "dev": {
    // ./server (in `start`) must stay lazy: it resolves the app's react at
    // module scope, and a bare `borgo` outside a project must keep working
    const { dev } = await import("./dev");
    await framed(dev);
    break;
  }

  case "build": {
    const t0 = performance.now();
    console.log(`\n  ${banner("build")}\n`);

    if (!hasGo()) {
      console.error(`  ${c.red(g.err)} ${GO_MISSING}`);
      process.exit(1);
    }
    if (!(await runBorgogen())) process.exit(1);
    const bin = `dist/${goBinName()}`;
    const goBuild = goBuildBeside(bin);
    const { assets, names, fonts, preloaded, clientAssets } = await build();
    const rel = (p: string) => p.replaceAll("\\", "/").replace(/^.*?(public\/assets\/)/, "$1");
    const bySize = (a: { kind: string; size: number }, b: { kind: string; size: number }) =>
      a.kind === b.kind ? b.size - a.size : a.kind === "entry-point" ? -1 : 1;
    for (const asset of assets.sort(bySize)) {
      await assetLine(rel(asset.path), asset.kind === "entry-point" ? "entry (runtime + react)" : "");
    }
    for (const asset of clientAssets.sort(bySize)) {
      await assetLine(rel(asset.path), asset.kind === "entry-point" ? "client entry" : "");
    }
    if (names["style.css"]) await assetLine(`public/assets/${names["style.css"]}`);
    for (const name of fonts) {
      await assetLine(`public/assets/${name}`, name.endsWith(".css") ? "" : preloaded.includes(name) ? "font, preloaded" : "font");
    }

    if (!(await goBuild.finish())) {
      console.error(`  ${c.red(g.err)} go build failed`);
      process.exit(1);
    }
    const binSize = Bun.file(bin).size;
    console.log(`  ${c.sage(g.ok)} ${bin.padEnd(28)} ${kb(binSize).padStart(9)} ${c.dim("go front binary")}`);
    console.log(`\n  done in ${c.bold(fmtMs(performance.now() - t0))}`);
    console.log(
      `  ${c.dim(`${g.dot} restart borgo start to serve this build ${g.dot} a server left running holds the previous document, whose assets are gone`)}\n`,
    );
    break;
  }

  case "start": {
    // two values only the LAUNCH environment can carry, so a missing one
    // re-execs with both set. bun sizes its fetch pool at boot (default 256)
    // and every loader call in flight holds a slot - measured to halve the
    // throughput of pages that wait on a slow route; NODE_ENV picks the
    // react build AND the jsx transform, and assigning it from module code is
    // too late for the transform - the mismatch renders as a crash, not as a
    // warning. The deployments borgo writes already set both.
    if (startNeedsReexec(process.env)) {
      const { envOutsideFiles } = await import("./dev");
      const outside = await envOutsideFiles(process.cwd(), process.env);
      // not the bin shim: killing a shim leaves the real server on the port
      const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], {
        stdout: "inherit",
        stderr: "inherit",
        stdin: "inherit",
        env: {
          ...outside,
          ...startEnv(process.env),
          // a hard kill delivers no signal on windows, and the api's own
          // watchdog only watches the child
          BORGO_SUPERVISOR_PID: String(process.pid),
        },
      });
      // exit with the child's own code so a restart policy sees the truth
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.on(signal, () => child.kill(signal));
      }
      process.exit(await child.exited);
    }
    // an intentional stop must exit 0, or a supervisor restart-loops; the
    // flag wins the race when the signal reaches the child first. The
    // first signal is passed on and this process stays - it renders the
    // pages the requests in flight are waiting for - until the front has
    // drained them within BORGO_SHUTDOWN_TIMEOUT: exiting at once dropped
    // every request in flight, and in a container, where this is pid 1,
    // took the front's drain with it (found by hunt 3). A second signal
    // is the operator insisting. Installed before anything is awaited: a
    // stop during the rebuild, or during the imports before it, with no
    // front yet, was the default action and exit 143 (found by the
    // verifiers of that fix)
    let apiProc: import("bun").Subprocess | null = null;
    let stopping = false;
    // every render service answers under this one stamp: the front reads a new
    // one as a restart, and asks for the route table again
    const boot = Date.now();
    const stop = () => {
      if (stopping || !apiProc) {
        apiProc?.kill("SIGKILL");
        process.exit(0);
      }
      stopping = true;
      apiProc.kill("SIGTERM");
      apiProc.exited.then(() => process.exit(0));
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);

    // the env's pid, never process.ppid: a server started with nohup from a
    // shell that then exits must keep serving. A false death here exits 0 and
    // `Restart=on-failure` does not restart a clean exit - the site is down.
    const supervisor = Number(process.env.BORGO_SUPERVISOR_PID);
    const { watchParent } = await import("./parent-watch");
    watchParent(supervisor, () => process.exit(0), 2_000, "BORGO_SUPERVISOR_PID")?.unref();

    // this process is the render service: a bun below the floor is named
    // here, where a bin shim's bun would otherwise run unnoticed
    const { renderBunWarning } = await import("./doctor");
    const oldBun = renderBunWarning();
    if (oldBun) console.error(`  ${c.yellow("!")} ${oldBun}`);

    // the go binary answers the public port, this process is its render
    // service, and the boot key travels from here to both halves
    const { freePorts, frontTopology, goFrontEnv, renderEnv, renderProcesses, resolveRenderPort, withoutRenderEnv } = await import("./util");
    // the render port, resolved once here for both halves: a free one, or the
    // one named - refused when something already answers there. A fixed
    // default was where two apps on one machine met, every page a 403
    let others: number[] = [];
    try {
      const processes = renderProcesses(process.env);
      process.env.BORGO_RENDER_PORT = String(await resolveRenderPort(process.env));
      if (processes > 1) {
        // one more than needed: the first one's may be among them, free again
        const own = Number(process.env.BORGO_RENDER_PORT);
        others = (await freePorts(processes)).filter((port) => port !== own).slice(0, processes - 1);
      }
    } catch (error) {
      console.error(`  ${c.red(g.err)} ${(error as Error).message}`);
      process.exit(1);
    }
    const topology = frontTopology(process.env);
    topology.otherRenderPorts = others;
    Object.assign(process.env, renderEnv(topology));

    // --front-only meant "the front server is here, the api is elsewhere".
    // The go binary is the front now, and this process is the render service
    // behind it on loopback - so skipping the child leaves a renderer with no
    // front, listening where nothing outside this machine can reach it. A
    // split deployment needs the go host to name a render service it can
    // reach, which is a deploy shape phase 1 has not wired yet: refused here
    // rather than started as something that cannot serve a request
    if (process.argv.includes("--front-only")) {
      console.error(
        `  ${c.red(g.err)} --front-only is not available in this topology\n` +
          `  the go binary answers the public port and this process renders behind it;\n` +
          `  running only the renderer would bind loopback with no front in front of it.\n` +
          `  a split deployment is not wired yet - run \`borgo start\` on one host for now`,
      );
      process.exit(1);
    }

    // the rebuild comes before the go front starts: the front indexes
    // public/ at boot, and a rebuild after it served every new asset as one
    // it had not vouched for - no-cache, from disk, for the process's whole
    // life (found by hunt 3)
    // BORGO_STATIC belongs to `borgo export`: inherited, every rebuild here
    // would be an export build and the next boot would rebuild again, forever
    delete process.env.BORGO_STATIC;

    // a stamp that cannot be read is not a licence to serve
    const rebuildWhy = rebuildBeforeServing();
    if (rebuildWhy) {
      console.log(`  ${c.terracotta(g.change)} ${rebuildWhy} ${c.dim("- rebuilding for production")}`);
      const rebuildStarted = performance.now();
      await build();
      console.log(`  ${c.sage(g.ok)} built in ${c.bold(fmtMs(performance.now() - rebuildStarted))}`);
    } else {
      const { restampBuiltWorker } = await import("./pwa");
      restampBuiltWorker();
    }

    {
      const bin = `dist/${goBinName()}`;
      if (!existsSync(bin)) {
        console.error(`  ${c.red(g.err)} ${bin} not found - run \`borgo build\` first`);
        process.exit(1);
      }
      if (goBuildWasRefused(bin)) {
        console.error(
          `  ${c.red(g.err)} the last \`borgo build\` failed at its Go side: ${bin} is from the build before, and the pages may not be\n` +
            `  run \`borgo build\` again, and start it once it succeeds`,
        );
      }

      // the other render services, when BORGO_RENDER_PROCESSES asks for them.
      // One that ends takes the app with it, as this one ending does: what
      // restarts borgo start brings all of them back
      const renders = others.map((port) => {
        const child = Bun.spawn([process.execPath, join(import.meta.dir, "render-process.ts")], {
          stdout: "inherit",
          stderr: "inherit",
          env: {
            ...process.env,
            ...renderEnv({ ...topology, renderPort: port }),
            BORGO_RENDER_BOOT: String(boot),
            BORGO_PARENT_PID: String(process.pid),
          },
        });
        child.exited.then((code) => {
          if (stopping) return;
          console.error(`  ${c.red(g.err)} a render process exited (${child.signalCode ?? code})`);
          // nothing drains without it: the front goes too
          apiProc?.kill("SIGKILL");
          process.exit(code || 1);
        });
        return child;
      });
      process.on("exit", () => {
        for (const child of renders) child.kill("SIGKILL");
      });

      // the api watches this pid: a force-killed start leaves no orphan
      apiProc = Bun.spawn([bin], {
        stdout: "inherit",
        stderr: "inherit",
        env: {
          ...withoutRenderEnv(process.env),
          ...goFrontEnv(topology),
          BORGO_PARENT_PID: String(process.pid),
        },
      });
      apiProc.exited.then((code) => {
        if (stopping) return;
        console.error(`  ${c.red(g.err)} go front exited (${code})`);
        process.exit(code);
      });
    }

    // before any page is imported: a module is loaded once, and an image loaded without it is a path
    registerImageImports(readBuildImages);
    // `borgo build` printed these on a machine this operator may never have seen
    try {
      const manifest = pathToFileURL(join(process.cwd(), ".borgo/routes.gen.tsx")).href;
      const { routes } = (await import(manifest)) as { routes: Array<{ pattern: string; file: string }> };
      warnDeadRoutes(routes.map(({ pattern, file }) => ({ pattern, file })));
    } catch {
      // serve() reports a missing or broken manifest
    }

    const { serve } = await import("./server");
    await framed(() => serve({ dev: false, boot }));
    break;
  }

  case "mirror": {
    // the go binary alone, as a mirror of another server's app (docs/mirror.md):
    // nothing is built or rendered here, and nothing of the app runs but the
    // front's code, which BORGO_MIRROR_OF turns into a cache in front of the origin
    console.log(`\n  ${banner("mirror")}\n`);
    if (!process.env.BORGO_MIRROR_OF) {
      console.error(`  ${c.red(g.err)} BORGO_MIRROR_OF is not set - name the origin this server mirrors, https://origin.example.com\n`);
      process.exit(1);
    }
    const bin = `dist/${goBinName()}`;
    if (!existsSync(bin)) {
      console.error(`  ${c.red(g.err)} ${bin} not found - run \`borgo build\` first`);
      process.exit(1);
    }
    const { withoutRenderEnv } = await import("./util");
    // the variables that would make it a front of a render service go: a
    // mirror renders nothing, and the go side refuses the two together
    const { BORGO_RENDER_URL: _url, BORGO_INTERNAL_KEY: _key, ...env } = withoutRenderEnv(process.env);
    // the binary watches this pid, as under start: a force-killed mirror leaves no orphan
    const mirror = Bun.spawn([bin], {
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
      env: { ...env, BORGO_PARENT_PID: String(process.pid) },
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => mirror.kill(signal));
    }
    process.exit(await mirror.exited);
  }

  case "export": {
    const { exportSite } = await import("./export");
    // framed like dev and start: the exporter's own carefully worded
    // refusals (a hostile prerender param, a throwing prerenderPaths) were
    // reaching the terminal as raw stack dumps instead of their message
    process.exit(await framed(() => exportSite({ language: exportArgs?.ok ? exportArgs.language : undefined })));
  }

  case "doctor": {
    const { doctor } = await import("./doctor");
    process.exit(await doctor());
  }

  case "pwa": {
    const { pwaInit } = await import("./pwa");
    const parsed = parseInitArgv(process.argv.slice(3), 0);
    if (!parsed.ok) {
      console.log(`\n  ${banner("pwa")}\n`);
      console.log(`  ${c.red(g.err)} ${parsed.reason}`);
      console.log(`  usage: borgo pwa init [--force]\n`);
      process.exit(1);
    }
    process.exit(pwaInit(parsed.force));
  }

  case "deploy": {
    const { deployInit } = await import("./deploy");
    const parsed = parseInitArgv(process.argv.slice(3), 1);
    if (!parsed.ok) {
      console.log(`\n  ${banner("deploy")}\n`);
      console.log(`  ${c.red(g.err)} ${parsed.reason}`);
      console.log(`  usage: borgo deploy init <caddy|nginx|systemd|compose|fly|cloudrun> [--force]\n`);
      process.exit(1);
    }
    process.exit(deployInit(parsed.target, parsed.force));
  }

  case "i18n": {
    const args = process.argv.slice(3).filter((arg) => arg !== "--tailwind");
    console.log(`\n  ${banner("i18n")}\n`);
    if (args.length !== 1 || args[0] !== "check") {
      console.log(`  ${c.red(g.err)} ${args[0] ? `unknown subcommand "${args[0]}"` : "missing subcommand"}`);
      console.log(`  usage: borgo i18n check\n`);
      process.exit(1);
    }
    const { readI18n } = await import("./build");
    const { checkMessageFiles } = await import("./i18n-server");
    const config = await framed(readI18n);
    if (!config) {
      console.log(`  ${c.red(g.err)} no i18n.ts here - it names the languages whose messages are checked\n`);
      process.exit(1);
    }
    const problems = checkMessageFiles(config);
    const width = Math.max(0, ...problems.map((p) => p.key.length));
    for (const p of problems) console.log(`  ${c.red(g.err)} ${p.lang.padEnd(6)} ${p.key.padEnd(width)}  ${c.dim(p.problem)}`);
    const files = config.languages.map((l) => `messages/${l}.json`).join(", ");
    console.log(
      problems.length
        ? `\n  ${c.red(g.err)} ${problems.length} problem(s) against ${config.defaultLanguage}\n`
        : `  ${c.sage(g.ok)} ${files} have the same keys and placeholders\n`,
    );
    process.exit(problems.length ? 1 : 0);
  }

  case "font": {
    const { fontCommand } = await import("./font-cli");
    process.exit(await fontCommand(process.argv.slice(3)));
  }

  case "indexnow": {
    const { indexNow } = await import("./indexnow");
    process.exit(await indexNow(process.argv.slice(3)));
  }

  case "migrate": {
    const { migrateCommand } = await import("./migrate-cli");
    process.exit(await migrateCommand(process.argv.slice(3)));
  }

  case "check": {
    const { check } = await import("./check");
    process.exit(await check(process.argv.slice(3)));
  }

  default: {
    console.log(`\n  ${banner()}\n\n  usage: borgo <dev|build|start|mirror|export|deploy|pwa|doctor|i18n|font|indexnow|migrate|check>\n`);
    // the banner answers --help and --version, which must not exit 1
    process.exit(!command || /^(-h|--help|-v|--version)$/.test(command) ? 0 : 1);
  }
}
