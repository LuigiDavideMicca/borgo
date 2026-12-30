// A thread of the process of the second drawing, which ends the process when the one that began it has gone
// (drawing-process.ts, endWith)
import { workerData } from "node:worker_threads";
import { parentGone, readParent } from "./parent-watch";

const { parent, direct } = workerData as { parent: number; direct: boolean };
setInterval(() => {
  if (parentGone(parent, readParent(parent, direct))) process.kill(process.pid, "SIGKILL");
}, 1_000);
