import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEncoder, planImages, variantWidths, type Sharp } from "../src/images-build";
import { DEFAULT_IMAGE_SETTINGS, checkImagesConfig, defineImages, settingsFor, type ImagesConfig } from "../src/images-config";

const repo = join(import.meta.dir, "..", "..", "..");
const encoder = () => loadEncoder(repo);
const sharp = encoder().sharp as unknown as (input?: unknown, options?: unknown) => any;

describe("defineImages", () => {
  test("takes every setting it names, and gives back what it was given", () => {
    const config: ImagesConfig = {
      widths: [16, 320, 4096],
      avif: { quality: 1, effort: 9 },
      webp: { quality: 100, effort: 0 },
      jpeg: { quality: 90 },
      png: { compressionLevel: 0 },
      folders: { diagrams: { avif: { quality: 85 } }, "team/portraits": { widths: [256, 512] } },
    };
    expect(defineImages(config)).toBe(config);
    expect(defineImages({})).toEqual({});
  });

  const refusals: [string, unknown, string][] = [
    ["not an object", [], "defineImages is an object of settings"],
    ["null", null, "defineImages is an object of settings"],
    ["a key it does not know", { quality: 80 }, 'defineImages has "quality", which is none of "widths", "avif", "webp", "jpeg", "png", "folders"'],
    ["widths not a list", { widths: 640 }, "defineImages.widths is a list of 1 to 16 widths"],
    ["no widths", { widths: [] }, "defineImages.widths is a list of 1 to 16 widths"],
    ["seventeen widths", { widths: Array.from({ length: 17 }, (_, i) => 100 + i) }, "defineImages.widths is a list of 1 to 16 widths"],
    ["a width under 16", { widths: [15, 640] }, "defineImages.widths[0] is 15 - a width is a whole number of pixels from 16 to 4096"],
    ["a width over 4096", { widths: [640, 4097] }, "defineImages.widths[1] is 4097"],
    ["a fraction", { widths: [640.5] }, "defineImages.widths[0] is 640.5"],
    ["a string", { widths: ["640"] }, 'defineImages.widths[0] is "640"'],
    ["NaN", { widths: [NaN] }, "defineImages.widths[0] is null"],
    ["out of order", { widths: [640, 320] }, "defineImages.widths goes from 640 to 320 - list the widths narrowest first, each once"],
    ["twice", { widths: [320, 320] }, "defineImages.widths goes from 320 to 320"],
    ["a quality of 0", { avif: { quality: 0 } }, "defineImages.avif.quality is 0 - a whole number from 1 to 100"],
    ["a quality of 101", { jpeg: { quality: 101 } }, "defineImages.jpeg.quality is 101 - a whole number from 1 to 100"],
    ["a quality as a fraction", { webp: { quality: 80.5 } }, "defineImages.webp.quality is 80.5"],
    ["a quality as a string", { webp: { quality: "80" } }, 'defineImages.webp.quality is "80"'],
    ["an avif effort of 10", { avif: { effort: 10 } }, "defineImages.avif.effort is 10 - a whole number from 0 to 9"],
    ["a webp effort of 7", { webp: { effort: 7 } }, "defineImages.webp.effort is 7 - a whole number from 0 to 6"],
    ["a png level of 10", { png: { compressionLevel: 10 } }, "defineImages.png.compressionLevel is 10 - a whole number from 0 to 9"],
    ["a png quality", { png: { quality: 80 } }, 'defineImages.png has "quality", which is none of "compressionLevel"'],
    ["a jpeg effort", { jpeg: { effort: 4 } }, 'defineImages.jpeg has "effort", which is none of "quality"'],
    ["a format as a number", { avif: 50 }, "defineImages.avif is an object: { quality, effort }"],
    ["folders as a list", { folders: [] }, 'defineImages.folders is an object: { "diagrams": { ... } }'],
    ["a folder of folders", { folders: { a: { folders: {} } } }, 'defineImages.folders["a"] has "folders", which is none of'],
    ["a folder's bad setting", { folders: { a: { avif: { quality: 0 } } } }, 'defineImages.folders["a"].avif.quality is 0'],
    ["a folder that is not an object", { folders: { a: 80 } }, 'defineImages.folders["a"] is an object of settings'],
    ["an empty folder name", { folders: { "": {} } }, 'defineImages.folders[""] is empty'],
    ["images/ in the name", { folders: { "images/diagrams": {} } }, "starts with images/"],
    ["a trailing slash", { folders: { "diagrams/": {} } }, "has an empty segment"],
    ["a leading slash", { folders: { "/diagrams": {} } }, "has an empty segment"],
    ["a climb", { folders: { "../pages": {} } }, "has a . or .. segment"],
    ["a backslash", { folders: { "a\\b": {} } }, "has a backslash"],
    ["a hidden folder", { folders: { ".drafts": {} } }, "names a hidden folder"],
    ["two names in two cases", { folders: { Diagrams: {}, diagrams: {} } }, 'defineImages.folders["diagrams"] and "Diagrams" differ only in case'],
  ];
  for (const [name, config, message] of refusals) {
    test(`refuses ${name}`, () => {
      expect(() => defineImages(config as ImagesConfig)).toThrow(message);
    });
  }

  test("the build's own check names images.ts", () => {
    expect(() => checkImagesConfig({ widths: [0] }, "images.ts: images")).toThrow("images.ts: images.widths[0] is 0");
  });
});

