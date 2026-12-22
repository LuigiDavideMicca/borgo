import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manifest, pwaInit, restampServiceWorker, serviceWorker, stampWorkerFile } from "../src/pwa";

const app = () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-pwa-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "notes" }));
  return dir;
};

describe("manifest", () => {
  test("is valid json naming the app", () => {
    const m = JSON.parse(manifest("notes"));
    expect(m.name).toBe("notes");
    expect(m.start_url).toBe("/");
    expect(m.display).toBe("standalone");
    expect(m.icons.length).toBeGreaterThan(0);
  });

  test("short_name stays within the length browsers show", () => {
    const m = JSON.parse(manifest("an-extremely-long-application-name"));
    expect(m.short_name.length).toBeLessThanOrEqual(12);
  });
});

describe("service worker", () => {
  const sw = serviceWorker();

  test("keys its cache on the precache stamp", () => {
    expect(sw).toContain("/assets/precache.json");
    expect(sw).toContain('const CACHE = "app-" + BUILD;');
  });

  // a byte-identical worker is never reinstalled: install runs once in the
  // app's life and every later deploy's client.js is shadowed by the first
  test("its bytes change with the build stamp", () => {
    expect(serviceWorker("aaa")).not.toBe(serviceWorker("bbb"));
    expect(serviceWorker("aaa")).toBe(serviceWorker("aaa"));
    expect(serviceWorker("aaa")).toContain('const BUILD = "aaa";');
  });

  test("never caches the manifest that tells it which stamp is current", () => {
    // a cached manifest pins the worker to an old build permanently
    expect(sw).toContain("url.pathname === MANIFEST");
  });

  test("only handles same-origin GETs under /assets", () => {
    expect(sw).toContain('event.request.method !== "GET"');
    expect(sw).toContain("url.origin !== location.origin");
    expect(sw).toContain('!url.pathname.startsWith("/assets/")');
  });

  test("drops old caches but keeps the current one", () => {
    expect(sw).toContain('key.startsWith("app-") && key !== CACHE');
  });

  // caches.match() with no cacheName searches all of CacheStorage oldest first
  test("reads only from this build's cache, never all of CacheStorage", () => {
    const code = sw.replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/\bcaches\.match\(/);
    expect(sw).toContain("caches.open(CACHE)");
    expect(sw).toContain("cache.match(event.request)");
  });

  test("is syntactically valid javascript", () => {
    // a generated worker that does not parse is worse than none
    expect(() => new Function(sw.replace(/\bself\b/g, "globalThis"))).not.toThrow();
    expect(() => new Function(serviceWorker("1234").replace(/\bself\b/g, "globalThis"))).not.toThrow();
  });
});

