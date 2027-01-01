import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isPackageSource, linkedPackages } from "../src/linked-packages";

// a monorepo: the packages beside the app that it imports are its source too
const root = realpathSync(mkdtempSync(join(tmpdir(), "borgo-linked-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (file: string, value: unknown) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), JSON.stringify(value));
};
const link = (to: string, at: string) => {
  mkdirSync(dirname(join(root, at)), { recursive: true });
  symlinkSync(join(root, to), join(root, at), "junction");
};
put("apps/web/package.json", { dependencies: { "@acme/ui": "workspace:*", react: "^19.0.0", "borgo-framework": "workspace:*", gone: "workspace:*" }, devDependencies: { "@acme/config": "*" } });
put("packages/ui/package.json", { name: "@acme/ui", dependencies: { "@acme/tokens": "workspace:*" } });
put("packages/tokens/package.json", { name: "@acme/tokens", dependencies: { "@acme/ui": "workspace:*" } });
put("packages/config/package.json", { name: "@acme/config" });
put("packages/borgo/package.json", { name: "borgo-framework" });
put("node_modules/.bun/react@19.0.0/node_modules/react/package.json", { name: "react" });
link("packages/ui", "apps/web/node_modules/@acme/ui");
link("node_modules/.bun/react@19.0.0/node_modules/react", "apps/web/node_modules/react");
link("packages/borgo", "apps/web/node_modules/borgo-framework");
// one linked at the root, as a hoisted install does, and one under the package that asks for it
link("packages/config", "node_modules/@acme/config");
link("packages/tokens", "packages/ui/node_modules/@acme/tokens");
link("packages/ui", "packages/tokens/node_modules/@acme/ui");

describe("the packages of a workspace an app imports", () => {
  test("those linked to a folder beside the app, the ones they import among them, each once; not what is installed, not borgo", () => {
    expect(linkedPackages(join(root, "apps/web"))).toEqual(["../../packages/config", "../../packages/tokens", "../../packages/ui"]);
  });
  test("a folder that holds the app is none, whatever it is called: a build of the app would be a save in it", () => {
    put("package.json", { name: "@acme/root", dependencies: { "@acme/config": "*" } });
    put("apps/inner/package.json", { name: "inner", dependencies: { "@acme/root": "workspace:*", "@acme/apps": "*" } });
    put("apps/package.json", { name: "@acme/apps" });
    link(".", "apps/inner/node_modules/@acme/root");
    link("apps", "apps/inner/node_modules/@acme/apps");
    // and what it imports in its turn still is
    expect(linkedPackages(join(root, "apps/inner"))).toEqual(["../../packages/config"]);
  });
  test("an app with no package.json, or none linked, has none", () => {
    expect(linkedPackages(join(root, "packages/config"))).toEqual([]);
    expect(linkedPackages(join(root, "nowhere"))).toEqual([]);
  });
  test("a source file of theirs is one, what a tool writes beside it is not", () => {
    for (const file of ["src/badge.tsx", "index.js", "theme.scss", "data.json", "dist/index.js"]) expect(isPackageSource(file)).toBe(true);
    for (const file of ["node_modules/react/index.js", "src/node_modules/x.ts", ".turbo/log.json", "coverage/a.js", "src", "tsconfig.tsbuildinfo", "src/badge.tsx~", "public/assets/client.js", "site\\public\\assets\\style.css"]) expect(isPackageSource(file)).toBe(false);
  });
});
