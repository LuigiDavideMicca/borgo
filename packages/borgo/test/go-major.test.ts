import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goBinName } from "../src/util";
import { removeApp, writeApp } from "./served-app";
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

// what Go writes into a binary (cmd/link, runtime/debug): the head at a multiple of 16, then two strings
const string = (text: string) => {
  const bytes = Buffer.from(text, "latin1");
  const length: number[] = [];
  for (let n = bytes.length; ; n >>= 7) {
    length.push(n > 127 ? (n & 127) | 128 : n);
    if (n < 128) break;
  }
  return Buffer.concat([Buffer.from(length), bytes]);
};
const HEAD = "\xff Go buildinf:";
const record = (...lines: string[]) => Buffer.concat([Buffer.from(`${HEAD}\x08\x02${"\0".repeat(16)}`, "latin1"), string("go1.27.5"), string(`${"0".repeat(16)}path\tapp\nmod\tapp\t(devel)\t\n${lines.map((one) => `${one}\n`).join("")}build\t-compiler=gc\n${"1".repeat(16)}`)]);
// before it, what a binary may hold as well: the words of the head in the code that looks for them, and a text like the lines
const built = (...lines: string[]) =>
  Buffer.concat([Buffer.from(`MZ${"\0".repeat(300)}dep\t${V1}\tv1.7.0\th1:x=\n${HEAD}\x08\x02 of the reader`.padEnd(512, "\0"), "latin1"), Buffer.from(`${HEAD}\x08\x02 a multiple of 16, and no string of Go's`.padEnd(64, "\0"), "latin1"), record(...lines), Buffer.alloc(64)]);

describe("go.mod", () => {
  for (const [what, mod, other] of [
    ["1.x required", `require ${V1} v1.7.0`, V1],
    ["1.x in a block, quoted and tagged", `require (\n\tgorm.io/gorm v1.31.2\n\t"${V1}" v1.7.0 // x-release-please-version\n)`, V1],
    ["1.x required, and replaced by who knows what", `require ${V1} v1.7.0\n\nreplace ${V1} => ../borgo`, null],
    ["1.x required beside a replace of another module", `require ${V1} v1.7.0\n\nreplace (\n\tgorm.io/gorm => ../gorm\n)`, V1],
    ["1.x brought by a package, in a workspace that gives 2.x", `require ${V1} v1.7.0 // indirect`, null],
    ["1.x excluded, retracted and replaced in blocks", `exclude (\n\t${V1} v1.7.0\n)\nretract (\n\tv1.0.0\n)\nreplace (\n\t${V1} v1.7.0 => ../x\n)`, null],
    ["1.x excluded in a line", `exclude ${V1} v1.7.0`, null],
    ["2.x in back quotes, in a block with no space before it and the ends of line of Windows", `require(\r\n\t\`${V2}\` v2.0.0\r\n\t${V1} v1.7.0\r\n)`, null],
    ["2.x by the name of a branch", `require ${V2} main`, null],
    ["2.x required", `require ${V2} v2.0.0`, null],
    ["2.x required, and replaced by a folder", `require ${V2} v2.0.0\n\nreplace ${V2} => ../..`, null],
    ["2.x of a commit", `require ${V2} v2.0.1-0.20261230101010-abcdefabcdef`, null],
    ["both: a package made for 1.x, which borgogen names", `require (\n\t${V2} v2.0.0\n\t${V1} v1.7.0 // indirect\n)`, null],
    ["no line for it: a workspace (go.work)", "require gorm.io/gorm v1.31.2", null],
    ["a comment, a tool and a replace alone", `// require ${V1} v1.7.0\n// replace ${V1} => ../x\ntool ${V1}/cmd/borgogen\nreplace ${V1} => ../x`, null],
    ["a module beside it", `require ${V1}/imagecodec v1.7.0`, null],
  ] as const) test(what, () => expect(otherMajor(`module app\n\ngo 1.27.5\n\n${mod}\n`, "2.0.0")).toBe(other));

  test("a version that says nothing judges nothing, and a candidate is of its major", () => {
    const mod = (path: string) => `module app\n\nrequire ${path} v9.9.9\n`;
    for (const version of ["0.0.0", "0.0.0-snap", "", "next", "2", "workspace:*"]) expect([version, otherMajor(mod(V1), version), otherMajor(mod(V2), version)]).toEqual([version, null, null]);
    for (const version of ["2.0.0-rc.1", "2.0.0-rc.1+build.7", "2.3.4"]) expect([version, otherMajor(mod(V1), version), otherMajor(mod(V2), version)]).toEqual([version, V1, null]);
    expect(otherMajor(mod(V2), "1.7.0")).toBe(V2);
  });
  test("in a workspace nothing is said", () => {
    const root = app({ "go.work": "go 1.27.5\n\nuse ./app\n", "app/go.mod": `module app\n\nrequire ${V1} v1.7.0\n` });
    expect(() => refuseOtherMajor(join(root, "app"), "2.0.0")).not.toThrow();
    rmSync(join(root, "go.work"));
    expect(() => refuseOtherMajor(join(root, "app"), "2.0.0")).toThrow("BORGO_E1006");
  });

  test("no go.mod is not judged", () => expect(() => refuseOtherMajor(app({}))).not.toThrow());
});