describe("restamping a worker at build time", () => {
  test("rewrites only the stamp line, so an edited worker keeps its edits", () => {
    const mine = serviceWorker("old").replace(
      "self.addEventListener(\"fetch\"",
      "// my own handler\nself.addEventListener(\"fetch\"",
    );
    const next = restampServiceWorker(mine, "new")!;
    expect(next).toContain('const BUILD = "new";');
    expect(next).not.toContain('const BUILD = "old";');
    expect(next).toContain("// my own handler");
    // one line moved, and only one
    const changed = next.split("\n").filter((line, i) => line !== mine.split("\n")[i]);
    expect(changed).toEqual(['const BUILD = "new";']);
  });

  test("a hand-written worker with no stamp line is left alone", () => {
    expect(restampServiceWorker("self.addEventListener('fetch', () => {});", "x")).toBeNull();
  });

  // the source is a tracked file: rewritten in place, every build left a
  // modification to commit or to put back (piazza's F33)
  test("the stamped copy goes to the build output, and public/sw.js is never written", () => {
    const dir = app();
    const built = join(dir, ".borgo", "public", "sw.js");
    try {
      // no public/sw.js at all: not every app runs `borgo pwa init`
      expect(stampWorkerFile("s1", dir)).toBe(false);
      expect(existsSync(built)).toBe(false);

      mkdirSync(join(dir, "public"), { recursive: true });
      // edited by hand, and committed with the stamp an older borgo wrote into it
      const mine = serviceWorker("s0").replace("self.skipWaiting();", "self.skipWaiting(); // mine");
      writeFileSync(join(dir, "public", "sw.js"), mine);
      expect(stampWorkerFile("s1", dir)).toBe(true);
      expect(readFileSync(join(dir, "public", "sw.js"), "utf8")).toBe(mine);
      expect(readFileSync(built, "utf8")).toBe(mine.replace('"s0"', '"s1"'));

      // an unchanged rebuild leaves the copy, and its modification time, alone:
      // the same stamp is the same worker, and a new tag is a pointless download
      const { mtimeMs } = statSync(built);
      expect(stampWorkerFile("s1", dir)).toBe(false);
      expect(statSync(built).mtimeMs).toBe(mtimeMs);
      // the next deploy moves the bytes
      expect(stampWorkerFile("s2", dir)).toBe(true);
      expect(readFileSync(built, "utf8")).toContain('const BUILD = "s2";');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a worker without the line, or gone, leaves no stamped copy of an older build in front of it", () => {
    const dir = app();
    const built = join(dir, ".borgo", "public", "sw.js");
    try {
      mkdirSync(join(dir, "public"), { recursive: true });
      for (const after of ["self.addEventListener('fetch', () => {});", null]) {
        writeFileSync(join(dir, "public", "sw.js"), serviceWorker());
        stampWorkerFile("s1", dir);
        expect(existsSync(built)).toBe(true);
        if (after === null) rmSync(join(dir, "public", "sw.js"));
        else writeFileSync(join(dir, "public", "sw.js"), after);
        expect(stampWorkerFile("s2", dir)).toBe(false);
        expect(existsSync(built)).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a worker written after a build starts from that build's stamp", () => {
    const dir = app();
    try {
      mkdirSync(join(dir, "public", "assets"), { recursive: true });
      writeFileSync(
        join(dir, "public", "assets", "precache.json"),
        JSON.stringify({ stamp: "9876", assets: ["/assets/client.js"] }),
      );
      expect(pwaInit(false, dir)).toBe(0);
      expect(readFileSync(join(dir, "public", "sw.js"), "utf8")).toContain('const BUILD = "9876";');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pwa init", () => {
  test("writes pwa.ts and the worker, and reports success", () => {
    const dir = app();
    expect(pwaInit(false, dir)).toBe(0);
    expect(existsSync(join(dir, "public", "manifest.webmanifest"))).toBe(false);
    expect(existsSync(join(dir, "public", "sw.js"))).toBe(true);
    const written = readFileSync(join(dir, "pwa.ts"), "utf8");
    expect(written).toContain('name: "notes"');
    expect(written).toContain('icons: ["/icon-192.png","/icon-512.png"]');
    rmSync(dir, { recursive: true, force: true });
  });

  test("creates public/ when the app does not have one yet", () => {
    const dir = app();
    expect(existsSync(join(dir, "public"))).toBe(false);
    expect(pwaInit(false, dir)).toBe(0);
    expect(existsSync(join(dir, "public", "sw.js"))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("refuses to overwrite an existing worker without --force", () => {
    const dir = app();
    mkdirSync(join(dir, "public"));
    writeFileSync(join(dir, "public", "sw.js"), "// mine");
    expect(pwaInit(false, dir)).toBe(1);
    expect(readFileSync(join(dir, "public", "sw.js"), "utf8")).toBe("// mine");
    // and nothing else was written alongside it
    expect(existsSync(join(dir, "public", "manifest.webmanifest"))).toBe(false);
    expect(existsSync(join(dir, "pwa.ts"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  test("an app with a manifest written by hand gets no pwa.ts beside it", () => {
    const dir = app();
    mkdirSync(join(dir, "public"));
    writeFileSync(join(dir, "public", "manifest.webmanifest"), "{}");
    expect(pwaInit(false, dir)).toBe(1);
    expect(readFileSync(join(dir, "public", "manifest.webmanifest"), "utf8")).toBe("{}");
    expect(pwaInit(true, dir)).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "public", "manifest.webmanifest"), "utf8")).name).toBe("notes");
    expect(existsSync(join(dir, "pwa.ts"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  test("the pwa.ts it writes names the icons public/ has, and is one definePwa takes", async () => {
    const dir = app();
    mkdirSync(join(dir, "public"));
    writeFileSync(join(dir, "public", "logo.svg"), "<svg/>");
    expect(pwaInit(false, dir)).toBe(0);
    const source = readFileSync(join(dir, "pwa.ts"), "utf8");
    const { definePwa } = await import("../src/pwa-app");
    const value = new Function("definePwa", source.replace(/^import .*$/m, "").replace("export const pwa =", "return"))(definePwa);
    expect(value).toMatchObject({ name: "notes", icons: ["/logo.svg"] });
    rmSync(dir, { recursive: true, force: true });
  });

  test("--force overwrites", () => {
    const dir = app();
    mkdirSync(join(dir, "public"));
    writeFileSync(join(dir, "public", "sw.js"), "// mine");
    expect(pwaInit(true, dir)).toBe(0);
    expect(readFileSync(join(dir, "public", "sw.js"), "utf8")).toContain("precache.json");
    rmSync(dir, { recursive: true, force: true });
  });
});
