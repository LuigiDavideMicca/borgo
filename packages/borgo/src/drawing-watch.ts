// A thread of the process of the second drawing, which ends the process when the one that began it has gone. A
// component that never gives the thread back must not outlive the session, so this is asked from another
import { isMainThread, Worker, workerData } from "node:worker_threads";
import { parentGone, readParent } from "./parent-watch";

export function endWith(parent: number): void {
  if (!(parent > 1)) return;
  new Worker(new URL(import.meta.url), { workerData: { parent, direct: process.ppid === parent } }).unref();
}

if (!isMainThread && workerData?.parent) {
  const { parent, direct } = workerData as { parent: number; direct: boolean };
  setInterval(() => {
    if (parentGone(parent, readParent(parent, direct))) process.kill(process.pid, "SIGKILL");
  }, 1_000);
}
