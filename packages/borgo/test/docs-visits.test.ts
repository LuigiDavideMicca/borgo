// The visit-count script of docs/recipe-counting-visits.md, as the page prints it, run on a
// log that holds every kind of line the access log writes: what it counts is
// what the page says it counts, and nothing else.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const recipes = readFileSync(join(import.meta.dir, "../../../docs/recipe-counting-visits.md"), "utf8");

const script = (() => {
  const found = /```ts\r?\n(\/\/ visits\.ts:[\s\S]*?)```/.exec(recipes);
  if (!found) throw new Error("the visits.ts block of docs/recipe-counting-visits.md was not found");
  return found[1];
})();

const line = (day: string, rest: Record<string, unknown>) =>
  JSON.stringify({ time: `${day}T10:00:00.000+01:00`, level: "INFO", msg: "request", request_id: "r", method: "GET", route: "", bytes: 1, duration_ms: 1, client: "203.0.113.9", ...rest });

const log = [
  "borgo: listening on :3000",
  "{not json",
  JSON.stringify({ time: "2026-12-07T10:00:00Z", level: "INFO", msg: "charge failed", method: "GET", path: "/", kind: "document", status: 200 }),
  // counted
  line("2026-12-07", { kind: "document", path: "/", status: 200, country: "IT" }),
  line("2026-12-07", { kind: "document", path: "/", status: 304, country: "IT" }),
  line("2026-12-07", { kind: "view", path: "/blog/[slug]", status: 204, country: "IT" }),
  line("2026-12-07", { kind: "view", path: "/blog/[slug]", status: 204, country: "IT" }),
  line("2026-12-07", { kind: "view", path: "/blog/[slug]", status: 204 }),
  line("2026-12-08", { kind: "document", path: "/blog/[slug]", status: 200, country: "" }),
  line("2026-12-08", { kind: "view", path: "/", status: 204, country: "DE" }),
  // not counted
  line("2026-12-07", { kind: "prefetch", path: "/blog/[slug]", status: 200, country: "IT" }),
  line("2026-12-07", { kind: "prefetch", path: "/about", status: 200, country: "IT" }),
  line("2026-12-07", { kind: "props", path: "/blog/[slug]", status: 200, country: "IT" }),
  line("2026-12-07", { kind: "document", path: "/wp-admin/[...]", status: 404, country: "IT" }),
  line("2026-12-07", { kind: "document", path: "/account", status: 303, country: "IT" }),
  line("2026-12-07", { kind: "document", path: "/", status: 200, method: "HEAD", country: "IT" }),
  line("2026-12-07", { kind: "view", path: "/nowhere/[...]", status: 404, country: "IT" }),
  line("2026-12-07", { kind: "action", path: "/", status: 200, method: "POST", country: "IT" }),
  line("2026-12-07", { kind: "api", path: "/api/tasks", status: 200, country: "IT" }),
  line("2026-12-07", { kind: "asset", path: "/logo.svg", status: 200, country: "IT" }),
  line("2026-12-07", { kind: "redirect", path: "/todo", status: 308, country: "IT" }),
  line("2026-12-07", { kind: "monitor", path: "/healthz", status: 200 }),
  line("2026-12-07", { kind: "websocket", path: "/ws", status: 101 }),
  line("2026-12-07", { kind: "other", path: "/__borgo/[...]", status: 404 }),
  // a line written before 1.3, with no kind: it cannot say what it was
  line("2026-12-06", { path: "/", route: "/", status: 200 }),
].join("\n");

test("the recipe's script counts documents and views, and nothing else", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-visits-"));
  try {
    writeFileSync(join(dir, "visits.ts"), script);
    const run = Bun.spawnSync(["bun", "visits.ts"], { cwd: dir, stdin: new TextEncoder().encode(log + "\n"), stdout: "pipe", stderr: "pipe" });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trimEnd().split("\n")).toEqual([
      "2026-12-07\t/\tIT\t2",
      "2026-12-07\t/blog/[slug]\t-\t1",
      "2026-12-07\t/blog/[slug]\tIT\t2",
      "2026-12-08\t/\tDE\t1",
      "2026-12-08\t/blog/[slug]\t-\t1",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
