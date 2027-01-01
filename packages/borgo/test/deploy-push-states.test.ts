// What a push leaves on the box when the connection dies, or the client is
// killed, at each point of it - and what the next push, --rollback and --list
// then do. One test per row of the table in docs/deploy.md ("When the
// connection dies"). The session is killed by the stand-in ssh just before a
// named line of the script, as a dropped connection ends it.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deployPush, PushError, resolveTarget, scripts, sshTransport } from "../src/deploy-push";
import { boxed, edit, git, makeBox, sweep, type Box } from "./fixtures-deploy/box";

afterAll(sweep);
setDefaultTimeout(240_000);

const home = (b: Box, ...rest: string[]) => join(b.box, "srv", "my-app", ...rest);
const releases = (b: Box) => (existsSync(home(b, "releases")) ? readdirSync(home(b, "releases")).sort() : []);
const locked = (b: Box) => existsSync(home(b, ".deploy-lock"));
const pointer = (b: Box, name: string) => (existsSync(home(b, name)) ? b.read(name) : "");
const commit = (b: Box, file: string, message: string) => {
  writeFileSync(join(b.app, file), "");
  git(b.app, "add", "-A");
  git(b.app, "commit", "-q", "-m", message);
};

// one release that runs, then a second commit ready to push
async function withOne(): Promise<{ b: Box; first: string }> {
  const b = makeBox();
  expect((await b.push()).code).toBe(0);
  const first = b.read("current");
  edit(b, "two", "two");
  return { b, first };
}

// what every row has in common: the push says the state is not known, names
// the two commands, deletes nothing and leaves its lock; a push meanwhile is
// refused; --list still reads; --unlock gives the box back
async function cutShort(b: Box, r: Awaited<ReturnType<Box["push"]>>, before: string[]) {
  expect(r.code).toBe(1);
  expect(r.error?.code).toBe("BORGO_E8013");
  expect(r.error!.message).toContain("--list");
  expect(r.error!.message).toContain("--unlock");
  expect(locked(b)).toBe(true);
  for (const id of before) expect(releases(b)).toContain(id);
  expect(b.dockerAll().some((l) => l.includes(" down "))).toBe(false);
  const refused = await b.push();
  expect(refused.error?.code).toBe("BORGO_E8008");
  expect(refused.error!.message).toContain("--unlock");
  const list = await b.push({ list: true });
  expect(list.code).toBe(0);
  expect(list.out).toContain("a push holds the lock, since 20");
  expect((await b.push({ unlock: true })).out).toContain("is removed");
  expect(locked(b)).toBe(false);
}

