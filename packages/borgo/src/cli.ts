#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildAssets,
  debugEnabled,
  NO_PAGES,
  readBuildImages,
  rebuildBeforeServing,
  reportBuildFailure,
  tailwindFlagNotice,
  warnDeadRoutes,
  type BuildResult,
} from "./build";
import { banner, c, fmtMs, g } from "./colors";
import { exportArgv, parseInitArgv, unknownArg } from "./deploy";
import { COMMANDS, helpAsked, helpText } from "./help";
import { registerImageImports } from "./images-build";
import { askedWords, followBuild, type Asked } from "./engine-record";
import { holdEngine, INTARSIO_FLAG } from "./ssr-string/switches";
import { goBinName, runBorgogen, startEnv, startNeedsReexec } from "./util";
import { binaryOfOtherMajor, refuseOtherMajor } from "./go-major";
import { GO_MISSING, goBuildBeside, goBuildWasRefused, hasGo } from "./go-build";

const command = process.argv[2];

const help = helpAsked(process.argv.slice(2));
if (help !== null) {
  console.log(help);
  process.exit(0);
}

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
  console.log(`  usage: ${COMMANDS[command!]!.usage}\n`);
  process.exit(1);
}

// a file that the system does not run, cut short in a copy or made for another machine, is thrown by the spawn itself
function startBinary<O extends NonNullable<Parameters<typeof Bun.spawn>[1]>>(bin: string, options: O) {
  try {
    return Bun.spawn([bin], { ...options, windowsHide: true });
  } catch (error) {
    console.error(`  ${c.red(g.err)} ${bin} cannot be started here (${(error as { code?: string }).code ?? (error as Error).message}): it is damaged, or was built for another system - run \`borgo build\` again on this one`);
    process.exit(1);
  }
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

// `start` runs itself again below for the same reason and two more. These run
// again only where an env file depends on the mode: with no NODE_ENV bun read
// .env.development, and its values went into the bundle of production
if ((command === "build" || command === "export" || command === "mirror") && !process.env.NODE_ENV?.trim()) {
  if (existsSync(".env.development") || existsSync(".env.production")) {
    const { envOutsideFiles } = await import("./dev");
    // a socket systemd handed this command goes on to the one that serves on it (a mirror)
    const { handOn, letGoOfHandedSocket } = await import("./link");
    const handed = handOn(process.env, "inherit");
    const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], {
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
      windowsHide: true,
      ...(handed.stdio ? { stdio: handed.stdio } : {}),
      env: { ...(await envOutsideFiles(process.cwd(), process.env)), NODE_ENV: "production", ...handed.env, ...(handed.stdio ? { BORGO_SUPERVISOR_PID: String(process.pid) } : {}) },
    });
    letGoOfHandedSocket();
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
    process.exit(await child.exited);
  }
}

// the engine of the app, held before anything that asks for it is imported. A mistake stops the command: one that
// guessed would run with another engine than the one somebody wrote down
function holdOrStop(found: Asked): void {
  if ("words" in found) {
    if (found.said) console.error(`  ${c.yellow("!")} ${found.said}`);
    return holdEngine(found.words);
  }
  console.error(`\n  ${banner(command)}\n\n  ${c.red(g.err)} ${found.mistake}\n`);
  process.exit(1);
}
if (command === "dev" || command === "build" || command === "export") holdOrStop(askedWords(process.argv));

