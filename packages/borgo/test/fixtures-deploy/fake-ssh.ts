// A stand-in for ssh, for deploy-push.test.ts: it records the arguments it
// was started with, and runs the command it was given on this machine with
// sh - the "box" is a folder of the test's. Nothing here opens a socket.
import { appendFileSync } from "node:fs";

const argv = process.argv.slice(2);
appendFileSync(process.env.FAKE_SSH_LOG!, `${JSON.stringify(argv)}\n`);
const at = argv.indexOf("--");
if (at < 0 || argv.length !== at + 3) {
  console.error("fake ssh: expected options, --, host, command");
  process.exit(254);
}
if (process.env.FAKE_SSH_FAIL === "hostkey") {
  console.error("No ED25519 host key is known for box.test and you have requested strict checking.\nHost key verification failed.");
  process.exit(255);
}
if (process.env.FAKE_SSH_FAIL === "changed") {
  console.error("@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.");
  process.exit(255);
}
if (process.env.FAKE_SSH_FAIL === "auth") {
  console.error("deploy@box.test: Permission denied (publickey).");
  process.exit(255);
}
const proc = Bun.spawn(["sh", "-c", argv[at + 2]!], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env, PATH: `${process.env.FAKE_BIN}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}` },
});
process.exit(await proc.exited);