describe.skipIf(!boxed)("the connection dies", () => {
  test("before anything: ssh never reaches the box, and nothing is there", async () => {
    const b = makeBox();
    const r = await b.push({}, { FAKE_SSH_FAIL: "auth" });
    expect(r.error?.code).toBe("BORGO_E8006");
    expect(existsSync(join(b.box, "srv"))).toBe(false);
    expect((await b.push()).code).toBe(0);
  });

  test("after the lock, before the upload: a lock and nothing else", async () => {
    const { b, first } = await withOne();
    const r = await b.push({}, { FAKE_SSH_DIE: 'echo "borgo:prepared"' });
    await cutShort(b, r, [first]);
    expect(releases(b)).toEqual([first]);
    expect(b.read("current")).toBe(first);
    expect((await b.push()).code).toBe(0);
    expect(b.read("previous")).toBe(first);
  });

  test("in the middle of the upload: half a release under another name, which nothing reads and the next push removes", async () => {
    const { b, first } = await withOne();
    const r = await b.push({}, { FAKE_SSH_DIE: 'if ! mv "$R/' });
    await cutShort(b, r, [first]);
    const left = releases(b).filter((n) => n.endsWith(".part"));
    expect(left.length).toBe(1);
    // a half is not a release: --list does not show it, --rollback cannot name it
    const list = await b.push({ list: true });
    expect(list.out).not.toContain(".part");
    expect((await b.push({ rollback: true, to: left[0]!.replace(".part", "") })).error?.code).toBe("BORGO_E8011");
    expect(b.read("current")).toBe(first);
    expect(b.running()).toBe(first);
    expect((await b.push()).code).toBe(0);
    expect(releases(b).some((n) => n.endsWith(".part"))).toBe(false);
  });

  test("after the upload: a whole release that nothing names, kept until it is pruned", async () => {
    const { b, first } = await withOne();
    const r = await b.push({}, { FAKE_SSH_DIE: 'echo "borgo:uploaded"' });
    await cutShort(b, r, [first]);
    expect(releases(b).length).toBe(2);
    const orphan = releases(b).find((n) => n !== first)!;
    expect(b.read("current")).toBe(first);
    expect(b.running()).toBe(first);
    // it can be started by name, and a push after it goes on as usual
    const dry = await b.push({ rollback: true, to: orphan, dryRun: true });
    expect(dry.out).toContain(`${first} -> ${orphan}`);
    expect((await b.push()).code).toBe(0);
    expect(b.read("previous")).toBe(first);
  });

  test("during the build: the same - a release that was never started, and the site as it was", async () => {
    const { b, first } = await withOne();
    const r = await b.push({}, { FAKE_SSH_DIE: 'echo "borgo:built"' });
    await cutShort(b, r, [first]);
    expect(releases(b).length).toBe(2);
    expect(b.read("current")).toBe(first);
    expect(b.running()).toBe(first);
    expect(pointer(b, "starting")).toBe("");
    expect(b.dockerAll().some((l) => l.includes(" up ") && !l.startsWith(first))).toBe(false);
  });

  test("after the new release is up, before a pointer is written: the switch is marked as cut short, the new release is not deleted, and --rollback starts the one current names", async () => {
    const { b, first } = await withOne();
    const r = await b.push({}, { FAKE_SSH_DIE: 'point previous "$OLD"' });
    const second = releases(b).find((n) => n !== first)!;
    await cutShort(b, r, [first, second]);
    // the containers are the new release's; the pointer still says the old
    expect(b.running()).toBe(second);
    expect(b.read("current")).toBe(first);
    expect(pointer(b, "starting")).toBe(second);
    const list = await b.push({ list: true });
    expect(list.out).toContain(`${second}  a switch to it was cut short`);
    expect(list.out).toContain(`* ${first}  current`);
    // nothing deletes the release that may be running: not a prune that is asked to
    const target = resolveTarget(b.options(), b.app, "my-app");
    const token = "0123456789abcdef0123456789abcdef";
    expect((await b.run(scripts.prepare(target, token))).stdout).toContain("borgo:prepared");
    const pruned = await b.run(scripts.finish(target, token, [second, first]));
    expect(pruned.stdout).toContain(`borgo:kept=${second}`);
    expect(pruned.stdout).toContain(`borgo:kept=${first}`);
    expect(releases(b)).toEqual([first, second]);
    // --rollback puts the box in a known state: the release current names runs, and the mark is gone
    const back = await b.push({ rollback: true });
    expect(back.error?.message).toBeUndefined();
    expect(b.running()).toBe(first);
    expect(b.read("current")).toBe(first);
    expect(pointer(b, "starting")).toBe("");
    expect(locked(b)).toBe(false);
  });

  test("between the two pointers: previous is written and current is not - the same mark, and the next push ends it", async () => {
    const { b, first } = await withOne();
    const r = await b.push({}, { FAKE_SSH_DIE: "  point current " });
    const second = releases(b).find((n) => n !== first)!;
    await cutShort(b, r, [first, second]);
    expect(b.running()).toBe(second);
    expect(b.read("current")).toBe(first);
    expect(b.read("previous")).toBe(first);
    expect(pointer(b, "starting")).toBe(second);
    // a push after it starts a third release and writes every pointer again
    edit(b, "three", "three");
    const next = await b.push();
    expect(next.error?.message).toBeUndefined();
    expect(next.out).toContain("was cut short");
    const third = b.read("current");
    expect(b.running()).toBe(third);
    expect(b.read("previous")).toBe(first);
    expect(pointer(b, "starting")).toBe("");
    expect(releases(b)).toEqual([first, second, third]);
  });

  test("after the new release is up and named current: the release that runs is not deleted, and the next failed push does not take the site down", async () => {
    const { b, first } = await withOne();
    // up succeeded, current names the new release, and the answer never arrives
    const r = await b.push({}, { FAKE_SSH_DIE: 'echo "borgo:switched"' });
    const second = b.read("current");
    expect(second).not.toBe(first);
    await cutShort(b, r, [first, second]);
    expect(b.running()).toBe(second);
    expect(existsSync(home(b, "releases", second, "pages", "index.tsx"))).toBe(true);
    expect(b.read("previous")).toBe(first);
    const list = await b.push({ list: true });
    expect(list.out).toContain(`* ${second}  current`);
    // a push that then fails to start goes back to the release that runs, and stops nothing
    commit(b, "FAIL_UP", "boots unhealthy");
    const failed = await b.push();
    expect(failed.error?.code).toBe("BORGO_E8009");
    expect(failed.error!.message).toContain(`${second} started again`);
    expect(b.running()).toBe(second);
    expect(b.read("current")).toBe(second);
    expect(b.dockerAll().some((l) => l.includes(" down "))).toBe(false);
    expect(releases(b)).toEqual([first, second]);
  });

  test("during the tidying: old releases and the lock are left, and nothing that is named is touched", async () => {
    const b = makeBox();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      edit(b, `v${i}`, `v${i}`);
      expect((await b.push({ keep: 2 })).code).toBe(0);
      ids.push(b.read("current"));
    }
    expect(releases(b)).toEqual(ids.slice(1));
    edit(b, "v3", "v3");
    const r = await b.push({ keep: 2 }, { FAKE_SSH_DIE: "drop 20" });
    // the new release runs and is current: the push says so, and that the tidying did not end
    expect(r.code).toBe(0);
    expect(r.out).toContain("the tidying after it did not finish");
    const fourth = b.read("current");
    expect(b.running()).toBe(fourth);
    expect(releases(b)).toEqual([ids[1]!, ids[2]!, fourth]);
    expect(locked(b)).toBe(true);
    expect((await b.push({ unlock: true })).code).toBe(0);
    edit(b, "v4", "v4");
    expect((await b.push({ keep: 2 })).code).toBe(0);
    expect(releases(b)).toEqual([fourth, b.read("current")]);
  });

  test("during a --rollback: the same mark as a push cut short there, and a second --rollback ends it", async () => {
    const { b, first } = await withOne();
    expect((await b.push()).code).toBe(0);
    const second = b.read("current");
    const r = await b.push({ rollback: true }, { FAKE_SSH_DIE: "  point current " });
    expect(r.error?.code).toBe("BORGO_E8013");
    expect(locked(b)).toBe(true);
    expect(b.running()).toBe(first);
    expect(b.read("current")).toBe(second);
    expect(pointer(b, "starting")).toBe(first);
    expect(releases(b)).toEqual([first, second]);
    expect((await b.push({ rollback: true })).error?.code).toBe("BORGO_E8008");
    expect((await b.push({ unlock: true })).code).toBe(0);
    // going back now is starting what current names; going back by name is still there
    const again = await b.push({ rollback: true, to: first });
    expect(again.error?.message).toBeUndefined();
    expect(b.read("current")).toBe(first);
    expect(b.running()).toBe(first);
    expect(pointer(b, "starting")).toBe("");
  });

  test("the client is stopped at its time limit during a step: the same as a connection that died there", async () => {
    const { b, first } = await withOne();
    const o = b.options();
    const lines: string[] = [];
    const env = { ...process.env, ...b.env, FAKE_BUILD_SLEEP: "25" };
    let error: unknown;
    try {
      // a transport whose every step may take ten seconds; the build takes twenty-five
      await deployPush(o, { dir: b.app, log: (l) => lines.push(l), now: () => new Date(Date.UTC(2026, 11, 24, 11, 0, 0)), transport: sshTransport(o, [process.execPath, join(import.meta.dir, "fixtures-deploy", "fake-ssh.ts")], 2500, env) });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(PushError);
    expect((error as PushError).code).toBe("BORGO_E8013");
    expect((error as PushError).message).toContain("time limit");
    expect(locked(b)).toBe(true);
    expect(releases(b).length).toBe(2);
    expect(b.read("current")).toBe(first);
    expect(b.running()).toBe(first);
    // the build the box was left with ends by itself
    await Bun.sleep(18_000);
    expect((await b.push({ unlock: true })).code).toBe(0);
    expect((await b.push()).code).toBe(0);
  });
});

