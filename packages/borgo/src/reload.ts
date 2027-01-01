// borgo reload, on the server's side: borgo start is told that there is a new
// build, starts render processes on it beside the ones that serve, and hands
// them to the front (reload.go), which moves every request to them at once.
// Whatever can go wrong is asked before that, and until then nothing of what
// is serving has been touched. docs/deploy.md has it for an operator,
// docs/design/reload-without-restart.md the reasons.
import { readFileSync, statSync } from "node:fs";
import type { Server, Subprocess } from "bun";
import { builtBridge } from "./bridge";
import { buildReasons, rebuildBeforeServing } from "./build";
import { aBuildRuns } from "./build-running";
import { c, fmtMs, g } from "./colors";
import { keepControl, readOnly } from "./control";
import { markServed, readBuildId } from "./generations";
import { goBuildWasRefused } from "./go-build";
import { freePorts, INTERNAL_KEY_HEADER } from "./util";

export interface Serving {
  boot: number;
  bin: string;
  // when the front was started from it
  since: number;
  // the front's internal listener, and this boot's key
  api: string;
  key: string;
  processes: number;
  // the render service in this process, and the processes beside it
  server: Server<unknown>;
  renders: Subprocess[];
  // one more render process, of a boot and a build; its first message, or its
  // end, is told to `heard`
  start(port: number, boot: number, build: string, heard: (said: RenderSaid) => void): Subprocess;
  // from here a process that ends takes the app with it; before, it does not
  adopt(child: Subprocess): void;
  // and this one is no longer needed
  dismiss(child: Subprocess): void;
  stopping(): boolean;
  env: Record<string, string | undefined>;
}
export type RenderSaid = { ready: string } | { refused: string };

const BOOT_WAIT = 60_000;
// twice what the front allows itself (reload.go, reloadWithin): when this has
// passed, it is not still at it
const ANSWER_WAIT = 120_000;
const short = (build: string) => build.slice(0, 8);
const binaryOf = (bin: string) => String(Bun.hash(readFileSync(bin)));

// BORGO_SHUTDOWN_TIMEOUT, which the front has read and refused already if it
// is no duration: "10s", "1m30s"; 0 waits for ever there, and a minute here
export function graceMs(value: string | undefined): number {
  const units: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1_000, ms: 1 };
  let ms = 0;
  for (const [, n, unit] of (value ?? "10s").matchAll(/([\d.]+)(ms|h|m|s)/g)) ms += Number(n) * units[unit!]!;
  return ms || 60_000;
}

// everything that can be told from the disk, in the order an operator would
// want it said; null when a reload may be tried
export function refusalOnDisk(was: { bin: string; binary: string; bridge: string }): string | null {
  if (aBuildRuns()) return "a borgo build is running, or was stopped before its end: run borgo build to its end first";
  const other = rebuildBeforeServing();
  if (other) return `${other}: run borgo build`;
  const why = buildReasons();
  if (why.length) return `the build here is not whole (${why.join("; ")}): run borgo build`;
  if (goBuildWasRefused(was.bin)) return "the last borgo build failed at its Go side: run it again";
  if (builtBridge() !== was.bridge) return "the new build has another api (its routes, or the shapes that cross them), and that is in the Go binary, which a reload does not replace: restart borgo start";
  let now = "";
  try {
    now = binaryOf(was.bin);
  } catch {}
  if (now !== was.binary) return `${was.bin} is not the program that is running: something changed in Go, or in the routes that api/*.ts declares, and a reload changes the pages alone: restart borgo start`;
  return null;
}

const logged = (line: string) => console.log(`  ${c.dim(`${g.dot} ${line}`)}`);
// the pages are served whatever becomes of the record
function recordServed(build: string, say: (line: string) => void): void {
  try {
    markServed(build);
  } catch (error) {
    // nor can a build run here, to take files away
    if (readOnly(error)) return;
    say(`.borgo/served.json could not be written (${(error as Error).message}): the next borgo build does not know that this build is being served, and may take its files away. Let the server's user write in .borgo, and start it again`);
  }
}

// a server that cannot be reloaded answers all the same, with the reason
export const APART =
  "the front and the render service are two commands here, joined by BORGO_LINK_DIR, and neither can start processes for the other: replace the render service's container (or restart the command) with the new build - the front finds it on the same socket - and the front's too when Go changed";
export async function refuseReloads(why: string): Promise<void> {
  try {
    await keepControl(async (say) => (say(why), false), () => false, logged);
  } catch {
    // borgo reload finds nobody, and says that
  }
}

