// The first file of the process of the second drawing, before the app's own preload (drawing-seal.ts, drawingCommand):
// it sees to the end of the process, which needs what is taken away next
import { isMainThread } from "node:worker_threads";
import { seal } from "./drawing-seal";
import { endWith } from "./drawing-watch";
import { parentGone, readParent } from "./parent-watch";

// (the first file of the process, and of none of its threads)
if (isMainThread) {
  process.on("disconnect", () => process.exit(0));
  const parent = Number(process.env.BORGO_PARENT_PID || 0);
  if (parent > 1 && parentGone(parent, readParent(parent, process.ppid === parent))) process.exit(0);
  endWith(parent);
  const say = process.send?.bind(process);
  // (a promise a component leaves to fail was reported when the page was drawn)
  process.on("unhandledRejection", () => {});
  seal();
  // (for drawing-process.ts, which is the only one that may, and cannot begin without)
  Reflect.set(globalThis, Symbol.for("borgo.drawing.say"), say);
}