describe("the settings an image is made with", () => {
  test("without images.ts, the defaults of 1.2's ladder and qualities", () => {
    expect(settingsFor(null, "images/a.jpg")).toEqual({
      widths: [64, 128, 256, 384, 640, 828, 1080, 1280, 1920, 2560],
      avif: { quality: 50, effort: 4 },
      webp: { quality: 75, effort: 4 },
      jpeg: { quality: 75 },
      png: { compressionLevel: 9 },
    });
  });

  test("the top level over the defaults, the deepest folder over both, one setting at a time", () => {
    const config: ImagesConfig = {
      widths: [320, 640],
      avif: { quality: 60 },
      folders: { team: { jpeg: { quality: 90 } }, "team/portraits": { avif: { effort: 2 }, widths: [128] }, diagrams: { webp: { quality: 95 } } },
    };
    expect(settingsFor(config, "images/a.jpg")).toEqual({ ...DEFAULT_IMAGE_SETTINGS, widths: [320, 640], avif: { quality: 60, effort: 4 } });
    expect(settingsFor(config, "images/team/a.jpg")).toEqual({ ...DEFAULT_IMAGE_SETTINGS, widths: [320, 640], avif: { quality: 60, effort: 4 }, jpeg: { quality: 90 } });
    // the deepest folder alone: team's jpeg does not reach into team/portraits
    expect(settingsFor(config, "images/team/portraits/b.jpg")).toEqual({ ...DEFAULT_IMAGE_SETTINGS, widths: [128], avif: { quality: 60, effort: 2 } });
    expect(settingsFor(config, "images/team/portraits/old/c.jpg").widths).toEqual([128]);
    // a folder is a whole segment: teamwork/ is not team/
    expect(settingsFor(config, "images/teamwork/a.jpg").jpeg.quality).toBe(75);
    expect(settingsFor(config, "images/diagrams.jpg").webp.quality).toBe(75);
    // and the defaults are never written through
    expect(DEFAULT_IMAGE_SETTINGS.avif.quality).toBe(50);
    expect(DEFAULT_IMAGE_SETTINGS.widths).toEqual([64, 128, 256, 384, 640, 828, 1080, 1280, 1920, 2560]);
  });

  test("a ladder of the app's own: the steps below the image, then the image", () => {
    expect(variantWidths(700, [320, 640, 1280])).toEqual([320, 640, 700]);
    expect(variantWidths(5000, [320, 640, 1280])).toEqual([320, 640, 1280]);
    expect(variantWidths(100, [320, 640])).toEqual([100]);
    expect(variantWidths(640, [320, 640])).toEqual([320, 640]);
  });
});

function app(files: Record<string, Uint8Array | string>): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-images-config-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

// noise compresses differently at every quality; a flat colour would not
async function photo(width: number, height: number): Promise<Uint8Array> {
  const pixels = new Uint8Array(width * height * 3);
  let seed = 7;
  for (let i = 0; i < pixels.length; i++) pixels[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256;
  return new Uint8Array(await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer());
}

// the real encoder, with every format call it is asked written down
function recording() {
  const calls: { format: string; options: Record<string, unknown> }[] = [];
  const load = () => {
    const real = encoder();
    const wrap = (p: any): any =>
      new Proxy(p, {
        get(target, prop) {
          const value = target[prop];
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (["avif", "webp", "jpeg", "png"].includes(prop as string)) calls.push({ format: prop as string, options: args[0] as Record<string, unknown> });
            const out = value.apply(target, args);
            return out === target ? wrap(target) : out;
          };
        },
      });
    return { version: real.version, sharp: ((...args: Parameters<Sharp>) => wrap(real.sharp(...args))) as Sharp };
  };
  return { calls, load };
}