describe.skipIf(!boxed)("the lock is its owner's", () => {
  const A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  test("a push that is refused, fails or tidies up never removes another push's lock", async () => {
    const { b, first } = await withOne();
    const target = resolveTarget(b.options(), b.app, "my-app");
    expect((await b.run(scripts.prepare(target, A))).stdout).toContain("borgo:prepared");
    expect(readFileSync(home(b, ".deploy-lock", "owner"), "utf8").trim()).toBe(A);
    // a second operator: refused, and its ways out leave the first one's lock
    const second = await b.run(scripts.prepare(target, B));
    expect(second.stdout).toContain("borgo:locked");
    for (const script of [scripts.release(target, B), scripts.finish(target, B, [first]), scripts.upload(target, B, "20261224120000-0123456789"), scripts.build(target, B, first), scripts.switchTo(target, B, first, 30, false)]) {
      const r = await b.run(script);
      expect(existsSync(home(b, ".deploy-lock"))).toBe(true);
      expect(readFileSync(home(b, ".deploy-lock", "owner"), "utf8").trim()).toBe(A);
      if (script !== scripts.release(target, B)) expect(r.stdout).toContain("borgo:lock-lost");
    }
    expect(releases(b)).toEqual([first]);
    const whole = await b.push();
    expect(whole.error?.code).toBe("BORGO_E8008");
    expect(readFileSync(home(b, ".deploy-lock", "owner"), "utf8").trim()).toBe(A);
    // the owner's own release of it works
    expect((await b.run(scripts.release(target, A))).stdout).toContain("borgo:done");
    expect(locked(b)).toBe(false);
  });

  test("a push whose lock is taken away under it stops, and deletes nothing", async () => {
    const { b, first } = await withOne();
    const target = resolveTarget(b.options(), b.app, "my-app");
    // the lock disappears between the upload and the build: the stand-in ssh removes it before the build's own check
    const r = await b.push({}, { FAKE_SSH_UNLOCK_BEFORE: "compose $E -p my-app -f docker-compose.yml build" });
    expect(r.error?.code).toBe("BORGO_E8018");
    expect(releases(b).length).toBe(2);
    expect(b.read("current")).toBe(first);
    expect(target.project).toBe("my-app");
  });

  test("a release that current, previous or starting names is never deleted, whoever asks", async () => {
    const b = makeBox();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      edit(b, `v${i}`, `v${i}`);
      expect((await b.push()).code).toBe(0);
      ids.push(b.read("current"));
    }
    const target = resolveTarget(b.options(), b.app, "my-app");
    expect((await b.run(scripts.prepare(target, A))).stdout).toContain("borgo:prepared");
    mkdirSync(home(b, "releases", "20200101000000-0123456789"));
    const r = await b.run(scripts.finish(target, A, [ids[2]!, ids[1]!, ids[0]!, "20200101000000-0123456789"]));
    expect(r.stdout).toContain(`borgo:kept=${ids[2]}`);
    expect(r.stdout).toContain(`borgo:kept=${ids[1]}`);
    expect(releases(b)).toEqual([ids[1]!, ids[2]!]);
    expect(b.read("current")).toBe(ids[2]!);
    expect(b.read("previous")).toBe(ids[1]!);
  });
});
