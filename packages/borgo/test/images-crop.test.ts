import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentHash } from "../src/fonts-build";
import { cropBox, loadEncoder, planImages } from "../src/images-build";
import { bunEncoder } from "../src/images-bun";
import { checkImagesConfig, settingsFor, type ImagesConfig } from "../src/images-config";

const repo = join(import.meta.dir, "..", "..", "..");
const encoder = () => loadEncoder(repo);
const sharp = encoder().sharp as unknown as (input?: unknown, options?: unknown) => any;

function app(files: Record<string, Uint8Array | string>): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-crop-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

// 400 x 200: the left quarter blue, the rest red
const flag = async (orientation?: number) => {
  const base = sharp({ create: { width: 400, height: 200, channels: 3, background: "red" } }).composite([
    { input: await sharp({ create: { width: 100, height: 200, channels: 3, background: "blue" } }).png().toBuffer(), left: 0, top: 0 },
  ]);
  return new Uint8Array(await (orientation ? base.jpeg().withMetadata({ orientation }) : base.png()).toBuffer());
};
const meanOf = async (file: string) => (await sharp(readFileSync(file)).stats()).channels.map((ch: { mean: number }) => Math.round(ch.mean));

describe("the box a crop keeps", () => {
  const centre = { x: 0.5, y: 0.5 };
  test("the largest box of the proportions, around the focus, held inside the image", () => {
    expect(cropBox({ width: 400, height: 200 }, { aspect: [1, 1], focus: centre })).toEqual({ left: 100, top: 0, width: 200, height: 200 });
    expect(cropBox({ width: 400, height: 200 }, { aspect: [1, 1], focus: { x: 0, y: 0 } })).toEqual({ left: 0, top: 0, width: 200, height: 200 });
    expect(cropBox({ width: 400, height: 200 }, { aspect: [1, 1], focus: { x: 1, y: 1 } })).toEqual({ left: 200, top: 0, width: 200, height: 200 });
    expect(cropBox({ width: 400, height: 200 }, { aspect: [4, 1], focus: { x: 0.5, y: 0.9 } })).toEqual({ left: 0, top: 100, width: 400, height: 100 });
    // already of those proportions: the whole of it
    expect(cropBox({ width: 400, height: 200 }, { aspect: [2, 1], focus: centre })).toEqual({ left: 0, top: 0, width: 400, height: 200 });
    // never outside, never empty, whatever the numbers
    for (const size of [{ width: 1, height: 1 }, { width: 3, height: 1000 }, { width: 4096, height: 2 }]) {
      for (const aspect of [[1, 100], [100, 1], [16, 9], [1, 1]] as [number, number][]) {
        for (const focus of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.37, y: 0.91 }]) {
          const box = cropBox(size, { aspect, focus });
          expect(box.width).toBeGreaterThanOrEqual(1);
          expect(box.height).toBeGreaterThanOrEqual(1);
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.top).toBeGreaterThanOrEqual(0);
          expect(box.left + box.width).toBeLessThanOrEqual(size.width);
          expect(box.top + box.height).toBeLessThanOrEqual(size.height);
        }
      }
    }
  });
});

describe("crop in images.ts", () => {
  test("what it takes, at the top and in a folder; false leaves a folder whole", () => {
    const config: ImagesConfig = { crop: { aspect: [16, 9] }, folders: { avatars: { crop: { aspect: [1, 1], focus: { x: 0.5, y: 0.2 } } }, whole: { crop: false } } };
    expect(checkImagesConfig(config)).toBe(config);
    expect(settingsFor(config, "images/a.jpg").crop).toEqual({ aspect: [16, 9], focus: { x: 0.5, y: 0.5 } });
    expect(settingsFor(config, "images/avatars/a.jpg").crop).toEqual({ aspect: [1, 1], focus: { x: 0.5, y: 0.2 } });
    expect(settingsFor(config, "images/whole/a.jpg").crop).toBeUndefined();
    expect(settingsFor(null, "images/a.jpg")).not.toHaveProperty("crop");
  });

  test("what it refuses, by name", () => {
    const refusals: [unknown, string][] = [
      [{ crop: "16/9" }, "images.crop is an object: { aspect: [16, 9], focus: { x, y } }"],
      [{ crop: {} }, "images.crop.aspect is the proportions as [width, height]"],
      [{ crop: { aspect: [16] } }, "images.crop.aspect is the proportions"],
      [{ crop: { aspect: [0, 9] } }, "images.crop.aspect is the proportions"],
      [{ crop: { aspect: [16, -9] } }, "images.crop.aspect is the proportions"],
      [{ crop: { aspect: [Infinity, 9] } }, "images.crop.aspect is the proportions"],
      [{ crop: { aspect: ["16", 9] } }, "images.crop.aspect is the proportions"],
      [{ crop: { aspect: [1000, 1] } }, "images.crop.aspect is 1000 to 1 - at most 100 to 1"],
      [{ crop: { aspect: [1, 1], focus: { x: 2, y: 0 } } }, "images.crop.focus is a point { x, y }"],
      [{ crop: { aspect: [1, 1], focus: { x: 0.5 } } }, "images.crop.focus is a point { x, y }"],
      [{ crop: { aspect: [1, 1], focus: { x: 0.5, y: 0.5, z: 1 } } }, "images.crop.focus is a point { x, y }"],
      [{ crop: { aspect: [1, 1], gravity: "north" } }, 'images.crop has "gravity"'],
      [{ folders: { a: { crop: { aspect: [1] } } } }, 'images.folders["a"].crop.aspect'],
      // /_image cuts nothing: its set of pictures stays the widths and the formats
      [{ runtime: { crop: { aspect: [1, 1] } } }, 'images.runtime has "crop"'],
    ];
    for (const [config, message] of refusals) expect(() => checkImagesConfig(config), message).toThrow(message);
  });
});

