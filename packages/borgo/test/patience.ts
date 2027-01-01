// What the tests of this folder share about time: none of it a test.
import { rmSync } from "node:fs";

// The best of several measures, which stop at the first that is under the budget. What a stall of the machine adds is in
// one measure and not in the next; what the code itself costs is in all of them.
export async function best(budget: number, run: () => unknown, times = 5): Promise<number> {
  let least = Infinity;
  for (let i = 0; i < times && least >= budget; i++) {
    const began = performance.now();
    await run();
    least = Math.min(least, performance.now() - began);
  }
  return least;
}

// The same for code that reads with a regular expression. Each measure after the first is in a process of its own:
// JavaScriptCore gives a pattern up that took too long and answers for it at once from then on, so a second measure here
// of one that takes two seconds takes half a millisecond. `code` is a module's, and does what `run` does: its imports
// and what it prepares, and then `run = () => ...`.
export async function bestAnew(budget: number, run: () => unknown, code: string, times = 5): Promise<number> {
  let least = await best(budget, run, 1);
  const module = `let run;\n${code}\nconst began = performance.now();\nawait run();\nconsole.log("TOOK " + (performance.now() - began));`;
  for (let i = 1; i < times && least >= budget; i++) {
    const child = Bun.spawnSync([process.execPath, "-e", module], { cwd: import.meta.dir, windowsHide: true, timeout: 60_000 });
    const said = /^TOOK (\S+)/m.exec(child.stdout.toString());
    // (one that was stopped took longer than any budget)
    if (!said && child.exitCode !== null && child.exitCode !== 0) throw new Error(child.stderr.toString());
    if (said) least = Math.min(least, Number(said[1]));
  }
  return least;
}

/** Waits for something to be so, and says what never was. */
export async function until(what: string, is: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  for (const end = Date.now() + ms; !(await is()); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`never came: ${what}`);
}

/** Removes them, however long Windows holds the files of a process that has just ended. What stays held is an error. */
export async function removed(...paths: (string | undefined)[]): Promise<void> {
  for (const path of paths) {
    if (!path) continue;
    for (const end = Date.now() + 30_000; ; await Bun.sleep(250)) {
      try {
        rmSync(path, { recursive: true, force: true });
        break;
      } catch (error) {
        if (Date.now() > end) throw error;
      }
    }
  }
}
