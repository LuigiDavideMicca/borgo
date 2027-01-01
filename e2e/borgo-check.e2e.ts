import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// The example is held to what borgo asks of a site: `borgo check --browser
// --strict` against the build under test. No broken link, every page with its
// canonical address, its language and a link's preview, nothing in the
// console of a visitor, and no page wider than a phone at 360, 393 and 430
// pixels - the nav once ran to 708. Alone, after the specs that write tasks:
// a task deleted between the crawl listing it and reading it is a broken link.
test("the example passes borgo check --browser --strict", async ({ baseURL }) => {
  test.setTimeout(300_000);
  const repo = process.cwd();
  const target = baseURL!.replace("localhost", "127.0.0.1");
  const done = spawnSync("bun", [join(repo, "packages", "borgo", "src", "cli.ts"), "check", target, "--browser", "--strict", "--json"], {
    windowsHide: true,
    cwd: join(repo, "examples", "tasks"),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, BORGO_HOST: "127.0.0.1" },
  });
  let report: { pages: string[]; findings: unknown[]; browser: string };
  try {
    report = JSON.parse(done.stdout);
  } catch {
    throw new Error(`borgo check printed no report (exit ${done.status}):\n${done.stdout}\n${done.stderr}`);
  }
  expect(report.findings).toEqual([]);
  expect(report.browser).toBe("ran");
  expect(report.pages.length).toBeGreaterThan(25);
  expect(done.status).toBe(0);
});