describe("a build with a crop", () => {
  test("every size is of the cut image, around the focus, and the record says its size", async () => {
    const dir = app({ "images/left/flag.png": await flag(), "images/right/flag.png": await flag(), "images/whole.png": await flag() });
    try {
      const config: ImagesConfig = {
        widths: [64, 512],
        folders: { left: { crop: { aspect: [1, 1], focus: { x: 0, y: 0.5 } } }, right: { crop: { aspect: [1, 1], focus: { x: 1, y: 0.5 } } } },
      };
      const plan = (await planImages(dir, join(dir, ".cache"), encoder, config))!;
      const left = plan.images["images/left/flag.png"]!;
      const right = plan.images["images/right/flag.png"]!;
      expect([left.width, left.height]).toEqual([200, 200]);
      expect(left.sources.map((s) => s.candidates.map(([, w]) => w))).toEqual([[64, 200], [64, 200], [64, 200]]);
      expect(plan.images["images/whole.png"]!.width).toBe(400);
      const file = (image: typeof left) => plan.files.find((f) => `/assets/${f.name}` === image.src)!.from;
      // the left half is half blue, the right half all red
      const [lr, , lb] = await meanOf(file(left));
      expect(lr).toBeGreaterThan(110);
      expect(lb).toBeGreaterThan(110);
      expect((await meanOf(file(right))).slice(0, 3)).toEqual([255, 0, 0]);
      const meta = await sharp(readFileSync(file(left))).metadata();
      expect([meta.width, meta.height]).toEqual([200, 200]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the crop is of the image as it is seen: a photo stored sideways is turned first", async () => {
    // orientation 6: seen 200 x 400, the blue quarter on top
    const dir = app({ "images/photo.jpg": await flag(6) });
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), encoder, { widths: [64], crop: { aspect: [1, 1], focus: { x: 0.5, y: 0 } } }))!;
      const image = plan.images["images/photo.jpg"]!;
      expect([image.width, image.height]).toEqual([200, 200]);
      const [r, , b] = await meanOf(plan.files.find((f) => `/assets/${f.name}` === image.src)!.from);
      // the top square: half blue, half red
      expect(b).toBeGreaterThan(100);
      expect(r).toBeGreaterThan(100);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a changed crop is other files; no crop is the key 1.7 cached the image under", async () => {
    const dir = app({ "images/flag.png": await flag() });
    try {
      const cache = join(dir, ".cache");
      await planImages(dir, cache, encoder, { widths: [64] });
      const [plain] = readdirSync(cache);
      // the key as 1.7 wrote it: the bytes, then the settings with no word of a crop
      const enc = encoder();
      const settings = { version: 1, avif: { quality: 50, effort: 4 }, webp: { quality: 75, effort: 4 }, jpeg: { quality: 75, mozjpeg: true }, png: { compressionLevel: 9, adaptiveFiltering: true }, blur: { quality: 40 }, widths: [64], sharp: enc.version };
      const bytes = new Uint8Array(readFileSync(join(dir, "images/flag.png")));
      expect(plain).toBe(`${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 32)}-${contentHash(JSON.stringify(settings))}`);
      await planImages(dir, cache, encoder, { widths: [64], crop: { aspect: [1, 1] } });
      const [square] = readdirSync(cache);
      expect(square).not.toBe(plain);
      await planImages(dir, cache, encoder, { widths: [64], crop: { aspect: [1, 1], focus: { x: 0, y: 0 } } });
      expect(readdirSync(cache)[0]).not.toBe(square);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("without sharp a crop is refused by its code, never skipped: the page reserved other proportions", async () => {
    const dir = app({ "images/flag.png": await flag() });
    try {
      const refused = planImages(dir, join(dir, ".cache"), () => bunEncoder(), { crop: { aspect: [1, 1] } });
      await expect(refused).rejects.toThrow("BORGO_E4140");
      await expect(refused).rejects.toThrow("bun add -d sharp");
      // and bun makes the image whole where no crop is set
      const plan = await planImages(dir, join(dir, ".cache"), () => bunEncoder(), null);
      expect(plan!.images["images/flag.png"]!.width).toBe(400);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
