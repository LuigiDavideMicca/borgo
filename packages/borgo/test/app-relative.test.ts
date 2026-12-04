import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { appRelative } from "../src/build";

// The plugin that strips loader, action and prerender from a page asks this
// where a file is. A page it does not recognise as one is bundled as written:
// server code in a client chunk, and nothing said. So the failure direction
// is "inside the app, and missed".
describe("appRelative", () => {
  const app = realpathSync.native(mkdtempSync(join(tmpdir(), "borgo-app-rel-")));
  mkdirSync(join(app, "pages", "w"), { recursive: true });
  writeFileSync(join(app, "pages", "w", "[slug].tsx"), "export default () => null;\n");

  test("a file inside the app is named from its root, with forward slashes", () => {
    expect(appRelative(join(app, "pages", "w", "[slug].tsx"), [app])).toBe("pages/w/[slug].tsx");
    expect(appRelative(join(app, "components", "Room.tsx"), [app])).toBe("components/Room.tsx");
    expect(appRelative(join(app, ".borgo", "routes.gen.tsx"), [app])).toBe(".borgo/routes.gen.tsx");
  });

  test("a root written with a trailing separator is the same root", () => {
    expect(appRelative(join(app, "pages", "index.tsx"), [app + sep])).toBe("pages/index.tsx");
  });

  test("what is outside the app is outside, a sibling whose name starts the same included", () => {
    expect(appRelative(join(app, "..", "elsewhere", "pages", "x.tsx"), [app])).toBeNull();
    expect(appRelative(app + "-copy" + sep + "pages" + sep + "x.tsx", [app])).toBeNull();
    expect(appRelative(app, [app])).toBeNull();
    expect(appRelative(join(tmpdir(), "x.tsx"), [])).toBeNull();
  });

  // process.cwd() and the path a bundler resolves can spell one directory
  // two ways. As text they differ; they are the same place
  test.if(process.platform === "win32")("a drive letter in the other case is the same directory", () => {
    const flipped = (app[0] === app[0].toUpperCase() ? app[0].toLowerCase() : app[0].toUpperCase()) + app.slice(1);
    expect(flipped).not.toBe(app);
    expect(appRelative(join(flipped, "pages", "w", "[slug].tsx"), [app])).toBe("pages/w/[slug].tsx");
    expect(appRelative(join(app, "pages", "w", "[slug].tsx"), [flipped])).toBe("pages/w/[slug].tsx");
    expect(appRelative(join(app.toUpperCase(), "PAGES", "x.tsx"), [app])).toBe("PAGES/x.tsx");
  });

  test("an app reached through a link is recognised by either of its names", () => {
    const link = join(tmpdir(), `borgo-app-link-${process.pid}`);
    try {
      symlinkSync(app, link, "junction");
    } catch {
      return; // a filesystem that makes no links has no such app
    }
    try {
      const real = join(app, "pages", "w", "[slug].tsx");
      // the bundler hands the real path; cwd was the link
      expect(appRelative(real, [link])).toBeNull();
      expect(appRelative(real, [link, realpathSync.native(link)])).toBe("pages/w/[slug].tsx");
      expect(appRelative(join(link, "pages", "w", "[slug].tsx"), [link, app])).toBe("pages/w/[slug].tsx");
    } finally {
      rmSync(link, { recursive: false, force: true });
    }
  });
});
