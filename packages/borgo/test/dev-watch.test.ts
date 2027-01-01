import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeRuntimeImages } from "../src/build";
import type { StartToken } from "../src/parent-watch";
import {
  applyEnvFiles,
  createChangeBatcher,
  createContentDedup,
  createDirectoryIndex,
  createRebuildQueue,
  envFileOwnership,
  gitignoredMatcher,
  ignored,
  readDevLock,
  readEnvFiles,
  rebuildSides,
  watchedSide,
  watchIgnores,
} from "../src/dev";
import { propsPathEnabled } from "../src/runtime";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// the browser ignores an update naming a page other than the one on screen:
// a window carrying only its last file drops a "Save All" in silence
describe("createChangeBatcher", () => {
  test("every file in one window rides the rebuild it caused", async () => {
    const flushes: Array<[string, string[]]> = [];
    const schedule = createChangeBatcher(20, (side, files) => flushes.push([side, files]));

    schedule("pages/index.tsx", "app");
    await sleep(5);
    schedule("pages/about.tsx", "app");
    await sleep(60);

    // one rebuild, both files
    expect(flushes).toHaveLength(1);
    expect(flushes[0][0]).toBe("app");
    expect(flushes[0][1].sort()).toEqual(["pages/about.tsx", "pages/index.tsx"]);
  });

  test("the same file saved twice is one entry, not two", async () => {
    const flushes: string[][] = [];
    const schedule = createChangeBatcher(20, (_side, files) => flushes.push(files));
    schedule("pages/index.tsx", "app");
    schedule("pages/index.tsx", "app");
    await sleep(60);
    expect(flushes).toEqual([["pages/index.tsx"]]);
  });

  test("sides stay independent, and each carries its own set", async () => {
    const flushes: Array<[string, string[]]> = [];
    const schedule = createChangeBatcher(20, (side, files) => flushes.push([side, files]));
    schedule("main.go", "api");
    schedule("pages/index.tsx", "app");
    schedule("style.scss", "css");
    await sleep(60);
    expect(flushes.map(([side]) => side).sort()).toEqual(["api", "app", "css"]);
    for (const [, files] of flushes) expect(files).toHaveLength(1);
  });

  test("a later window starts empty instead of replaying the last one", async () => {
    const flushes: string[][] = [];
    const schedule = createChangeBatcher(20, (_side, files) => flushes.push(files));
    schedule("pages/a.tsx", "app");
    await sleep(60);
    schedule("pages/b.tsx", "app");
    await sleep(60);
    expect(flushes).toEqual([["pages/a.tsx"], ["pages/b.tsx"]]);
  });

  test("a file arriving during the window extends it rather than splitting it", async () => {
    const flushes: string[][] = [];
    const schedule = createChangeBatcher(30, (_side, files) => flushes.push(files));
    schedule("a.tsx", "app");
    await sleep(20);
    schedule("b.tsx", "app");
    await sleep(20);
    // still inside the extended window
    expect(flushes).toHaveLength(0);
    schedule("c.tsx", "app");
    await sleep(70);
    expect(flushes).toEqual([["a.tsx", "b.tsx", "c.tsx"]]);
  });
});

