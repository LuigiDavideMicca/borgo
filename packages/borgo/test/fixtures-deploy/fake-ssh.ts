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
// FAKE_SSH_DIE names a piece of a script: the session ends just before the
// first line that has it - the shell stops there and runs nothing after, as
// when a connection drops and sshd takes the session down - and ssh answers
// 255. (The shell is made to stop by an exit of its own rather than a signal:
// what a killed process reports differs between systems.) Every script without the piece runs whole.
let command = argv[at + 2]!;
const die = process.env.FAKE_SSH_DIE;
if (die && command.includes(die)) {
  const lines = command.split("\n");
  const i = lines.findIndex((l) => l.includes(die));
  lines.splice(i, 0, "exit 199");
  command = lines.join("\n");
}
// FAKE_SSH_UNLOCK_BEFORE: the lock is taken away, as an --unlock from
// elsewhere would, before the script that has this piece starts
const steal = process.env.FAKE_SSH_UNLOCK_BEFORE;
if (steal && command.includes(steal)) {
  const lock = /^L=(.*)$/m.exec(command.replace(/^P=(.*)$/m, (_, p) => `P=${p}\nL=${p}/.deploy-lock`));
  if (lock) command = `rm -rf "${lock[1]}"\n${command}`;
}
const proc = Bun.spawn(["sh", "-c", command], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env, PATH: `${process.env.FAKE_BIN}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}` },
});
const code = await proc.exited;
if (proc.signalCode !== null || code === 199) {
  console.error("client_loop: send disconnect: Broken pipe");
  process.exit(255);
}
process.exit(code);
