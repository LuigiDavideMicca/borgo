// one more render service beside the one `borgo start` is, for
// BORGO_RENDER_PROCESSES above 1. It serves the build the first one checked,
// under the boot stamp of the first, and says nothing of its own: the lines a
// boot prints are the first's to print.
import { registerImageImports } from "./images-build";
import { watchParent } from "./parent-watch";
import { quietRenderer } from "./ssr-string/index";
import { serve } from "./server";

if (import.meta.main) {
  // a stop is the first process's to handle: it goes on until the front has
  // drained, and this one renders the pages in flight until then
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {});
  watchParent(Number(process.env.BORGO_PARENT_PID || 0), () => process.exit(0));
  // what the renderer says at boot is the first process's to say
  quietRenderer();
  const { readBuildImages } = await import("./build");
  // before any page is imported: a module is loaded once, and an image loaded without it is a path
  registerImageImports(readBuildImages);
  await serve({ dev: false, boot: Number(process.env.BORGO_RENDER_BOOT) || undefined, quiet: true });
}