// Found on windows, traced in e2e/fastrefresh: a save of ping.go 400 ms after
// another. Each queued a whole rebuild of its own; the one already running
// compiled what was on disk by then, the second save's bytes, and the one
// that waited compiled them again. From there every rebuild ran one save
// late, and the page saved after the last of them waited 12 s behind an
// "api binary unchanged" for a reload the test gives 20 s
describe("createRebuildQueue", () => {
  type Run = { side: string; files: string[]; signal: AbortSignal; finish: () => void };
  const harness = () => {
    const runs: Run[] = [];
    const push = createRebuildQueue(
      (side, files, signal) => new Promise<void>((resolve) => runs.push({ side, files, signal, finish: resolve })),
    );
    return { runs, push };
  };

  test("one rebuild at a time, in the order the saves came", async () => {
    const { runs, push } = harness();
    push("api", ["main.go"]);
    push("app", ["pages/index.tsx"]);
    await sleep(5);
    expect(runs.map((r) => r.side)).toEqual(["api"]);
    runs[0].finish();
    await sleep(5);
    expect(runs.map((r) => r.side)).toEqual(["api", "app"]);
    expect(runs[1].files).toEqual(["pages/index.tsx"]);
  });

  test("a save of the side being rebuilt tells that rebuild it is building what is no longer on disk", async () => {
    const { runs, push } = harness();
    push("api", ["api/ping.go"]);
    await sleep(5);
    expect(runs[0].signal.aborted).toBe(false);
    push("api", ["api/users.go"]);
    expect(runs[0].signal.aborted).toBe(true);
    // the one that replaces it starts when the first has let go, and builds for both saves
    expect(runs).toHaveLength(1);
    runs[0].finish();
    await sleep(5);
    expect(runs).toHaveLength(2);
    expect(runs[1].files).toEqual(["api/ping.go", "api/users.go"]);
    expect(runs[1].signal.aborted).toBe(false);
  });

  test("three saves during one slow build are two rebuilds, not four, and a page saved after them waits for one", async () => {
    const { runs, push } = harness();
    push("api", ["api/ping.go"]);
    await sleep(5);
    push("api", ["api/ping.go"]);
    push("api", ["api/ping.go"]);
    push("api", ["api/ping.go"]);
    push("app", ["pages/_layout.tsx"]);
    runs[0].finish();
    await sleep(5);
    expect(runs.map((r) => r.side)).toEqual(["api", "api"]);
    expect(runs[1].files).toEqual(["api/ping.go"]);
    runs[1].finish();
    await sleep(5);
    expect(runs.map((r) => r.side)).toEqual(["api", "api", "app"]);
    expect(runs[2].signal.aborted).toBe(false);
  });

  test("a save of another side leaves the running rebuild alone", async () => {
    const { runs, push } = harness();
    push("api", ["main.go"]);
    await sleep(5);
    push("app", ["pages/index.tsx"]);
    push("css", ["style.scss"]);
    expect(runs[0].signal.aborted).toBe(false);
  });

  test("a save of a side that waits joins the rebuild that waits, with its files", async () => {
    const { runs, push } = harness();
    push("api", ["main.go"]);
    await sleep(5);
    push("app", ["pages/index.tsx"]);
    push("app", ["pages/about.tsx"]);
    push("app", ["pages/index.tsx"]);
    runs[0].finish();
    await sleep(5);
    expect(runs).toHaveLength(2);
    expect(runs[1].files).toEqual(["pages/index.tsx", "pages/about.tsx"]);
    runs[1].finish();
    await sleep(5);
    expect(runs).toHaveLength(2);
  });

  test("a rebuild that throws is reported, and the next one still runs", async () => {
    const seen: string[] = [];
    const reported: unknown[] = [];
    const push = createRebuildQueue(
      async (side) => {
        seen.push(side);
        if (side === "api") throw new Error("boom");
      },
      (error) => reported.push(error),
    );
    push("api", ["main.go"]);
    push("app", ["pages/index.tsx"]);
    await sleep(10);
    expect(seen).toEqual(["api", "app"]);
    expect(reported).toHaveLength(1);
    // and the queue is not left thinking the failed one still runs
    push("api", ["main.go"]);
    await sleep(10);
    expect(seen).toEqual(["api", "app", "api"]);
  });
});