export async function holdReload(s: Serving): Promise<void> {
  // taken now, moments after the front was started. One that was put here
  // meanwhile is of a later time, and is not the one that is running
  const was = { bin: s.bin, bridge: builtBridge(), binary: statSync(s.bin).mtimeMs > s.since ? "" : binaryOf(s.bin) };
  const front = async (order?: object, method = "POST"): Promise<{ status: number; body: { build?: string; draining?: number; served?: boolean; error?: string } }> => {
    const res = await fetch(`${s.api}/__borgo/reload`, {
      method: order ? method : "GET",
      headers: { [INTERNAL_KEY_HEADER]: s.key, "Content-Type": "application/json" },
      ...(order ? { body: JSON.stringify(order) } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(order && method === "POST" ? ANSWER_WAIT : 5_000),
    });
    return { status: res.status, body: (await res.json()) as { build?: string } };
  };
  // the front read the build at its own boot, and says which. It was started a
  // moment ago and may not listen yet: a first start reads a cold binary. One
  // that never does ends this process
  let first = await front().catch(() => null);
  for (let wait = 50; !first && !s.stopping(); wait = Math.min(wait * 2, 1_000)) {
    await Bun.sleep(wait);
    first = await front().catch(() => null);
  }
  if (!first) return;
  let build = first.body.build ?? "";
  recordServed(build, logged);
  let boot = s.boot;
  let server: Server<unknown> | null = s.server;
  let current = s.renders;
  let busy = false;
  // the build before, while it still answers: over when it is done, and `cut`
  // for a next reload that will not wait any longer
  let leaving: { over: Promise<void>; cut: () => void } | null = null;

  const retire = (renders: Subprocess[], inProcess: Server<unknown> | null) => {
    let cut = false;
    const over = (async () => {
      for (let wait = 100; !cut && !s.stopping(); wait = Math.min(wait * 2, 1_000)) {
        await Bun.sleep(wait);
        const left = await front().then(({ body }) => body.draining ?? 0, () => 1);
        if (!left) break;
      }
      // the front is finishing these answers within the time a stop has, and
      // needs these processes for them: they end with this one, after it
      if (s.stopping()) return;
      // what a page began and did not wait for has a second more
      if (!cut) await Bun.sleep(1_000);
      void inProcess?.stop(true);
      for (const child of renders) child.kill("SIGKILL");
    })();
    leaving = { over, cut: () => (cut = true) };
    void over.then(() => (leaving = null));
  };

  const reload = async (say: (line: string) => void): Promise<boolean> => {
    const started = performance.now();
    const next = readBuildId();
    const refused = refusalOnDisk(was);
    if (refused) return say(refused), false;
    if (next === build) return say(`build ${short(build)} is being served already`), true;
    if (leaving) {
      say("the build before is still finishing its last answers: waiting for it");
      const { over, cut } = leaving;
      const late = setTimeout(cut, graceMs(s.env.BORGO_SHUTDOWN_TIMEOUT));
      await over;
      clearTimeout(late);
      if (s.stopping()) return say("the server is stopping"), false;
    }
    boot = Math.max(Date.now(), boot + 1);
    const children: Subprocess[] = [];
    const drop = (why: string) => {
      for (const child of children) child.kill("SIGKILL");
      say(why);
      return false;
    };
    const ports = await freePorts(s.processes);
    const { promise: late, resolve: giveUp } = Promise.withResolvers<RenderSaid>();
    const timer = setTimeout(() => giveUp({ refused: `the new pages were not ready within ${BOOT_WAIT / 1_000} seconds` }), BOOT_WAIT);
    const said = await Promise.all(
      ports.map((port) => {
        const { promise, resolve } = Promise.withResolvers<RenderSaid>();
        children.push(s.start(port, boot, next, resolve));
        return Promise.race([promise, late]);
      }),
    );
    clearTimeout(timer);
    for (const one of said) {
      if ("refused" in one) return drop(`the new pages do not start: ${one.refused}`);
      if (one.ready !== next) return drop("another borgo build has run since: reload again");
    }
    const again = refusalOnDisk(was);
    if (again) return drop(again);
    if (s.stopping()) return drop("the server is stopping");
    const order = { render: ports.map((port) => `http://127.0.0.1:${port}`), boot: String(boot), build: next };
    let answer = await front(order).catch(() => null);
    // no answer is not a no. The order is taken back, and the front says
    // whether it had moved: only then are these processes nobody's, or the
    // app's. Until it says so neither is done; one that never does is gone,
    // and this process with it
    for (let wait = 200; !answer; wait = Math.min(wait * 2, 5_000)) {
      if (s.stopping()) return say("the server is stopping"), false;
      const back = await front({ boot: order.boot }, "DELETE").catch(() => null);
      if (typeof back?.body.served === "boolean") answer = back.body.served ? back : { status: 409, body: {} };
      else await Bun.sleep(wait);
    }
    if (answer.status !== 200) return drop(answer.body.error?.replace(/^borgo: /, "") ?? "the front did not take the new pages");
    // it is done: from here the new processes are the app's
    const [old, inProcess] = [current, server];
    build = next;
    current = children;
    server = null;
    for (const child of children) s.adopt(child);
    for (const child of old) s.dismiss(child);
    retire(old, inProcess);
    recordServed(build, say);
    say(`serving build ${short(build)}, in ${fmtMs(performance.now() - started)}`);
    const waiting = answer.body.draining ?? 0;
    if (waiting) say(`${waiting} ${waiting === 1 ? "answer" : "answers"} of the build before still on the way, from the processes that began them`);
    return true;
  };

  await keepControl(async (say) => {
    if (busy) return say("another reload is under way"), false;
    busy = true;
    const told = (line: string) => {
      console.log(`  ${c.terracotta(g.change)} reload: ${line}`);
      say(line);
    };
    try {
      return await reload(told);
    } finally {
      busy = false;
    }
  }, s.stopping, logged).catch((error) => {
    if (!readOnly(error)) throw error;
  });
}
