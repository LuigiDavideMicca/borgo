import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateManifest } from "../src/build";
import { definePackage } from "../src/packages";
import { packageCollections } from "../src/packages-content";
import { acceptPackages, lockDifferences, lockText, readLock, recordSurface, type PackageSurface } from "../src/packages-lock";

// The sixth security review of packages, the TypeScript half: each test is
// the input the review wrote.

const src = (name: string) => JSON.stringify(pathToFileURL(join(import.meta.dir, "..", "src", name)).href);
const cwd = process.cwd();
let root = "";
let app = "";

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "borgo-review-6-"));
  app = join(root, "app");
  write("app/pages/index.tsx", "export default function Home() { return <p>home</p>; }\n");
  process.chdir(app);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(root, { recursive: true, force: true });
});

describe("L-1: a collection is read once, where the package declares it", () => {
  beforeEach(() => {
    write("kit/package.json", `{"name":"kit"}`);
    write("kit/content/a/one.md", "# one\n");
    write("kit/content/b/two.md", "# two\n");
  });

  test("a URL handed as dir and changed afterwards: the lock and the build read the folder that was declared", () => {
    const dir = pathToFileURL(join(root, "kit/content/a"));
    const kit = definePackage({ name: "kit", borgo: "*", root: join(root, "kit"), content: { "kit-more": { dir, url: "/kit2/:slug" } } as never });
    expect(recordSurface(kit, false).content).toEqual([{ name: "kit-more", dir: "content/a", url: "/kit2/:slug" }]);
    // Object.freeze does not stop a URL
    dir.pathname = dir.pathname.replace(/content\/a$/, "content/b");
    expect(recordSurface(kit, false).content).toEqual([{ name: "kit-more", dir: "content/a", url: "/kit2/:slug" }]);
    const built = packageCollections([kit as never], app)["kit-more"] as { dir: string; url: unknown };
    expect(built.dir.endsWith("kit/content/a")).toBe(true);
    expect(built.url).toBe("/kit2/:slug");
  });

  test("a field of a collection that is a getter is refused, as a getter of the record is", () => {
    let asked = 0;
    const col = { dir: join(root, "kit/content/a") } as Record<string, unknown>;
    Object.defineProperty(col, "url", { enumerable: true, get: () => (asked++ ? "/login/:slug" : "/kit/:slug") });
    expect(() => definePackage({ name: "kit", borgo: "*", root: join(root, "kit"), content: { "kit-more": col } as never })).toThrow(/content\.kit-more[\s\S]*"url" is a getter[\s\S]*BORGO_E9002/);
    expect(asked).toBe(0);
    const file = { url: "/kit/:slug" } as Record<string, unknown>;
    Object.defineProperty(file, "dir", { enumerable: true, get: () => join(root, "kit/content/a") });
    expect(() => definePackage({ name: "kit", borgo: "*", root: join(root, "kit"), content: { "kit-more": file } as never })).toThrow("BORGO_E9002");
  });

  test("an address is a pattern or a function, and nothing that answers when it is turned to text", () => {
    const url = { toString: () => "/kit/:slug" };
    expect(() => definePackage({ name: "kit", borgo: "*", root: join(root, "kit"), content: { "kit-more": { dir: join(root, "kit/content/a"), url } } as never })).toThrow(/content\.kit-more[\s\S]*url[\s\S]*BORGO_E9008/);
    // the two that are written stay: a pattern, and a function the lock says it cannot read
    const fn = definePackage({ name: "kit", borgo: "*", root: join(root, "kit"), content: { "kit-more": { dir: join(root, "kit/content/a"), url: () => "/x" } } as never });
    expect(recordSurface(fn, false).content).toEqual([{ name: "kit-more", dir: "content/a", computedUrl: true }]);
  });

  test("the schema is kept as the package wrote it", () => {
    class Schema {
      parse(value: unknown) {
        return value;
      }
    }
    const schema = new Schema();
    const kit = definePackage({ name: "kit", borgo: "*", root: join(root, "kit"), content: { "kit-more": { dir: join(root, "kit/content/a"), schema } } as never });
    expect((packageCollections([kit as never], app)["kit-more"] as unknown as { schema: unknown }).schema).toBe(schema);
  });
});