describe("planImages with images.ts", () => {
  test("the widths of the record and the options every encoder is called with are the ones images.ts set", async () => {
    const dir = app({ "images/a.jpg": await photo(900, 300), "images/diagrams/d.png": await sharp({ create: { width: 500, height: 100, channels: 3, background: "white" } }).png().toBuffer() });
    const config = defineImages({
      widths: [100, 400, 800],
      avif: { quality: 33, effort: 2 },
      webp: { quality: 44, effort: 1 },
      jpeg: { quality: 55 },
      folders: { diagrams: { widths: [250], avif: { quality: 90 }, png: { compressionLevel: 3 } } },
    });
    const { calls, load } = recording();
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), load, config))!;
      const a = plan.images["images/a.jpg"]!;
      for (const source of a.sources) expect(source.candidates.map(([, w]) => w), source.type).toEqual([100, 400, 800]);
      const d = plan.images["images/diagrams/d.png"]!;
      for (const source of d.sources) expect(source.candidates.map(([, w]) => w), source.type).toEqual([250]);
      const of = (format: string) => calls.filter((c) => c.format === format).map((c) => JSON.stringify(c.options));
      // three widths of a.jpg in avif at 33; d.png, wider than its ladder, at 250 alone and 90
      expect(of("avif").sort()).toEqual([...Array(3).fill('{"quality":33,"effort":2}'), '{"quality":90,"effort":2}'].sort());
      // the blur is a webp of its own quality
      expect(of("webp").filter((o) => o !== '{"quality":40}')).toEqual(Array(4).fill('{"quality":44,"effort":1}'));
      expect(of("jpeg")).toEqual(Array(3).fill('{"quality":55,"mozjpeg":true}'));
      expect(of("png")).toEqual(Array(1).fill('{"compressionLevel":3,"adaptiveFiltering":true}'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("without images.ts the encoders get the defaults", async () => {
    const dir = app({ "images/a.jpg": await photo(100, 50) });
    const { calls, load } = recording();
    try {
      await planImages(dir, join(dir, ".cache"), load, null);
      expect(new Set(calls.map((c) => `${c.format} ${JSON.stringify(c.options)}`))).toEqual(
        new Set(['avif {"quality":50,"effort":4}', 'webp {"quality":75,"effort":4}', 'jpeg {"quality":75,"mozjpeg":true}', 'webp {"quality":40}']),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("a changed setting makes the image again, with the bytes it asks for; the same settings take the cache", async () => {
    const dir = app({ "images/a.jpg": await photo(400, 300) });
    const cache = join(dir, ".cache");
    const sizes = (plan: Awaited<ReturnType<typeof planImages>>, ext: string) =>
      plan!.files.filter((f) => f.name.endsWith(ext)).reduce((n, f) => n + statSync(f.from).size, 0);
    try {
      const low = (await planImages(dir, cache, encoder, { avif: { quality: 10 }, jpeg: { quality: 10 } }))!;
      const lowKey = readdirSync(cache);
      const lowAvif = sizes(low, ".avif");
      const lowJpeg = sizes(low, ".jpg");
      const counted = recording();
      const again = (await planImages(dir, cache, counted.load, { avif: { quality: 10 }, jpeg: { quality: 10 } }))!;
      expect(counted.calls).toEqual([]);
      expect(again.images).toEqual(low.images);

      const high = (await planImages(dir, cache, encoder, { avif: { quality: 90 }, jpeg: { quality: 90 } }))!;
      expect(readdirSync(cache)).not.toEqual(lowKey);
      expect(readdirSync(cache)).toHaveLength(1);
      expect(sizes(high, ".avif")).toBeGreaterThan(lowAvif * 2);
      expect(sizes(high, ".jpg")).toBeGreaterThan(lowJpeg * 2);
      // the webp setting was not touched, and its files are the same bytes under the same names
      expect(high.images["images/a.jpg"]!.sources[1]).toEqual(low.images["images/a.jpg"]!.sources[1]!);

      // each setting is part of the key on its own
      const keys = new Set<string>([readdirSync(cache)[0]!]);
      for (const config of [
        { avif: { quality: 90 }, jpeg: { quality: 90 }, widths: [64, 128] },
        { avif: { quality: 90, effort: 3 }, jpeg: { quality: 90 } },
        { avif: { quality: 90 }, webp: { quality: 74 }, jpeg: { quality: 90 } },
        { avif: { quality: 90 }, webp: { effort: 5 }, jpeg: { quality: 90 } },
        { avif: { quality: 90 }, jpeg: { quality: 90 }, png: { compressionLevel: 1 } },
      ] as ImagesConfig[]) {
        const plan = (await planImages(dir, cache, encoder, config))!;
        expect(plan.images["images/a.jpg"]!.sources[0]!.candidates.map(([, w]) => w), JSON.stringify(config)).toEqual([...(config.widths ?? [64, 128, 256, 384, 400])]);
        const key = readdirSync(cache)[0]!;
        expect(keys.has(key), JSON.stringify(config)).toBe(false);
        keys.add(key);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("a folder of images.ts that holds no image is refused by name, in any case but its own", async () => {
    const dir = app({ "images/Diagrams/d.jpg": await photo(64, 64), "images/empty/readme.txt": "x" });
    try {
      for (const folder of ["diagrams", "empty", "nowhere", "Diagrams/d.jpg"]) {
        await expect(planImages(dir, join(dir, ".cache"), encoder, { folders: { [folder]: {} } }), folder).rejects.toThrow(
          `images.ts: folders[${JSON.stringify(folder)}] names no folder of images/ holding an image`,
        );
      }
      expect(await planImages(dir, join(dir, ".cache"), encoder, { folders: { Diagrams: {} } })).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("a folder named with no images/ at all is refused too", async () => {
    const dir = app({ "pages/index.tsx": "" });
    try {
      await expect(planImages(dir, join(dir, ".cache"), encoder, { folders: { diagrams: {} } })).rejects.toThrow("names no folder of images/");
      expect(await planImages(dir, join(dir, ".cache"), encoder, { widths: [640] })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
