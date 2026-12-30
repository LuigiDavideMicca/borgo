// one more render service beside the one `borgo start` is, for
// BORGO_RENDER_PROCESSES above 1. It serves the build the first one checked,
// under the boot stamp of the first, and says nothing of its own: the lines a
// boot prints are the first's to print.
import { createRequire } from "node:module";
import { join } from "node:path";
import { appEnvMetas, clientEnvDriftWarning } from "./env-app";
import { readBuildId } from "./generations";
import { registerImageImports } from "./images-build";
import { watchParent } from "./parent-watch";
import { followBuild } from "./engine-record";
import { holdEngine } from "./ssr-string/switches";

if (import.meta.main) {
  // a stop is the first process's to handle: it goes on until the front has
  // drained, and this one renders the pages in flight until then. Started by
  // nobody who says so, there is nobody else to end it
  const parent = Number(process.env.BORGO_PARENT_PID || 0);
  if (parent) for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {});
  watchParent(parent, () => process.exit(0));
  const boot = Number(process.env.BORGO_RENDER_BOOT) || undefined;
  // started by borgo reload, on a build that borgo start has checked: it is
  // that one or nothing, and what goes wrong is told and not only logged
  const build = process.env.BORGO_RELOAD_BUILD;
  delete process.env.BORGO_RELOAD_BUILD;
  try {
    // the engine of the build on the disk, before anything that asks for it: after a borgo reload that is not
    // the engine of the processes this one takes the place of
    const engine = followBuild(process.argv);
    if ("mistake" in engine) throw new Error(engine.mistake);
    holdEngine(engine.words);
    const { installRendererBeforePages, quietRenderer } = await import("./ssr-string/index");
    // what the renderer says at boot is the first process's to say
    quietRenderer();
    const { readBuildClientEnv, readBuildImages } = await import("./build");
    // before any page is imported: a module is loaded once, and an image loaded without it is a path
    registerImageImports(readBuildImages);
    // likewise before any page: the static-segment transform, where the switches ask for it
    await installRendererBeforePages(createRequire(join(process.cwd(), "package.json")));
    const { outliveRejections, serve } = await import("./server");
    await serve({ dev: false, boot, quiet: true, builds: !build });
    if (build) {
      const drift = clientEnvDriftWarning(readBuildClientEnv(), (await appEnvMetas(process.cwd(), { here: true })).metas);
      if (drift) throw new Error(`${drift.split(". ")[0]}: borgo start keeps the environment it was started with, so restart it`);
      process.send?.({ ready: readBuildId() });
      process.disconnect?.();
    }
    outliveRejections();
  } catch (error) {
    if (!build) throw error;
    console.error(error);
    process.send?.({ refused: String((error as Error)?.message ?? error).split("\n")[0]!.slice(0, 500) });
    process.exit(1);
  }
}
