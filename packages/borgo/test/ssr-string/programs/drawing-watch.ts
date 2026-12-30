// Program of second-drawing.test.ts: a process that begins another, which never gives its thread back
import { endWith } from "../../../src/drawing-process";

if (process.argv[2]) {
  endWith(Number(process.argv[2]));
  // (the thread that watches has begun)
  await Bun.sleep(1_500);
  process.send!("blocked");
  await Bun.sleep(50);
  for (;;);
} else {
  const child = Bun.spawn([process.execPath, import.meta.path, String(process.pid)], { windowsHide: true, env: { ...process.env }, stdin: "ignore", stdout: "ignore", stderr: "ignore", ipc: () => console.log(child.pid) });
  await child.exited;
}