switch (command) {
  case "dev": {
    // ./server (in `start`) must stay lazy: it resolves the app's react at
    // module scope, and a bare `borgo` outside a project must keep working
    await framed(async () => {
      // what no session can begin without, before it writes anything: outside an app the first to fail was `go build`,
      // over a go.mod that is not there
      if (!existsSync("pages")) throw new Error(NO_PAGES);
      if (!hasGo()) throw new Error(GO_MISSING);
      refuseOtherMajor();
      await (await import("./dev")).dev();
    });
    break;
  }

  case "build": {
    const t0 = performance.now();
    // --json: stdout carries the report and nothing else, so what the build
    // says on the way goes where a person still reads it
    const json = process.argv.includes("--json");
    const { assetFile, buildFailure, buildReport } = await import("./build-report");
    const say = json ? console.error : console.log;
    const print = console.log;
    if (json) console.log = console.error;
    const failed = (step: Parameters<typeof buildFailure>[0], error: unknown): never => {
      if (json) print(JSON.stringify(buildFailure(step, error), null, 2));
      process.exit(1);
    };
    say(`\n  ${banner("build")}\n`);

    if (!hasGo()) {
      console.error(`  ${c.red(g.err)} ${GO_MISSING}`);
      failed("toolchain", GO_MISSING);
    }
    try {
      refuseOtherMajor();
    } catch (error) {
      reportBuildFailure(error, debug);
      failed("codegen", error);
    }
    if (!(await runBorgogen())) failed("codegen", "code generation failed (api types or the go env package)");
    const bin = `dist/${goBinName()}`;
    const goBuild = goBuildBeside(bin);
    // until the binary is in its place too, the two are of two builds (reload.ts)
    const over = (await import("./build-running")).markRunning();
    let built: BuildResult;
    try {
      built = await buildAssets(false);
    } catch (error) {
      reportBuildFailure(error, debug);
      built = failed("bundle", error);
    }
    // what the page renderer's transform makes of the app's files, kept for the first boot
    await (await import("./ssr-string/index")).prewarmStaticSegments(createRequire(join(process.cwd(), "package.json")));
    const { assets, names, fonts, preloaded, clientAssets } = built;
    const sizes = new Map<string, { bytes: number; gzip: number } | null>();
    const size = (file: string) => {
      if (!sizes.has(file)) {
        let found: { bytes: number; gzip: number } | null = null;
        try {
          const bytes = readFileSync(file);
          found = { bytes: bytes.length, gzip: Bun.gzipSync(bytes).length };
        } catch {}
        sizes.set(file, found);
      }
      return sizes.get(file)!;
    };
    const bySize = (a: { kind: string; size: number }, b: { kind: string; size: number }) =>
      a.kind === b.kind ? b.size - a.size : a.kind === "entry-point" ? -1 : 1;
    const assetLine = (path: string, note = "") => {
      const s = size(path);
      if (!s) return;
      const label = note ? c.dim(note) : c.dim(`gzip: ${kb(s.gzip)}`);
      say(`  ${c.sage(g.ok)} ${path.padEnd(40)} ${kb(s.bytes).padStart(9)} ${label}`);
    };
    for (const asset of [...assets].sort(bySize)) {
      assetLine(assetFile(asset.path), asset.kind === "entry-point" ? "entry (runtime + react)" : "");
    }
    for (const asset of [...clientAssets].sort(bySize)) {
      assetLine(assetFile(asset.path), asset.kind === "entry-point" ? "client entry" : "");
    }
    if (names["style.css"]) assetLine(`public/assets/${names["style.css"]}`);
    for (const name of fonts) {
      assetLine(`public/assets/${name}`, name.endsWith(".css") ? "" : preloaded.includes(name) ? "font, preloaded" : "font");
    }

    if (!(await goBuild.finish())) {
      console.error(`  ${c.red(g.err)} go build failed`);
      failed("go", "go build failed");
    }
    over();
    const binSize = Bun.file(bin).size;
    say(`  ${c.sage(g.ok)} ${bin.padEnd(28)} ${kb(binSize).padStart(9)} ${c.dim("go front binary")}`);
    // what react-compiler.json asked for, in an app that has one
    if (built.reactCompiler) {
      const { compiled, memo, left } = built.reactCompiler;
      say(`  ${c.sage(g.ok)} React Compiler: ${compiled} function${compiled === 1 ? "" : "s"} compiled, ${memo} in memo${left ? `, ${left} left as written` : ""}`);
    }
    // (packages) what each package of packages.ts and each one mounted in Go
    // adds to this build: read here, before it is shipped
    const { packagesReport } = await import("./build");
    const packageLines = packagesReport();
    if (packageLines.length) {
      say("");
      for (const line of packageLines) say(line);
    }
    say(`\n  done in ${c.bold(fmtMs(performance.now() - t0))}`);
    // (the door of borgo reload is there while a borgo start serves this folder)
    if (existsSync(join(".borgo", "control"))) say(`  ${c.dim(`${g.dot} the server that is running goes on with the build before: borgo reload when only the pages changed, a restart of borgo start when Go did`)}\n`);
    else say("");
    if (json) {
      print(
        JSON.stringify(
          buildReport({
            assets,
            clientAssets,
            stylesheet: names["style.css"],
            fonts,
            preloaded,
            binary: { file: bin, bytes: binSize },
            durationMs: performance.now() - t0,
            size,
            packages: (await import("./packages-report")).packagesData(),
          }),
          null,
          2,
        ),
      );
    }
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
      // a socket systemd handed this command goes on to the one that serves on it
      const { handOn, letGoOfHandedSocket } = await import("./link");
      const handed = handOn(process.env, "inherit");
      // not the bin shim: killing a shim leaves the real server on the port
      const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], {
        stdout: "inherit",
        stderr: "inherit",
        stdin: "inherit",
        windowsHide: true,
        ...(handed.stdio ? { stdio: handed.stdio } : {}),
        env: {
          ...outside,
          ...startEnv(process.env),
          // a hard kill delivers no signal on windows, and the api's own
          // watchdog only watches the child
          BORGO_SUPERVISOR_PID: String(process.pid),
          ...handed.env,
        },
      });
      // handed on: this copy is closed, and nothing else started here inherits it
      letGoOfHandedSocket();
      // exit with the child's own code so a restart policy sees the truth
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.on(signal, () => child.kill(signal));
      }
      process.exit(await child.exited);
    }
    // borgo dev's switch does not reach a production server (production-env.ts)
    {
      const { dropDevSwitch } = await import("./production-env");
      const devSet = dropDevSwitch(process.env, "start");
      if (devSet) console.error(`  ${c.yellow("!")} ${devSet}`);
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
    // one half alone, for a deployment that runs the two in two containers
    // joined by BORGO_LINK_DIR (link.ts); neither flag is the whole app
    const { frontDownExit, handOn, keptFromOthers, letGoOfHandedSocket, linkStartMode, watchFront } = await import("./link");
    let half: ReturnType<typeof linkStartMode>;
    let frontGone = 0;
    try {
      half = linkStartMode(process.argv.slice(3), process.env);
      frontGone = frontDownExit(process.env);
    } catch (error) {
      console.error(`  ${c.red(g.err)} ${(error as Error).message}`);
      process.exit(1);
    }
    // before the pages are built again for it: a render service alone has no binary here
    const ofOther = half.mode === "render" ? null : binaryOfOtherMajor(`dist/${goBinName()}`);
    if (ofOther) {
      console.error(`  ${c.red(g.err)} ${ofOther}`);
      process.exit(1);
    }
    if (half.mode === "front") {
      // the go binary and nothing else: it finds the render service on the
      // directory's socket, and its own failure is this command's
      const bin = `dist/${goBinName()}`;
      if (!existsSync(bin)) {
        console.error(`  ${c.red(g.err)} ${bin} not found - run \`borgo build\` first`);
        process.exit(1);
      }
      const { BORGO_RENDER: _render, BORGO_RENDER_PORT: _port, BORGO_RENDER_URL: _url, ...frontEnv } = process.env;
      const handed = handOn(process.env);
      const front = startBinary(bin, {
        stdout: "inherit",
        stderr: "inherit",
        ...(handed.stdio ? { stdio: handed.stdio } : {}),
        // the front accepts a handed socket from the supervisor that names itself here
        env: { ...frontEnv, ...handed.env, BORGO_PARENT_PID: String(process.pid) },
      });
      letGoOfHandedSocket();
      for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => front.kill(signal));
      const { APART, refuseReloads } = await import("./reload");
      void refuseReloads(APART);
      process.exit(await front.exited);
    }
    const renderOnly = half.mode === "render";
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
    let topology: ReturnType<typeof frontTopology>;
    try {
      const processes = renderProcesses(process.env);
      // a render service alone listens on the directory's socket and on no port
      if (renderOnly) process.env.BORGO_RENDER_PORT ||= "1";
      else process.env.BORGO_RENDER_PORT = String(await resolveRenderPort(process.env));
      if (processes > 1) {
        // three more than needed: the first one's may be among them, free again, and the api's and the front's, free still
        const own = Number(process.env.BORGO_RENDER_PORT);
        const taken = [own, Number(process.env.PORT), Number(process.env.API_PORT)];
        others = (await freePorts(processes + 2)).filter((port) => !taken.includes(port)).slice(0, processes - 1);
      }
      // the key of the link is read here: a file that holds none refuses the start
      topology = frontTopology(process.env);
    } catch (error) {
      console.error(`  ${c.red(g.err)} ${(error as Error).message}`);
      process.exit(1);
    }
    topology.otherRenderPorts = others;
    Object.assign(process.env, renderEnv(topology));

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
      holdOrStop(askedWords(process.argv));
      await build();
      console.log(`  ${c.sage(g.ok)} built in ${c.bold(fmtMs(performance.now() - rebuildStarted))}`);
    } else {
      const { restampBuiltWorker } = await import("./pwa");
      restampBuiltWorker();
    }
    // the build is there: this process, and each render process beside it, is what that one was made for
    holdOrStop(followBuild(process.argv));

    let reloads: (server: import("bun").Server<unknown>) => Promise<void> = async () => {
      const { APART, refuseReloads } = await import("./reload");
      await refuseReloads(APART);
    };
    if (renderOnly) {
      // no front of this command's to drain: the orchestrator stops both
      // containers, and this one leaves when the front's socket stays down
      if (frontGone && half.link) {
        watchFront(half.link, frontGone, (why) => {
          console.error(`  ${c.red(g.err)} ${why} (BORGO_FRONT_DOWN_EXIT): exiting so that the pair is restarted`);
          process.exit(1);
        }).unref();
      }
    } else {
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
      // a render process is not the front: it gets neither the names of a
      // handed socket nor the descriptor, which is pointed at nothing in it
      const notTheFront = keptFromOthers(process.env);
      const startRender = (port: number, ofBoot: number, more: { flags?: string[]; env?: Record<string, string>; ipc?: (said: unknown) => void } = {}) => {
        const child = Bun.spawn([process.execPath, ...(more.flags ?? []), join(import.meta.dir, "render-process.ts"), ...process.argv.filter((arg) => arg === INTARSIO_FLAG)], {
          stdout: "inherit",
          stderr: "inherit",
          windowsHide: true,
          ...(notTheFront.stdio ? { stdio: notTheFront.stdio } : {}),
          ...(more.ipc ? { ipc: more.ipc } : {}),
          env: {
            ...notTheFront.env,
            ...renderEnv({ ...topology, renderPort: port }),
            BORGO_RENDER_BOOT: String(ofBoot),
            BORGO_PARENT_PID: String(process.pid),
            ...more.env,
          },
        });
        running.add(child);
        void child.exited.then(() => running.delete(child));
        return child;
      };
      const adopt = (child: import("bun").Subprocess) => {
        needed.add(child);
        child.exited.then((code) => {
          if (stopping || !needed.has(child)) return;
          console.error(`  ${c.red(g.err)} a render process exited (${child.signalCode ?? code})`);
          // nothing drains without it: the front goes too
          apiProc?.kill("SIGKILL");
          process.exit(code || 1);
        });
      };
      // every one there is, and those the app does not live without: at a
      // reload the two differ (reload.ts)
      let frontAt = 0;
      const running = new Set<import("bun").Subprocess>();
      const needed = new Set<import("bun").Subprocess>();
      const renders = others.map((port) => startRender(port, boot));
      renders.forEach(adopt);
      process.on("exit", () => {
        for (const child of running) child.kill("SIGKILL");
      });
      if (topology.link) reloads = async () => void (await (await import("./reload")).refuseReloads("BORGO_LINK_DIR is set: the directory holds the one socket of one render service, and two builds need two. Restart borgo start, or unset it when both halves are this one command"));
      else {
        reloads = async (server) => {
          const { holdReload } = await import("./reload");
          await holdReload({
            boot,
            bin,
            since: frontAt,
            api: `http://127.0.0.1:${topology.apiPort}`,
            key: topology.key,
            processes: others.length + 1,
            server,
            renders,
            // the environment this command was started with: a .env that was
            // edited since is not read, by half of the app
            start: (port, ofBoot, build, heard) => {
              const child = startRender(port, ofBoot, { flags: ["--no-env-file"], env: { BORGO_RELOAD_BUILD: build }, ipc: (said) => heard(said as Parameters<typeof heard>[0]) });
              void child.exited.then((code) => heard({ refused: `a render process ended while it was starting (${child.signalCode ?? code}): its error is in the server's log` }));
              return child;
            },
            adopt,
            dismiss: (child) => void needed.delete(child),
            stopping: () => stopping,
            env: process.env,
          }).catch((error) => console.error(`  ${c.dim(`${g.dot} borgo reload will not find this server: ${(error as Error).message}`)}`));
        };
      }

      const handed = handOn(process.env);
      frontAt = Date.now();
      // the api watches this pid: a force-killed start leaves no orphan
      apiProc = startBinary(bin, {
        stdout: "inherit",
        stderr: "inherit",
        ...(handed.stdio ? { stdio: handed.stdio } : {}),
        env: {
          ...withoutRenderEnv(process.env),
          ...goFrontEnv(topology),
          BORGO_RENDER_BOOT: String(boot),
          BORGO_PARENT_PID: String(process.pid),
          ...handed.env,
        },
      });
      // handed on: this copy is closed and the names leave this environment,
      // so nothing a loader, a job or the app starts later inherits either
      letGoOfHandedSocket();
      apiProc.exited.then((code) => {
        if (stopping) return;
        console.error(`  ${c.red(g.err)} go front exited (${code})`);
        process.exit(code);
      });
    }

    // before any page is imported: a module is loaded once, and an image loaded without it is a path
    registerImageImports(readBuildImages);
    // and, where the switches of ssr-string ask for it, a page's static markup
    // is made strings as its module is loaded: before the manifest, for the
    // same reason
    await (await import("./ssr-string/index")).installRendererBeforePages(createRequire(join(process.cwd(), "package.json")));
    // `borgo build` printed these on a machine this operator may never have seen
    try {
      const manifest = pathToFileURL(join(process.cwd(), ".borgo/routes.gen.tsx")).href;
      const { routes } = (await import(manifest)) as { routes: Array<{ pattern: string; file: string }> };
      warnDeadRoutes(routes.map(({ pattern, file }) => ({ pattern, file })));
    } catch {
      // serve() reports a missing or broken manifest
    }

    const { outliveRejections, serve } = await import("./server");
    const server = await framed(() => serve({ dev: false, boot }));
    outliveRejections();
    void reloads(server);
    break;
  }

  // the new build, by the borgo start that is serving this folder: reload.ts
  case "reload": {
    const { sendOrder } = await import("./control");
    console.log(`\n  ${banner("reload")}\n`);
    try {
      const served = await sendOrder((line) => console.log(`  ${c.dim(g.dot)} ${line}`));
      console.log(served ? `\n  ${c.sage(g.ok)} done\n` : `\n  ${c.red(g.err)} not reloaded: the server goes on with the build it had [BORGO_E5006]\n`);
      process.exit(served ? 0 : 1);
    } catch (error) {
      console.error(`  ${c.red(g.err)} ${(error as Error).message} [BORGO_E5007]\n`);
      process.exit(1);
    }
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
    // a socket systemd handed this command goes on to the mirror, which serves on it
    const link = await import("./link");
    const handed = link.handOn(process.env, "inherit");
    const mirror = startBinary(bin, {
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
      ...(handed.stdio ? { stdio: handed.stdio } : {}),
      env: { ...env, BORGO_PARENT_PID: String(process.pid), ...handed.env },
    });
    link.letGoOfHandedSocket();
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
    process.exit(await doctor(undefined, { json: process.argv.includes("--json") }));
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
    if (process.argv[3] === "push") {
      // the tree to a box over ssh, built and started there: deploy-push.ts
      const { deployPush, parsePushArgv, PushError, PUSH_USAGE } = await import("./deploy-push");
      console.log(`\n  ${banner("deploy push")}\n`);
      const parsed = parsePushArgv(process.argv.slice(4));
      if (!parsed.ok) {
        console.log(`  ${c.red(g.err)} ${parsed.reason}`);
        console.log(`  usage: ${PUSH_USAGE}\n`);
        process.exit(1);
      }
      try {
        const code = await deployPush(parsed.options);
        console.log("");
        process.exit(code);
      } catch (error) {
        if (!(error instanceof PushError)) throw error;
        console.log(`  ${c.red(g.err)} ${error.message}\n`);
        process.exit(1);
      }
    }
    const { deployInit } = await import("./deploy");
    const parsed = parseInitArgv(process.argv.slice(3), 1);
    if (!parsed.ok) {
      console.log(`\n  ${banner("deploy")}\n`);
      console.log(`  ${c.red(g.err)} ${parsed.reason}`);
      console.log(`  usage: borgo deploy init <caddy|nginx|systemd|socket|tls|compose|split|fly|cloudrun> [--force]`);
      console.log(`         borgo deploy push <host> [--dry-run] ${c.dim("- see docs/deploy.md")}\n`);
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

  case "openapi": {
    const { openapiCommand } = await import("./openapi");
    process.exit(openapiCommand(process.argv.slice(3)));
  }

  case "compiler": {
    const { compilerCommand } = await framed(() => import("./react-compiler-cli"));
    process.exit(await compilerCommand(process.argv.slice(3)));
  }

  case "routes": {
    const { routesCommand } = await framed(() => import("./routes"));
    process.exit(await routesCommand(process.argv.slice(3)));
  }

  case "upgrade": {
    const { upgradeCommand } = await import("./upgrade");
    process.exit(await upgradeCommand(process.argv.slice(3)));
  }

  case "mcp": {
    const { mcpCommand } = await import("./mcp");
    process.exit(await mcpCommand(process.argv.slice(3)));
  }

  case "docs": {
    const { docsCommand } = await import("./docs-cli");
    process.exit(docsCommand(process.argv.slice(3)));
  }

  // `borgo packages accept` writes packages.lock.json - what the app takes of
  // each package it lists: addresses, layouts, policy, head tags, settings,
  // commands, and the routes, tables and jobs of the Go half. `borgo packages`
  // alone says what differs from the file, and changes nothing
  case "packages": {
    const sub = process.argv[3];
    if (sub !== undefined && sub !== "accept") {
      console.error(`\n  ${c.red(g.err)} usage: borgo packages [accept]\n`);
      process.exit(1);
    }
    const { PACKAGES_LOCK, acceptPackages, lockMode, pendingDifferences } = await import("./packages-lock");
    if (hasGo() && !(await runBorgogen())) process.exit(1);
    try {
      if (sub === "accept") {
        const { readFileSync: read } = await import("node:fs");
        const before = existsSync(PACKAGES_LOCK) ? read(PACKAGES_LOCK, "utf8") : null;
        // what is accepted is said before the file says it: the differences
        // from the file as it stands, each in full
        const lock = await acceptPackages(process.cwd(), (lines) => {
          if (!lines.length) return;
          console.log(`\n  what ${PACKAGES_LOCK} is about to accept:\n${lines.map((line) => `      ${line.replaceAll("\n", "\n      ")}`).join("\n")}`);
        });
        const names = Object.keys(lock?.packages ?? {});
        const after = existsSync(PACKAGES_LOCK) ? read(PACKAGES_LOCK, "utf8") : null;
        console.log(
          `\n  ${c.sage(g.ok)} ${PACKAGES_LOCK} ${before === after ? "already says" : "now says"} what the app takes of ${names.length ? names.join(", ") : "no package"}` +
            `${before === after ? "" : ` ${g.dot} it is the list above: read it, and commit the file with the change that caused it`}\n`,
        );
        process.exit(0);
      }
      void lockMode;
      const differences = await pendingDifferences();
      if (!differences.length) {
        console.log(`\n  ${c.sage(g.ok)} ${PACKAGES_LOCK} is what the packages of this app add\n`);
        process.exit(0);
      }
      console.log(`\n  ${c.red(g.err)} what the packages add is not what ${PACKAGES_LOCK} accepted:\n${differences.map((line) => `      ${line}`).join("\n")}\n\n  \`borgo packages accept\` writes the file\n`);
      process.exit(1);
    } catch (error) {
      console.error(`\n  ${c.red(g.err)} ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }

  // is it safe to expose: what the app declares, commits and ships, read as
  // files. `borgo doctor` asks the machine whether it will run (audit.ts)
  case "audit": {
    const { auditCommand } = await import("./audit");
    process.exit(await auditCommand(process.argv.slice(3)));
  }

  case "check": {
    const { check } = await import("./check");
    process.exit(await check(process.argv.slice(3)));
  }

  default: {
    // (packages) `borgo <package> <command>`: a command of a package the app
    // lists. The word is looked for among the names the last build wrote
    // down, read as data: packages.ts is imported, and a package's code run,
    // for a word that is one of them and for no other - not for `borgo help`,
    // not for a typo
    if (command && /^[a-z][a-z0-9-]*$/.test(command)) {
      const { recordedPackageNames } = await import("./packages-report");
      if (recordedPackageNames().includes(command)) {
        const { packageCommand } = await import("./packages-cli");
        const code = await packageCommand(command, process.argv.slice(3));
        if (code !== null) process.exit(code);
      } else if (existsSync("packages.ts") && !existsSync(".borgo/packages.json")) {
        console.error(`\n  ${c.dim(`${g.dot} a command of a package (borgo <package> <command>) is known once \`borgo build\` or \`borgo dev\` has run: no build of this app is on record`)}`);
      }
    }
    console.log(`\n  ${c.red(g.err)} borgo has no command "${command}"\n${helpText()}`);
    process.exit(1);
  }
}
