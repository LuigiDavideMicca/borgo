import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildableBeside, goBuildBeside, goBuildWasRefused, sweepAbandoned } from "../src/go-build";

const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
let dir = "";
const write = (files: Record<string, string>) => {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "borgo-go-beside-"));
  made.push(dir);
  write({ "go.mod": "module app\n\ngo 1.21\n", "public/index.txt": "old" });
});

const PLAIN = 'package main\n\nimport "app/api"\n\nfunc main() { println(api.Name) }\n';
const EMBEDS = 'package main\n\nimport (\n\t_ "embed"\n\t"app/api"\n)\n\n//go:embed public/index.txt\nvar page string\n\nfunc main() { println(api.Name, page) }\n';
const API = 'package api\n\nconst Name = "api"\n';
const hasGo = Bun.which("go") !== null;

describe("how much of the go side is built beside the assets", () => {
  test("all of it, where nothing it embeds is written by the build", () => {
    write({ "main.go": PLAIN, "api/api.go": API, "api/mail.go": "package api\n\nimport _ \"embed\"\n\n//go:embed mail.txt\nvar mail string\n", "api/mail.txt": "hi" });
    expect(buildableBeside(dir)).toBe("all");
  });

  test("what the root package imports, where that one embeds", () => {
    write({ "main.go": EMBEDS, "api/api.go": API });
    expect(buildableBeside(dir)).toBe("imports");
    write({ "main.go": PLAIN, "assets.go": "package main\r\n\r\nimport \"embed\"\r\n\r\n//go:embed all:public\r\nvar files embed.FS\r\n" });
    expect(buildableBeside(dir)).toBe("imports");
  });

  test("nothing, where a package lies in public/ or the module begins above the app", () => {
    write({ "main.go": PLAIN, "public/files.go": "package public\n" });
    expect(buildableBeside(dir)).toBe("none");
    rmSync(join(dir, "public/files.go"));
    expect(buildableBeside(dir)).toBe("all");
    rmSync(join(dir, "go.mod"));
    expect(buildableBeside(dir)).toBe("none");
  });
});

describe.skipIf(!hasGo)("the binary", () => {
  const BIN = "dist/app.exe";
  const says = () => Bun.spawnSync([join(dir, BIN)], { stderr: "pipe" }).stderr.toString().trim();

  for (const [name, files] of [
    ["of a root package that embeds public/", { "main.go": EMBEDS, "api/api.go": API }],
    [
      "of a package inside public/",
      {
        "main.go": 'package main\n\nimport "app/public"\n\nfunc main() { println("api", public.Page) }\n',
        "public/files.go": 'package public\n\nimport _ "embed"\n\n//go:embed index.txt\nvar Page string\n',
      },
    ],
  ] as const) {
    test(`${name} holds what the build wrote after it was begun`, async () => {
      write(files);
      const go = goBuildBeside(BIN, dir);
      // whatever is built early has had the time to read the file
      await Bun.sleep(1500);
      write({ "public/index.txt": "new" });
      expect(await go.finish()).toBe(true);
      expect(says()).toBe("api new");
      // and the next one, whose binary is there already
      const again = goBuildBeside(BIN, dir);
      write({ "public/index.txt": "newer" });
      expect(await again.finish()).toBe(true);
      expect(says()).toBe("api newer");
      expect(readdirSync(join(dir, "dist"))).toEqual(["app.exe"]);
    }, 120_000);
  }

  test("is the last one until the assets are there, and stays it when go refuses", async () => {
    write({ "main.go": PLAIN, "api/api.go": API });
    expect(await goBuildBeside(BIN, dir).finish()).toBe(true);
    expect(says()).toBe("api");
    write({ "api/api.go": 'package api\n\nconst Name = "second"\n' });
    const go = goBuildBeside(BIN, dir);
    await Bun.sleep(3000);
    expect(says()).toBe("api");
    expect(await go.finish()).toBe(true);
    expect(says()).toBe("second");
    write({ "api/api.go": "package api\n\nconst Name = \n" });
    const was = console.error;
    const said: string[] = [];
    console.error = (...args: unknown[]) => void said.push(args.join(" "));
    try {
      expect(await goBuildBeside(BIN, dir).finish()).toBe(false);
    } finally {
      console.error = was;
    }
    expect(said.join("\n")).toContain("api.go");
    expect(says()).toBe("second");
    // and a start is told, until a build succeeds
    expect(goBuildWasRefused(join(dir, BIN))).toBe(true);
    write({ "api/api.go": 'package api\n\nconst Name = "third"\n' });
    expect(await goBuildBeside(BIN, dir).finish()).toBe(true);
    expect(goBuildWasRefused(join(dir, BIN))).toBe(false);
    expect(readdirSync(join(dir, "dist"))).toEqual(["app.exe"]);
  }, 120_000);

  test("the pages of an export killed outright are taken away, and another's kept", async () => {
    const dead = Bun.spawn([process.execPath, "-e", ""]);
    await dead.exited;
    write({ [`dist/.site-staged-${dead.pid}/a/index.html`]: "half", [`dist/.site-staged-${process.ppid}/index.html`]: "being made", "dist/site/index.html": "the site" });
    sweepAbandoned(join(dir, "dist"), (name) => /^\.site-staged-(\d+)$/.exec(name)?.[1]);
    expect(readdirSync(join(dir, "dist")).sort()).toEqual([`.site-staged-${process.ppid}`, "site"]);
  });

  test("what a build killed outright left is taken away, and what a running one makes is not", async () => {
    const dead = Bun.spawn([process.execPath, "-e", ""]);
    await dead.exited;
    const alive = `dist/app.exe.${process.ppid}.new`;
    write({ "main.go": PLAIN, "api/api.go": API, [`dist/app.exe.${dead.pid}.new`]: "half", [alive]: "being made", "dist/app.exe.new": "the app's own" });
    expect(await goBuildBeside(BIN, dir).finish()).toBe(true);
    expect(readdirSync(join(dir, "dist")).sort()).toEqual(["app.exe", alive.slice(5), "app.exe.new"].sort());
  }, 60_000);

  test("a process that ends before the assets leaves none of it behind", async () => {
    write({ "main.go": PLAIN, "api/api.go": API });
    const script = `const { goBuildBeside } = await import(${JSON.stringify(new URL("../src/go-build.ts", import.meta.url).href)}); goBuildBeside(${JSON.stringify(BIN)}); setInterval(() => { try { if (require("node:fs").readdirSync("dist").length) process.exit(1); } catch {} }, 5);`;
    expect(Bun.spawnSync([process.execPath, "-e", script], { cwd: dir, timeout: 60_000 }).exitCode).toBe(1);
    await Bun.sleep(500);
    expect(existsSync(join(dir, "dist")) ? readdirSync(join(dir, "dist")) : []).toEqual([]);
  }, 120_000);
});