// "kill it and save again" must be actionable: that save writes identical bytes
describe("createContentDedup", () => {
  const withFile = (fn: (file: string, write: (text: string) => void) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-dedup-"));
    const file = join(dir, "main.go");
    try {
      fn(file, (text) => writeFileSync(file, text));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("the first sight of a file is a change, an identical second is not", () => {
    withFile((file, write) => {
      const dedup = createContentDedup(readFileSync);
      write("package main");
      expect(dedup.isUnchanged(file)).toBe(false);
      expect(dedup.isUnchanged(file)).toBe(true);
      write("package main // edited");
      expect(dedup.isUnchanged(file)).toBe(false);
    });
  });

  test("forget() lets the next identical save through", () => {
    withFile((file, write) => {
      const dedup = createContentDedup(readFileSync);
      write("package main");
      expect(dedup.isUnchanged(file)).toBe(false);
      expect(dedup.isUnchanged(file)).toBe(true);
      // the swap failed and the user was told to save again; the bytes on disk
      // are the same ones, and swallowing that save leaves the api down in
      // silence with the message still on screen
      dedup.forget();
      expect(dedup.isUnchanged(file)).toBe(false);
    });
  });

  test("an unreadable file forgets its hash, so recreating it rebuilds", () => {
    withFile((file, write) => {
      const dedup = createContentDedup(readFileSync);
      write("package main");
      expect(dedup.isUnchanged(file)).toBe(false);
      rmSync(file);
      // deleted: unreadable is not "unchanged"
      expect(dedup.isUnchanged(file)).toBe(false);
      // git stash pop restores byte-identical content, and it must rebuild
      write("package main");
      expect(dedup.isUnchanged(file)).toBe(false);
    });
  });

  // a save empties the file and then writes it, and linux tells of the two in
  // one event, which may be read in between: two saves both read empty were
  // one, and the second was never drawn
  test("two saves both heard of while the file was empty are two changes", () => {
    withFile((file, write) => {
      const dedup = createContentDedup(readFileSync);
      write("");
      expect(dedup.isUnchanged(file)).toBe(false);
      write("one");
      dedup.taken(file);
      write("");
      expect(dedup.isUnchanged(file)).toBe(false);
      write("two");
      dedup.taken(file);
      // the straggler of a write already taken is still none
      expect(dedup.isUnchanged(file)).toBe(true);
    });
  });

  test("a save back to what an event read, and the rebuild did not, is a change", () => {
    withFile((file, write) => {
      const dedup = createContentDedup(readFileSync);
      write("a");
      expect(dedup.isUnchanged(file)).toBe(false);
      write("b"); // no event of its own
      dedup.taken(file);
      write("a");
      expect(dedup.isUnchanged(file)).toBe(false);
    });
  });

  test("taken() keeps nothing of a file that is gone", () => {
    withFile((file, write) => {
      const dedup = createContentDedup(readFileSync);
      write("a");
      expect(dedup.isUnchanged(file)).toBe(false);
      rmSync(file);
      dedup.taken(file);
      write("a");
      expect(dedup.isUnchanged(file)).toBe(false);
    });
  });

  test("files are tracked independently", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-dedup-"));
    try {
      const a = join(dir, "a.go");
      const b = join(dir, "b.go");
      writeFileSync(a, "same");
      writeFileSync(b, "same");
      const dedup = createContentDedup(readFileSync);
      expect(dedup.isUnchanged(a)).toBe(false);
      // identical contents, different file: still a change
      expect(dedup.isUnchanged(b)).toBe(false);
      expect(dedup.isUnchanged(a)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // windows reports a "change" for a file the build only read, when the read
  // moved a stale last-access time. Traced in e2e/fastrefresh: one save of
  // pages/refresh.tsx, then "i18n.ts changed", "feeds.ts, fonts.ts, ...
  // changed" and four more, each a restart of the render service
  describe("an event for a file that was only read", () => {
    const SINCE = 1_000_000;
    const at = (mtimeMs: number, ctimeMs = mtimeMs) => () => ({ mtimeMs, ctimeMs });

    test("the first event for a file not written since the session began is not a change", () => {
      const dedup = createContentDedup(() => Buffer.from("source"), { since: SINCE, times: at(SINCE - 5_000) });
      expect(dedup.isUnchanged("i18n.ts")).toBe(true);
      expect(dedup.isUnchanged("i18n.ts")).toBe(true);
    });

    test("a save made after one is a change: the read left its hash to compare with", () => {
      let text = "before";
      let times = at(SINCE - 5_000);
      const dedup = createContentDedup(() => Buffer.from(text), { since: SINCE, times: () => times() });
      expect(dedup.isUnchanged("i18n.ts")).toBe(true);
      text = "after";
      times = at(SINCE + 60_000);
      expect(dedup.isUnchanged("i18n.ts")).toBe(false);
    });

    test("the first event for a file written since the session began is a change", () => {
      const dedup = createContentDedup(() => Buffer.from("source"), { since: SINCE, times: at(SINCE + 1) });
      expect(dedup.isUnchanged("pages/index.tsx")).toBe(false);
    });

    test("a file put back with its old modification time is a change: its ctime says it was replaced", () => {
      const dedup = createContentDedup(() => Buffer.from("restored"), { since: SINCE, times: at(SINCE - 86_400_000, SINCE + 1) });
      expect(dedup.isUnchanged("pages/index.tsx")).toBe(false);
    });

    test("after forget(), the identical save the user is told to make still rebuilds", () => {
      let times = at(SINCE - 5_000);
      const dedup = createContentDedup(() => Buffer.from("same bytes"), { since: SINCE, times: () => times() });
      expect(dedup.isUnchanged("main.go")).toBe(true);
      dedup.forget();
      times = at(SINCE + 60_000);
      expect(dedup.isUnchanged("main.go")).toBe(false);
    });

    test("a file whose times cannot be read is a change, as one with no session start is", () => {
      const unreadable = createContentDedup(() => Buffer.from("source"), {
        since: SINCE,
        times: () => {
          throw new Error("ENOENT");
        },
      });
      expect(unreadable.isUnchanged("a.ts")).toBe(false);
      expect(createContentDedup(() => Buffer.from("source"), { times: at(0) }).isUnchanged("a.ts")).toBe(false);
    });

    test("on a real disk: a file from before the session, read, is not a change; saved, it is", () => {
      const dir = mkdtempSync(join(tmpdir(), "borgo-dedup-"));
      try {
        const file = join(dir, "feeds.ts");
        writeFileSync(file, "export default {};");
        const made = statSync(file);
        const since = Math.max(made.mtimeMs, made.ctimeMs) + 1;
        const dedup = createContentDedup(readFileSync, { since, times: statSync });
        expect(dedup.isUnchanged(file)).toBe(true);
        writeFileSync(file, "export default { changed: true };");
        utimesSync(file, new Date(since + 5_000), new Date(since + 5_000));
        expect(dedup.isUnchanged(file)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

test("importing dev.ts is inert", () => {
  expect(typeof createChangeBatcher).toBe("function");
  expect(propsPathEnabled()).toBe(true);
});

describe("gitignoredMatcher", () => {
  // an app that writes uploads or a sqlite file inside its own directory
  // overflowed the watcher's event queue, and an overflow forces a full
  // rebuild that restarts the front server with requests in flight
  test("plain names and bare extension globs are ignored, at the root", () => {
    const ignore = gitignoredMatcher("node_modules/\nuploads/\n*.db\n.env\n");
    expect(ignore("uploads/a1b2c3")).toBe(true);
    expect(ignore(String.raw`uploads\a1b2c3`)).toBe(true);
    expect(ignore("tasks.db")).toBe(true);
    expect(ignore("data/app.DB")).toBe(true);
    expect(ignore(".env")).toBe(true);
  });

  test("source is never ignored by a name that merely appears inside it", () => {
    const ignore = gitignoredMatcher("uploads/\n*.db\n");
    expect(ignore("pages/uploads.tsx")).toBe(false);
    expect(ignore("api/uploads.go")).toBe(false);
    expect(ignore("pages/index.tsx")).toBe(false);
  });

  // the grammar is deliberately literal: a pattern this cannot read must
  // leave the file watched, because a silently unwatched page is the one
  // failure mode worse than a noisy rebuild
  test("patterns it does not understand are not guessed at", () => {
    const ignore = gitignoredMatcher("**/tmp\nbuild/*/cache\n!keep.db\nsrc?/\n");
    expect(ignore("pages/tmp/x.tsx")).toBe(false);
    expect(ignore("build/a/cache/x")).toBe(false);
    expect(ignore("srcX/page.tsx")).toBe(false);
  });

  test("folders by how their name begins are ignored, and a file of such a name is not", () => {
    const ignore = gitignoredMatcher("borgo-*/\n");
    expect(ignore("borgo-scratch-x1/pages/index.tsx")).toBe(true);
    expect(ignore(String.raw`borgo-scratch-x1\style.scss`)).toBe(true);
    expect(ignore("borgo-notes.ts")).toBe(false);
    expect(ignore("pages/borgo-x/index.tsx")).toBe(false);
    expect(ignore("borg/x.ts")).toBe(false);
    // what is taken back stays watched, and so does what may be
    for (const back of ["!borgo-kept/", "!/borgo-kept", "!borgo-*/keep.ts", "!*.ts"]) expect(gitignoredMatcher(`borgo-*/\n${back}\n`)("borgo-kept/x.ts")).toBe(false);
  });

  test("a folder made and filled there asks for no rebuild", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-watch-prefix-"));
    try {
      mkdirSync(join(dir, "borgo-x/pages"), { recursive: true });
      writeFileSync(join(dir, "borgo-x/pages/index.tsx"), "");
      const asked = (text: string) => {
        const ignore = gitignoredMatcher(text);
        return createDirectoryIndex(dir, (file) => (watchIgnores(file, ignore) ? [] : ["app"])).sidesOf("borgo-x", (one) => !watchIgnores(one, ignore));
      };
      expect(asked("borgo-*/\n")).toEqual([]);
      expect(asked("")).toEqual(["app"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no gitignore, or nothing usable in it, ignores nothing", () => {
    expect(gitignoredMatcher("")("uploads/x")).toBe(false);
    expect(gitignoredMatcher("# just a comment\n\n")("uploads/x")).toBe(false);
  });
});

describe("readDevLock", () => {
  // two dev sessions share public/assets and rename each other's chunks
  // mid-build; the loser reports ENOENT on a name that existed a moment ago
  const live = () => true;
  const dead = () => false;
  const unknown = () => null;

  test("a live session in this directory is reported, ports included", () => {
    const held = readDevLock(JSON.stringify({ pid: 4321, port: "3000", apiPort: "3501" }), live, 99, unknown);
    expect(held).toEqual({ pid: 4321, port: "3000", apiPort: "3501" });
  });

  test("a lock whose process is gone is not a session", () => {
    expect(readDevLock(JSON.stringify({ pid: 4321, port: "3000" }), dead, 99, unknown)).toBeNull();
  });

  test("our own lock is not somebody else's", () => {
    expect(readDevLock(JSON.stringify({ pid: 99, port: "3000" }), live, 99, unknown)).toBeNull();
  });

  // windows hands a freed pid on: a lock left by a killed session named
  // wslhost, and borgo dev refused to start (found while closing phase 7)
  const lockOf = (start: unknown) => JSON.stringify({ pid: 4321, port: "3000", apiPort: "3501", start });
  // the start of whichever pid is asked about: the lock's own, or nothing
  const startOf = (token: StartToken) => (pid: number) => (pid === 4321 ? token : null);

  test("a live pid that started otherwise is not the session", () => {
    expect(readDevLock(lockOf({ clock: "ticks", value: 500 }), live, 99, startOf({ clock: "ticks", value: 501 }))).toBeNull();
    expect(readDevLock(lockOf({ clock: "ms", value: 1_000_000 }), live, 99, startOf({ clock: "ms", value: 1_002_001 }))).toBeNull();
  });

  test("the session that wrote the lock still holds it", () => {
    const held = { pid: 4321, port: "3000", apiPort: "3501" };
    expect(readDevLock(lockOf({ clock: "ticks", value: 500 }), live, 99, startOf({ clock: "ticks", value: 500 }))).toEqual(held);
    // an outside reading may come out late by a little, and early by any
    // amount: the holder records its start only once its runtime is up
    expect(readDevLock(lockOf({ clock: "ms", value: 1_000_000 }), live, 99, startOf({ clock: "ms", value: 1_002_000 }))).toEqual(held);
    expect(readDevLock(lockOf({ clock: "ms", value: 1_000_000 }), live, 99, startOf({ clock: "ms", value: 990_000 }))).toEqual(held);
  });

  test("a start that cannot be told, or a lock without one, keeps refusing", () => {
    expect(readDevLock(lockOf({ clock: "ticks", value: 500 }), live, 99, unknown)).not.toBeNull();
    expect(readDevLock(lockOf(undefined), live, 99, startOf({ clock: "ticks", value: 9 }))).not.toBeNull();
    expect(readDevLock(lockOf(null), live, 99, startOf({ clock: "ticks", value: 9 }))).not.toBeNull();
    expect(readDevLock(lockOf({ clock: "eons", value: 1 }), live, 99, startOf({ clock: "ticks", value: 9 }))).not.toBeNull();
    // a lock from another clock cannot be compared
    expect(readDevLock(lockOf({ clock: "ms", value: 1 }), live, 99, startOf({ clock: "ticks", value: 9 }))).not.toBeNull();
  });

  // the unit above is only the fix if dev() writes its start and asks with
  // the real reader
  test("borgo dev writes its own start and reads the holder's", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/dev.ts", import.meta.url)), "utf8");
    expect(src).toContain("readDevLock(readFileSync(DEV_LOCK, \"utf8\"), pidAlive, process.pid, processStart)");
    expect(src).toContain("start: selfStart() })");
  });

  test("a torn or foreign lock file refuses nobody", () => {
    expect(readDevLock("", live, 99, unknown)).toBeNull();
    expect(readDevLock("{not json", live, 99, unknown)).toBeNull();
    expect(readDevLock(JSON.stringify({ pid: "4321" }), live, 99, unknown)).toBeNull();
  });
});

// a migration is embedded into the go binary: a new or edited .sql must
// rebuild the api, or it applies only after some .go file is saved
test("a changed file asks for the rebuild of the side that embeds it", () => {
  expect(watchedSide("db/migrations/0002_tags.sql")).toBe("api");
  expect(watchedSide("api/notes.go")).toBe("api");
  expect(watchedSide("style.scss")).toBe("css");
  expect(watchedSide("pages/index.tsx")).toBe("app");
  expect(watchedSide("images/hero.jpg")).toBe("app");
  expect(watchedSide("images\\trips\\boat.WEBP")).toBe("app");
  expect(watchedSide("pages/photo.jpg")).toBe(null);
  // the Markdown of content.ts's folders and the images beside it, and nothing outside them
  expect(watchedSide("content/blog/en/hello.md", ["content/blog"])).toBe("app");
  expect(watchedSide("content\\blog\\boat.jpg", ["content/blog"])).toBe("app");
  expect(watchedSide("../docs/start.md", ["../docs"])).toBe("app");
  expect(watchedSide("README.md", ["content/blog"])).toBe(null);
  expect(watchedSide("content/blogs/x.md", ["content/blog"])).toBe(null);
  expect(watchedSide("content/blog/x.md")).toBe(null);
  expect(watchedSide("index.html")).toBe("app");
  // fonts.ts reads them at build, and the render service builds at boot
  expect(watchedSide("fonts/inter-400.woff2")).toBe("app");
  expect(watchedSide("fonts/Inter.TTF")).toBe("app");
  expect(watchedSide("fonts/inter.woff")).toBe("app");
  expect(watchedSide("fonts/inter.otf")).toBe("app");
  expect(watchedSide("fonts/OFL.txt")).toBeNull();
  expect(watchedSide("README.md")).toBeNull();
  expect(watchedSide("notes.sqlite")).toBeNull();
  // the render service reads the messages at boot
  expect(watchedSide("messages/it.json")).toBe("app");
  expect(watchedSide("messages" + String.fromCharCode(92) + "it.json")).toBe("app");
  expect(watchedSide("data/it.json")).toBeNull();
  expect(watchedSide("messages/deep/it.json")).toBeNull();
  // client/'s entries: every file of the folder, whatever a plugin compiles,
  // and a component of vue, svelte or jsx wherever it sits - not any .js
  expect(watchedSide("client/widgets.ts")).toBe("app");
  // a stylesheet an entry imports is bundled with it: the css swap would
  // compile style.scss and leave it as it was
  expect(watchedSide("client/look.css")).toBe("app");
  expect(watchedSide("components/card.css")).toBe("css");
  expect(watchedSide("client/data/strings.txt")).toBe("app");
  expect(watchedSide("client" + String.fromCharCode(92) + "legacy.mjs")).toBe("app");
  expect(watchedSide("client.config.ts")).toBe("app");
  expect(watchedSide("components/Counter.svelte")).toBe("app");
  expect(watchedSide("components/Greeting.vue")).toBe("app");
  expect(watchedSide("components/Counter.jsx")).toBe("app");
  expect(watchedSide("scripts/generated.js")).toBeNull();
});

// a folder renamed, moved away or sent to the recycle bin is one event naming
// the folder, and none for the files in it
describe("a folder moved whole rebuilds what its files would", () => {
  const inTree = (body: (dir: string, index: ReturnType<typeof createDirectoryIndex>) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-dir-index-"));
    try {
      for (const [path, text] of [["pages/blog/deep/a.tsx", "a"], ["pages/blog/look.css", "b"], ["data/lock/pid", "1"], ["uploads/x/report.html", "c"]] as const) {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      const index = createDirectoryIndex(dir, (file) => (file.startsWith("uploads") ? [] : rebuildSides(file)));
      index.scan();
      body(dir, index);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("renamed: the old name and the new one both ask", () => {
    inTree((dir, index) => {
      renameSync(join(dir, "pages/blog"), join(dir, "pages/news"));
      expect(index.sidesOf("pages/blog").sort()).toEqual(["app", "css"]);
      expect(index.sidesOf("pages/news").sort()).toEqual(["app", "css"]);
      // the old one is forgotten: a second event for it asks for nothing
      expect(index.sidesOf("pages/blog")).toEqual([]);
      // and the new one is known when it goes in its turn
      renameSync(join(dir, "pages/news"), join(dir, "gone"));
      expect(index.sidesOf("pages/news/deep")).toEqual(["app"]);
      expect(index.sidesOf("pages/news").sort()).toEqual(["app", "css"]);
    });
  });

  test("a folder with nothing the build reads, an ignored one and a file ask for nothing", () => {
    inTree((dir, index) => {
      mkdirSync(join(dir, "data/other"));
      expect(index.sidesOf("data/other")).toEqual([]);
      expect(index.sidesOf("uploads/x")).toEqual([]);
      rmSync(join(dir, "data/lock"), { recursive: true });
      expect(index.sidesOf("data/lock")).toEqual([]);
      writeFileSync(join(dir, "Makefile"), "all:");
      expect(index.sidesOf("Makefile")).toEqual([]);
      expect(index.sidesOf("never-there")).toEqual([]);
    });
  });

  test("a file saved in a new folder makes the folder known", () => {
    inTree((dir, index) => {
      mkdirSync(join(dir, "pages/shop"));
      expect(index.sidesOf("pages/shop")).toEqual([]);
      writeFileSync(join(dir, "pages/shop/x.tsx"), "x");
      index.saw("pages/shop/x.tsx", ["app"]);
      rmSync(join(dir, "pages/shop"), { recursive: true });
      expect(index.sidesOf("pages/shop")).toEqual(["app"]);
    });
  });
});

// what the build writes itself never rebuilds anything: env/env.gen.go is
// written from env.ts, whose own change already rebuilt the api
test("generated go files are not watched", () => {
  expect(ignored.test("api/borgo.gen.go")).toBe(true);
  expect(ignored.test("env/env.gen.go")).toBe(true);
  expect(ignored.test("env/settings.go")).toBe(false);
});

// borgo font's passing files: the copy of fonts.ts it reads and the files it stages
test("borgo font's staging and check files are not watched", () => {
  expect(ignored.test(".fonts-12-abc.borgo-check.ts")).toBe(true);
  expect(ignored.test("fonts/inter/a.woff2.12-abc.borgo-tmp")).toBe(true);
  expect(ignored.test("fonts/inter/a.woff2.12-abc.borgo-bak")).toBe(true);
  expect(ignored.test("fonts.ts")).toBe(false);
  expect(ignored.test("lib/borgo-check.ts")).toBe(false);
});

// env.ts feeds both sides: the client define and the go env package
test("env.ts rebuilds the pages and the api", () => {
  expect(rebuildSides("env.ts")).toEqual(["app", "api"]);
  expect(rebuildSides("pages/env.ts")).toEqual(["app"]);
  expect(rebuildSides("api/x.go")).toEqual(["api"]);
  expect(rebuildSides("notes.md")).toEqual([]);
  // where the imports lead
  expect([rebuildSides("tsconfig.json"), rebuildSides("lib/tsconfig.json")]).toEqual([["app"], []]);
});

// the template's .gitignore promised the watcher never rebuilt on an upload,
// and nothing read it: an upload rebuilt the app (found by hunt 3)
describe("the watcher honours the app's .gitignore", () => {
  const template = readFileSync(join(import.meta.dir, "../../create-borgo/templates/full/gitignore"), "utf8");
  const gitignored = gitignoredMatcher(template);

  test("an upload is not a change to rebuild for, a page is", () => {
    expect(watchIgnores("uploads/report.html", gitignored)).toBe(true);
    // a windows path, as the watcher reports it
    expect(watchIgnores(["uploads", "dump.sql"].join(String.fromCharCode(92)), gitignored)).toBe(true);
    expect(watchIgnores("pages/index.tsx", gitignored)).toBe(false);
    expect(watchIgnores("api/notes.go", gitignored)).toBe(false);
    // borgo's own outputs, as before
    expect(watchIgnores("public/assets/x.js", () => false)).toBe(true);
  });

  test("borgo dev asks it of every event, and reads it again when it changes", () => {
    const dev = readFileSync(join(import.meta.dir, "../src/dev.ts"), "utf8");
    expect(dev).toContain("if (file && watchIgnores(file, gitignored)) return;");
    expect(dev).toContain('if (file === ".gitignore") gitignored = readGitignore();');
  });
});

// bun reads the env files once, when borgo dev starts: a fixed .env reached
// nothing until the session was restarted, and a malformed one left the app
// down under a "ready" banner
describe("the env files", () => {
  test("are watched, and rebuild through the environment, even when .gitignore names them", () => {
    for (const name of [".env", ".env.local", ".env.development", ".env.production"]) {
      expect(watchedSide(name)).toBe("env");
      expect(rebuildSides(name)).toEqual(["env"]);
      expect(watchIgnores(name, gitignoredMatcher(".env\n.env.*\n"))).toBe(false);
    }
    expect(watchedSide(".env.example")).toBeNull();
    expect(watchedSide("api/.env")).toBeNull();
    expect(watchedSide("my.env")).toBeNull();
  });

  test("a variable the files hold is changed, one they dropped is removed, the shell's is left alone", () => {
    const env: Record<string, string | undefined> = { A: "1", B: "2", SHELL_SET: "from-shell", KEEP: "k" };
    const owned = envFileOwnership(env, { A: "1", B: "2", SHELL_SET: "from-file", KEEP: "k" });
    expect([...owned].sort()).toEqual(["A", "B", "KEEP"]);
    const { changed, shadowed } = applyEnvFiles(env, owned, { A: "10", SHELL_SET: "edited", KEEP: "k", NEW: "n" });
    expect(env).toEqual({ A: "10", SHELL_SET: "from-shell", KEEP: "k", NEW: "n" });
    expect(changed).toEqual(["A", "B", "NEW"]);
    expect(shadowed).toEqual(["SHELL_SET"]);
    expect([...owned].sort()).toEqual(["A", "KEEP", "NEW"]);
    // read again unchanged: nothing to restart for
    expect(applyEnvFiles(env, owned, { A: "10", KEEP: "k", NEW: "n" }).changed).toEqual([]);
    // dropped, then back: the files' again, not mistaken for the shell's
    applyEnvFiles(env, owned, { A: "10", KEEP: "k" });
    expect(env.NEW).toBeUndefined();
    expect(applyEnvFiles(env, owned, { A: "10", KEEP: "k", NEW: "again" }).changed).toEqual(["NEW"]);
    expect(env.NEW).toBe("again");
  });

  test("are read as bun reads them: its precedence, its expansion, the shell's values kept out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-envfiles-"));
    try {
      writeFileSync(join(dir, ".env"), 'A=base\nB="two words"\nC=${A}-x\nD=${HOME_ISH}/d\nSHELL_SET=file\n');
      writeFileSync(join(dir, ".env.local"), "A=local\n");
      const shell = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME_ISH: "/home/me", SHELL_SET: "shell" };
      const env: Record<string, string | undefined> = { ...shell, A: "local", B: "two words", C: "local-x", D: "/home/me/d" };
      const files = await readEnvFiles(dir, env, new Set());
      expect(files).toEqual({ A: "local", B: "two words", C: "local-x", D: "/home/me/d", SHELL_SET: "file" });
      const owned = envFileOwnership(env, files);
      expect([...owned].sort()).toEqual(["A", "B", "C", "D"]);

      writeFileSync(join(dir, ".env.local"), "");
      writeFileSync(join(dir, ".env"), "A=edited\nC=${A}-y\nSHELL_SET=file2\n");
      const { changed, shadowed } = applyEnvFiles(env, owned, await readEnvFiles(dir, env, owned));
      expect(changed).toEqual(["A", "B", "C", "D"]);
      expect(shadowed).toEqual(["SHELL_SET"]);
      expect(env).toEqual({ ...shell, A: "edited", C: "edited-y" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// borgo dev starts the go side before the render service, whose build writes
// .borgo/images.json: on a fresh clone the front found no settings, and an
// app calling ServeImagesFrom was refused its boot
describe("the runtime images of images.ts are there before the go side starts", () => {
  test("written on their own, and taken away when images.ts turns them off", async () => {
    // inside the package, so borgo-framework resolves as it does in an app
    const dir = mkdtempSync(join(import.meta.dir, "..", "borgo-dev-images-"));
    const cwd = process.cwd();
    const write = (config: string) => writeFileSync(join(dir, "images.ts"), `import { defineImages } from ${JSON.stringify(join(import.meta.dir, "../src/index.ts"))};\nexport const images = defineImages(${config});\n`);
    try {
      process.chdir(dir);
      write("{ runtime: { widths: [320, 640] } }");
      await writeRuntimeImages();
      expect(JSON.parse(readFileSync(".borgo/images.json", "utf8")).widths).toEqual([320, 640]);
      write("{}");
      await writeRuntimeImages();
      expect(existsSync(".borgo/images.json")).toBe(false);
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("borgo dev writes them first", () => {
    const dev = readFileSync(join(import.meta.dir, "../src/dev.ts"), "utf8");
    const wrote = dev.indexOf(".writeRuntimeImages(");
    expect(wrote).toBeGreaterThan(0);
    expect(wrote).toBeLessThan(dev.indexOf("if (await startGo()) {"));
  });
});

// the watcher used to be started once the app was ready: a page saved in the
// seconds the first build takes was served as it was before, until saved again
test("borgo dev watches from the beginning of the first build, and rebuilds after it", () => {
  const dev = readFileSync(join(import.meta.dir, "../src/dev.ts"), "utf8");
  const begun = dev.indexOf("const started = start()");
  const watching = dev.indexOf('watch(".", { recursive: true }');
  expect(begun).toBeGreaterThan(0);
  expect(watching).toBeGreaterThan(begun);
  expect(dev.slice(begun, watching)).not.toMatch(/^ {2}await started;/m);
  expect(dev.slice(watching)).toMatch(/^ {2}await started;/m);
});
