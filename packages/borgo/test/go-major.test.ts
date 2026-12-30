import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goBinName } from "../src/util";
import { binaryOfOtherMajor, otherMajor, refuseOtherMajor } from "../src/go-major";

// The npm half of 2.0 beside the Go half of 1.x: refused by build, dev and start (BORGO_E1006). And what is no such
// app, which has to go on: a workspace, a replace, a module built from its folder.
const V1 = "github.com/LuigiDavideMicca/borgo";
const V2 = `${V1}/v2`;
const CLI = join(import.meta.dir, "../src/cli.ts");
let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
const app = (files: Record<string, string>) => {
  dir = mkdtempSync(join(tmpdir(), "borgo-major-"));
  for (const [file, text] of Object.entries({ "pages/index.tsx": "export default () => <p>x</p>;\n", ...files })) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
const run = (env: Record<string, string | undefined>, ...args: string[]) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, CLI, ...args], { cwd: dir, windowsHide: true, timeout: 30_000, env: { ...process.env, BORGO_HOST: "127.0.0.1", NODE_ENV: "production", NO_COLOR: "1", SESSION_SECRET: "x".repeat(40), ...env } });
  return { exitCode, said: `${stdout}\n${stderr}` };
};

describe("go.mod", () => {
  for (const [what, mod, other] of [
    ["1.x required", `require ${V1} v1.7.0`, V1],
    ["1.x in a block, quoted and tagged", `require (\n\tgorm.io/gorm v1.31.2\n\t"${V1}" v1.7.0 // x-release-please-version\n)`, V1],
    ["1.x required, and replaced by a folder", `require ${V1} v1.7.0\n\nreplace ${V1} => ../borgo`, V1],
    ["2.x required", `require ${V2} v2.0.0`, null],
    ["2.x required, and replaced by a folder", `require ${V2} v2.0.0\n\nreplace ${V2} => ../..`, null],
    ["2.x of a commit", `require ${V2} v2.0.1-0.20261230101010-abcdefabcdef`, null],
    ["both: a package made for 1.x, which borgogen names", `require (\n\t${V2} v2.0.0\n\t${V1} v1.7.0 // indirect\n)`, null],
    ["no line for it: a workspace (go.work)", "require gorm.io/gorm v1.31.2", null],
    ["a comment, a tool and a replace alone", `// require ${V1} v1.7.0\n// replace ${V1} => ../x\ntool ${V1}/cmd/borgogen\nreplace ${V1} => ../x`, null],
    ["a module beside it", `require ${V1}/imagecodec v1.7.0`, null],
  ] as const) test(what, () => expect(otherMajor(`module app\n\ngo 1.27.5\n\n${mod}\n`, "2.0.0")).toBe(other));

  test("no go.mod is not judged", () => expect(() => refuseOtherMajor(app({}))).not.toThrow());
});

describe("the binary", () => {
  const built = (...lines: string[]) => `\0\x01MZ${"\0".repeat(300)}path\tapp\nmod\tapp\t(devel)\t\n${lines.join("\n")}\nbuild\t-compiler=gc\n\0\0`;
  for (const [what, lines, other] of [
    ["1.x", [`dep\t${V1}\tv1.7.0\th1:abc=`], true],
    ["1.x from a folder", [`dep\t${V1}\tv1.7.0`, "=>\t../borgo\t(devel)\t"], true],
    ["2.x", [`dep\t${V2}\tv2.0.0\th1:abc=`], false],
    ["2.x from a folder", [`dep\t${V2}\tv2.0.0`, "=>\t../..\t(devel)\t"], false],
    ["2.x of a workspace", [`dep\t${V2}\t(devel)\t`], false],
    ["both", [`dep\t${V1}\tv1.7.0\th1:abc=`, `dep\t${V2}\tv2.0.0\th1:abc=`], false],
    ["a module beside it alone", [`dep\t${V1}/ldap\tv1.7.0\th1:abc=`], false],
    ["built with no record of its modules", [], false],
  ] as const) test(what, () => {
    const bin = join(app({ api: built(...lines) }), "api");
    expect(binaryOfOtherMajor(bin, "2.0.0") !== null).toBe(other);
  });
});

test("borgo build and borgo dev stop before they write anything, with the command that mends it", () => {
  app({ "go.mod": `module app\n\ngo 1.27.5\n\nrequire ${V1} v1.7.0\n` });
  for (const command of ["build", "dev"]) {
    const { exitCode, said } = run({}, command);
    expect([exitCode, said.includes(`go.mod requires ${V1}, and borgo-framework`), said.includes("`bunx borgo upgrade --write`"), said.includes("BORGO_E1006")]).toEqual([1, true, true, true]);
  }
  expect([...new Bun.Glob("{.borgo,public,dist}/**").scanSync({ cwd: dir, dot: true })]).toEqual([]);
});

test("borgo start, whole or the front alone, refuses the binary an upgrade left behind", () => {
  app({ [`dist/${goBinName()}`]: `dep\t${V1}\tv1.7.0\n` });
  // (a directory for the link is refused on Windows before anything else)
  const whole = ["", "start"] as const;
  for (const [link, ...args] of process.platform === "win32" ? [whole] : ([whole, [join(dir, "link"), "start", "--front"]] as const)) {
    const { exitCode, said } = run({ BORGO_LINK_DIR: link || undefined }, ...args);
    expect([exitCode, said.includes(`was built with ${V1}, and borgo-framework`), said.includes("BORGO_E1006")]).toEqual([1, true, true]);
  }
});

test("borgo dev outside an app says where to run it, and leaves nothing behind", () => {
  dir = mkdtempSync(join(tmpdir(), "borgo-major-"));
  const { exitCode, said } = run({}, "dev");
  expect([exitCode, said.includes("no pages/ directory here - run borgo from the app root"), said.includes("go.mod")]).toEqual([1, true, false]);
  expect([...new Bun.Glob("**").scanSync({ cwd: dir, dot: true })]).toEqual([]);
});