describe("the binary", () => {
  test("one that is not read says nothing: no record, an older form, cut off", () => {
    const whole = record(`dep\t${V1}\tv1.7.0\th1:abc=`);
    const older = Buffer.from(whole);
    older[15] = 0;
    for (const bytes of [Buffer.from(`dep\t${V1}\tv1.7.0\t`), Buffer.alloc(0), older, whole.subarray(0, 90), whole.subarray(0, 33)]) {
      const bin = join(app({}), "api");
      writeFileSync(bin, bytes);
      expect(binaryOfOtherMajor(bin, "2.0.0")).toBeNull();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("a program inside of the program has a record too: one that names this major is enough, and one that is not understood is a doubt", () => {
    const [old, right] = [built(`dep\t${V1}\tv1.7.0\th1:abc=`), built(`dep\t${V2}\tv2.0.0\th1:abc=`)].map((one) => Buffer.concat([one, Buffer.alloc(16 - (one.length % 16))])) as [Buffer, Buffer];
    const cut = Buffer.concat([Buffer.from(`${HEAD}\x08\x02${"\0".repeat(16)}`, "latin1"), string("go1.27.5"), string("cut")]);
    for (const [bytes, refused] of [[[old, right], false], [[right, old], false], [[old, old], true], [[old, cut], false]] as const) {
      const bin = join(app({}), "api");
      writeFileSync(bin, Buffer.concat([...bytes]));
      expect(binaryOfOtherMajor(bin, "2.0.0") !== null).toBe(refused);
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("a version that says nothing judges nothing", () => {
    const bin = join(app({}), "api");
    writeFileSync(bin, built(`dep\t${V1}\tv1.7.0\th1:abc=`));
    expect([binaryOfOtherMajor(bin, "0.0.0-snap"), binaryOfOtherMajor(bin, "x")]).toEqual([null, null]);
  });
  for (const [what, lines, other] of [
    ["1.x", [`dep\t${V1}\tv1.7.0\th1:abc=`], true],
    ["1.x from a folder", [`dep\t${V1}\tv1.7.0`, "=>\t../borgo\t(devel)\t"], false],
    ["1.x beside another module from a folder", ["dep\tgorm.io/gorm\tv1.31.2", "=>\t../gorm\t(devel)\t", `dep\t${V1}\tv1.7.0\th1:abc=`], true],
    ["2.x", [`dep\t${V2}\tv2.0.0\th1:abc=`], false],
    ["2.x from a folder", [`dep\t${V2}\tv2.0.0`, "=>\t../..\t(devel)\t"], false],
    ["2.x of a workspace", [`dep\t${V2}\t(devel)\t`], false],
    ["both", [`dep\t${V1}\tv1.7.0\th1:abc=`, `dep\t${V2}\tv2.0.0\th1:abc=`], false],
    ["a module beside it alone", [`dep\t${V1}/ldap\tv1.7.0\th1:abc=`], false],
    ["built with no record of its modules", [], false],
  ] as const) test(what, () => {
    const bin = join(app({}), "api");
    writeFileSync(bin, built(...lines));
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
  app({ "dist/keep": "" });
  mkdirSync(join(dir, "link"), { mode: 0o700 });
  writeFileSync(join(dir, "dist", goBinName()), built(`dep\t${V1}\tv1.7.0\th1:abc=`));
  // (a directory for the link is refused on Windows before anything else)
  const whole = ["", "start"] as const;
  for (const [link, ...args] of process.platform === "win32" ? [whole] : ([whole, [join(dir, "link"), "start", "--front"]] as const)) {
    const { exitCode, said } = run({ BORGO_LINK_DIR: link || undefined, BORGO_INTERNAL_KEY: link ? "k".repeat(48) : undefined }, ...args);
    expect([exitCode, said.includes(`was built with ${V1}, and borgo-framework`), said.includes("BORGO_E1006")]).toEqual([1, true, true]);
  }
});

test("borgo start and borgo mirror say of a binary the system does not run what to do, with no stack", async () => {
  // an app that can be built: start builds the pages when nothing says which build they are of
  const served = await writeApp({ "package.json": '{"name":"cut-binary","private":true,"type":"module"}', "pages/index.tsx": "export default () => <p>home</p>;\n", "dist/keep": "" }, {});
  dir = served.dir;
  const bin = join(dir, "dist", goBinName());
  // the head of a program, and nothing after it
  writeFileSync(bin, process.platform === "win32" ? `MZ${"\0".repeat(200)}` : `\x7fELF${"\0".repeat(200)}`, { mode: 0o755 });
  for (const command of ["start", "mirror"]) {
    const { exitCode, said } = run({ ...served.env, BORGO_MIRROR_OF: "https://origin.example.com" }, command);
    expect([command, exitCode, said.includes(`${goBinName()} cannot be started here (`), said.includes("run `borgo build` again"), /\n\s+at .*:\d+/.test(said) ? said : ""]).toEqual([command, 1, true, true, ""]);
  }
  await removeApp(served.dir);
});

test("borgo dev outside an app says where to run it, and leaves nothing behind", () => {
  dir = mkdtempSync(join(tmpdir(), "borgo-major-"));
  const { exitCode, said } = run({}, "dev");
  expect([exitCode, said.includes("no pages/ directory here - run borgo from the app root"), said.includes("go.mod")]).toEqual([1, true, false]);
  expect([...new Bun.Glob("**").scanSync({ cwd: dir, dot: true })]).toEqual([]);
});
