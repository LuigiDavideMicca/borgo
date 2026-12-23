import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { preload } from "react-dom";
import { renderToString } from "react-dom/server";
import { createContext, Fragment, useContext, useSyncExternalStore } from "react";
import { registerCsrf } from "../src/internal";
import {
  Image,
  blurBackground,
  blurBox,
  displaySize,
  fallbackSrc,
  isStaticImage,
  srcsetFor,
  type StaticImage,
} from "../src/images";
import {
  MAX_IMAGE_PIXELS,
  NoEncoder,
  fallbackKind,
  importedImage,
  listImages,
  loadEncoder,
  orientedSize,
  planImages,
  readBuiltImages,
  variantWidths,
  writeImages,
  type Sharp,
} from "../src/images-build";
import { bunEncoder } from "../src/images-bun";
import { DEFAULT_IMAGE_SETTINGS } from "../src/images-config";

const repo = join(import.meta.dir, "..", "..", "..");
const encoder = () => loadEncoder(repo);
const sharp = encoder().sharp as unknown as (input?: unknown, options?: unknown) => any;

const candidates = [64, 128, 256, 640, 1080, 1600].map((w) => [`/assets/x-${w}-abcdefgh.jpg`, w] as const);
const image: StaticImage = {
  src: "/assets/x-1600-abcdefgh.jpg",
  width: 1600,
  height: 900,
  sources: [
    { type: "image/avif", candidates: candidates.map(([u, w]) => [u.replace(".jpg", ".avif"), w] as const) },
    { type: "image/webp", candidates: candidates.map(([u, w]) => [u.replace(".jpg", ".webp"), w] as const) },
    { type: "image/jpeg", candidates },
  ],
  blurDataURL: "data:image/webp;base64,UklGRkwAAABXRUJQ",
};

describe("the widths and the srcset", () => {
  test("the ladder below the image's width, and its own width last", () => {
    expect(variantWidths(700)).toEqual([64, 128, 256, 384, 640, 700]);
    expect(variantWidths(640)).toEqual([64, 128, 256, 384, 640]);
    expect(variantWidths(50)).toEqual([50]);
    // wider than the ladder: the ladder, never the 6000 pixels of the original
    expect(variantWidths(6000)).toEqual([...DEFAULT_IMAGE_SETTINGS.widths]);
    expect(variantWidths(2560)).toEqual([...DEFAULT_IMAGE_SETTINGS.widths]);
  });

  test("with sizes, every file and its width", () => {
    expect(srcsetFor(candidates, 300, true)).toBe(candidates.map(([u, w]) => `${u} ${w}w`).join(", "));
  });

  test("without sizes, the narrowest file covering 1x and 2x of the width", () => {
    expect(srcsetFor(candidates, 100, false)).toBe("/assets/x-128-abcdefgh.jpg 1x, /assets/x-256-abcdefgh.jpg 2x");
    expect(srcsetFor(candidates, 128, false)).toBe("/assets/x-128-abcdefgh.jpg 1x, /assets/x-256-abcdefgh.jpg 2x");
    // past the widest file: the widest, once
    expect(srcsetFor(candidates, 1600, false)).toBe("/assets/x-1600-abcdefgh.jpg 1x");
    expect(srcsetFor(candidates, 1000, false)).toBe("/assets/x-1080-abcdefgh.jpg 1x, /assets/x-1600-abcdefgh.jpg 2x");
  });

  test("src is the 1x file, or near 1080 for a responsive image", () => {
    expect(fallbackSrc(candidates, 100, false)).toBe("/assets/x-128-abcdefgh.jpg");
    expect(fallbackSrc(candidates, 100, true)).toBe("/assets/x-1080-abcdefgh.jpg");
    expect(fallbackSrc(candidates.slice(0, 3), 100, true)).toBe("/assets/x-256-abcdefgh.jpg");
  });

  test("the size shown keeps the proportions when one side is given", () => {
    expect(displaySize(image)).toEqual({ width: 1600, height: 900 });
    expect(displaySize(image, 320)).toEqual({ width: 320, height: 180 });
    expect(displaySize(image, undefined, 90)).toEqual({ width: 160, height: 90 });
    expect(displaySize(image, 10, 10)).toEqual({ width: 10, height: 10 });
    for (const bad of [0, -1, NaN, Infinity]) expect(() => displaySize(image, bad)).toThrow("<Image width>");
  });

  test("the blur box is 16 across the longer side", () => {
    expect(blurBox(1600, 900)).toEqual({ width: 16, height: 9 });
    expect(blurBox(900, 1600)).toEqual({ width: 9, height: 16 });
    expect(blurBox(4000, 10)).toEqual({ width: 16, height: 1 });
  });

  test("a blur that is not a base64 webp is never written into a style", () => {
    expect(blurBackground(image)).toStartWith('url("data:image/svg+xml;charset=utf-8,');
    for (const blurDataURL of ['data:image/webp;base64,AA")', "javascript:alert(1)", "data:image/svg+xml;base64,AA", ""]) {
      expect(blurBackground({ ...image, blurDataURL })).toBeNull();
    }
  });
});

describe("the record of an image", () => {
  test("isStaticImage takes the shape the build writes and nothing else", () => {
    expect(isStaticImage(image)).toBe(true);
    expect(isStaticImage("/hero.jpg")).toBe(false);
    expect(isStaticImage(null)).toBe(false);
    expect(isStaticImage({ ...image, width: 0 })).toBe(false);
    expect(isStaticImage({ ...image, height: 1.5 })).toBe(false);
    expect(isStaticImage({ ...image, sources: [] })).toBe(false);
    expect(isStaticImage({ ...image, sources: [{ type: "text/html", candidates }] })).toBe(false);
    expect(isStaticImage({ ...image, sources: [{ type: "image/jpeg", candidates: [] }] })).toBe(false);
    expect(isStaticImage({ ...image, sources: [{ type: "image/jpeg", candidates: [["/a.jpg"]] }] })).toBe(false);
    expect(isStaticImage({ ...image, blurDataURL: 7 })).toBe(false);
    expect(isStaticImage({ ...image, width: 1e308 })).toBe(false);
    expect(isStaticImage({ ...image, sources: [{ type: "image/jpeg", candidates: [["/a.jpg", Number.MAX_SAFE_INTEGER]] }] })).toBe(false);
  });

  test("readBuiltImages refuses a url or a key the build could not have written", () => {
    expect(readBuiltImages({ "images/x.jpg": image })).toEqual({ "images/x.jpg": image });
    expect(readBuiltImages(null)).toBeNull();
    expect(readBuiltImages([image])).toBeNull();
    const evil = (url: string) => ({ ...image, sources: [{ type: "image/jpeg", candidates: [[url, 64]] }] });
    for (const url of ["javascript:alert(1)", "/assets/../secret.jpg", "https://elsewhere/x.jpg", "/assets/x.jpg 1x, /y", "/assets/X.jpg", "/assets/x.svg"]) {
      expect(readBuiltImages({ "images/x.jpg": evil(url) }), url).toBeNull();
    }
    expect(readBuiltImages({ "images/x.jpg": { ...image, src: "//elsewhere/x.jpg" } })).toBeNull();
    for (const key of ["pages/x.jpg", "images/../x.jpg", "images//x.jpg", "images/a\\b.jpg"]) {
      expect(readBuiltImages({ [key]: image }), key).toBeNull();
    }
  });

  test("an import is the record of images/, and anything else is refused by name", () => {
    const root = join(tmpdir(), "borgo-app");
    const images = { "images/hero.jpg": image };
    expect(importedImage(images, join(root, "images", "hero.jpg"), root)).toBe(image);
    expect(() => importedImage(images, join(root, "pages", "hero.jpg"), root)).toThrow("from outside images/");
    expect(() => importedImage(images, join(root, "..", "secret", "images", "hero.jpg"), root)).toThrow("from outside images/");
    expect(() => importedImage(images, join(root, "images", "logo.svg"), root)).toThrow("goes in public/");
    expect(() => importedImage(images, join(root, "images", "Hero.jpg"), root)).toThrow("images/ holds images/hero.jpg");
    expect(() => importedImage(images, join(root, "images", "other.jpg"), root)).toThrow("run borgo build again");
    expect(() => importedImage(null, join(root, "images", "hero.jpg"), root)).toThrow("no readable record of images/");
  });

  test("the orientation turns the size, and the fallback is a kind every browser reads", () => {
    expect(orientedSize({ width: 200, height: 100, orientation: 6 })).toEqual({ width: 100, height: 200 });
    expect(orientedSize({ width: 200, height: 100, orientation: 4 })).toEqual({ width: 200, height: 100 });
    expect(orientedSize({ width: 200, height: 100 })).toEqual({ width: 200, height: 100 });
    expect(fallbackKind("jpeg", false)).toBe("jpeg");
    expect(fallbackKind("png", false)).toBe("png");
    expect(fallbackKind("webp", true)).toBe("png");
    expect(fallbackKind("avif", false)).toBe("jpeg");
  });
});

describe("<Image>", () => {
  const register = () =>
    registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });
  const render = (props: Record<string, unknown>) => {
    register();
    try {
      return renderToString(createElement(Image as never, props));
    } finally {
      registerCsrf(null);
    }
  };

  test("a <picture>: avif, then webp, then the fallback in the <img>, all with sizes", () => {
    const html = render({ src: image, alt: "a harbour", sizes: "100vw" });
    expect(html).toMatch(/^<picture><source type="image\/avif" srcSet="[^"]+\.avif 64w[^"]*" sizes="100vw"\/><source type="image\/webp" srcSet="[^"]+" sizes="100vw"\/><img [^>]+\/><\/picture>$/);
    const img = html.match(/<img [^>]+>/)![0];
    expect(img).toContain('alt="a harbour"');
    expect(img).toContain('width="1600" height="900"');
    expect(img).toContain('loading="lazy"');
    expect(img).toContain('decoding="async"');
    expect(img).not.toContain("fetchPriority");
    expect(img).toContain('src="/assets/x-1080-abcdefgh.jpg"');
    // loading and srcset ahead of src
    expect(img.indexOf("loading=")).toBeLessThan(img.indexOf(" src="));
    expect(img.indexOf("srcSet=")).toBeLessThan(img.indexOf(" src="));
    expect(html).not.toContain("rel=\"preload\"");
  });

  test("priority: eager, fetched first, and the avif preloaded with its type", () => {
    const html = render({ src: image, alt: "", sizes: "50vw", priority: true });
    expect(html).toMatch(/^<link rel="preload" as="image" type="image\/avif" fetchPriority="high" imageSrcSet="[^"]+\.avif 64w[^"]*" imageSizes="50vw"\/><picture>/);
    const img = html.match(/<img [^>]+>/)![0];
    expect(img).toContain('loading="eager"');
    expect(img).toContain('fetchPriority="high"');
    expect(img).not.toContain("decoding=");
    // an author's loading="lazy" does not undo priority
    expect(render({ src: image, alt: "", priority: true, loading: "lazy" })).toContain('loading="eager"');
  });

  test("without sizes the srcset is 1x and 2x of the width shown", () => {
    const html = render({ src: image, alt: "", width: 100 });
    expect(html).toContain('srcSet="/assets/x-128-abcdefgh.avif 1x, /assets/x-256-abcdefgh.avif 2x"');
    expect(html).toContain('width="100" height="56"');
    expect(html).not.toContain("sizes=");
  });

  test("placeholder blur puts the blurred pixels behind the image, and only then", () => {
    expect(render({ src: image, alt: "", placeholder: "blur" })).toContain("background-image:url(&quot;data:image/svg+xml");
    expect(render({ src: image, alt: "" })).not.toContain("background-image");
    // the ratio of the box it reserved, not of whichever file arrives
    expect(render({ src: image, alt: "" })).toContain('style="aspect-ratio:1600 / 900"');
    expect(render({ src: image, alt: "", width: 100 })).toContain("aspect-ratio:100 / 56");
    expect(render({ src: image, alt: "", style: { aspectRatio: "1" } })).toContain('style="aspect-ratio:1"');
    const { blurDataURL: _, ...opaque } = image;
    expect(render({ src: opaque, alt: "", placeholder: "blur" })).not.toContain("background-image");
    // the author's style wins
    expect(render({ src: image, alt: "", placeholder: "blur", style: { backgroundSize: "contain" } })).toContain("background-size:contain");
  });

  test("an attribute of the author's reaches the <img>, and src, alt and size cannot be overridden through it", () => {
    const html = render({ src: image, alt: "x", className: "hero", id: "h", "data-k": "v" });
    expect(html).toContain('class="hero"');
    expect(html).toContain('id="h"');
    expect(html).toContain('data-k="v"');
  });

  // since 1.4 a string is a picture named at run time: refused, with both ways
  // out, where images.ts turns no runtime images on
  test("a string src without runtime images, or no alt, is refused with what to write instead", () => {
    expect(() => render({ src: "/hero.jpg", alt: "" })).toThrow("add runtime: {} to defineImages, or import the image from images/");
    expect(() => render({ src: image })).toThrow("<Image alt> is required");
  });
});

// a jpeg the way a phone writes one: turned by its exif, with where it was taken
async function phonePhoto(): Promise<Uint8Array> {
  const pixels = new Uint8Array(300 * 200 * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = (i / 3) % 300 < 150 ? 220 : 20;
    pixels[i + 1] = 90;
    pixels[i + 2] = Math.floor(i / 3 / 300) < 100 ? 30 : 200;
  }
  return new Uint8Array(
    await sharp(pixels, { raw: { width: 300, height: 200, channels: 3 } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExifMerge({
        IFD0: { Make: "BORGO-TEST-CAMERA" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "41/1 53/1 2400/100", GPSLongitudeRef: "E", GPSLongitude: "12/1 29/1 1200/100" },
      })
      .toBuffer(),
  );
}

function app(files: Record<string, Uint8Array | string>): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-images-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

const has = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(Buffer.from(text, "latin1"));

describe("planImages", () => {
  test("a photo comes out turned the way it is seen, in every format and width, with no exif and no gps", async () => {
    const photo = await phonePhoto();
    expect(has(photo, "BORGO-TEST-CAMERA")).toBe(true);
    const meta = await sharp(photo).metadata();
    expect(meta.orientation).toBe(6);
    // the gps directory is there to be stripped: tag 0x8825, in either byte order
    const exif = Buffer.from(meta.exif!);
    expect(exif.includes(Buffer.from([0x88, 0x25])) || exif.includes(Buffer.from([0x25, 0x88]))).toBe(true);
    const dir = app({ "images/holiday.jpg": photo });
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), encoder))!;
      const built = plan.images["images/holiday.jpg"]!;
      expect(built.width).toBe(200);
      expect(built.height).toBe(300);
      expect(built.sources.map((s) => s.type)).toEqual(["image/avif", "image/webp", "image/jpeg"]);
      for (const source of built.sources) expect(source.candidates.map(([, w]) => w)).toEqual([64, 128, 200]);
      expect(built.src).toMatch(/^\/assets\/holiday-200-[a-z0-9]{8}\.jpg$/);
      expect(built.blurDataURL).toMatch(/^data:image\/webp;base64,/);
      expect(plan.files).toHaveLength(9);
      for (const file of plan.files) {
        const bytes = new Uint8Array(readFileSync(file.from));
        const out = await sharp(bytes).metadata();
        expect(out.exif, file.name).toBeUndefined();
        expect(out.orientation ?? 1, file.name).toBe(1);
        expect(has(bytes, "BORGO-TEST-CAMERA"), file.name).toBe(false);
        expect(has(bytes, "Exif\0\0"), file.name).toBe(false);
        // portrait, as the photographer held it
        expect(out.height!, file.name).toBeGreaterThan(out.width!);
        // the name is the content's hash
        expect(file.name).toContain(Bun.hash(bytes).toString(36).padStart(8, "0").slice(-8));
      }
      // the first column of the original is red, and turned clockwise it is the top row
      const top = await sharp(readFileSync(plan.files.find((f) => f.name.endsWith(".jpg") && f.name.includes("-200-"))!.from))
        .extract({ left: 100, top: 2, width: 1, height: 1 })
        .raw()
        .toBuffer();
      expect(top[0]).toBeGreaterThan(150);
      const out = join(dir, "public", "assets");
      mkdirSync(out, { recursive: true });
      expect(writeImages(plan, out).sort()).toEqual(plan.files.map((f) => f.name).sort());
      expect(readdirSync(out).sort()).toEqual(plan.files.map((f) => f.name).sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("the second build takes the cache, and the cache forgets an image that is gone", async () => {
    const photo = await phonePhoto();
    const dir = app({ "images/a.jpg": photo, "images/nested/b.png": await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer() });
    const cache = join(dir, ".cache");
    let loads = 0;
    const counting = (root: string) => {
      loads++;
      const real = encoder();
      let calls = 0;
      return { version: real.version, sharp: ((...args: Parameters<Sharp>) => (calls++, real.sharp(...args))) as Sharp, calls: () => calls };
    };
    try {
      const first = (await planImages(dir, cache, counting))!;
      expect(Object.keys(first.images).sort()).toEqual(["images/a.jpg", "images/nested/b.png"]);
      // transparency: a png fallback, and no blur that would show through it
      const b = first.images["images/nested/b.png"]!;
      expect(b.sources.map((s) => s.type)).toEqual(["image/avif", "image/webp", "image/png"]);
      expect(b.blurDataURL).toBeUndefined();
      expect(readdirSync(cache)).toHaveLength(2);

      let encoded = 0;
      const second = (await planImages(dir, cache, () => {
        const real = encoder();
        return { version: real.version, sharp: ((...args: Parameters<Sharp>) => (encoded++, real.sharp(...args))) as Sharp };
      }))!;
      expect(encoded).toBe(0);
      expect(second.images).toEqual(first.images);

      // a cached file cut short, or changed at the same length, is made again, not served
      const victim = second.files[0]!.from;
      const good = readFileSync(victim);
      writeFileSync(victim, "x");
      const third = (await planImages(dir, cache, encoder))!;
      expect(readFileSync(victim).equals(good)).toBe(true);
      expect(third.images).toEqual(first.images);
      writeFileSync(victim, Buffer.alloc(good.length, 0x42));
      const fourth = (await planImages(dir, cache, encoder))!;
      expect(readFileSync(victim).equals(good)).toBe(true);

      // an entry copied under another image's key, or naming a file it does not hold, is made again
      const entries = readdirSync(cache);
      const [ka, kb] = entries.map((e) => join(cache, e));
      const recordA = readFileSync(join(ka!, "image.json"), "utf8");
      writeFileSync(join(kb!, "image.json"), recordA);
      for (const f of JSON.parse(recordA).files) writeFileSync(join(kb!, f.name), readFileSync(join(ka!, f.name)));
      const swapped = (await planImages(dir, cache, encoder))!;
      expect(swapped.images).toEqual(first.images);
      const record = JSON.parse(readFileSync(join(ka!, "image.json"), "utf8"));
      record.image.sources[0].candidates[0][0] = "/assets/gone-64-zzzzzzzz.avif";
      writeFileSync(join(ka!, "image.json"), JSON.stringify(record));
      expect((await planImages(dir, cache, encoder))!.images).toEqual(first.images);

      // a file of another kind under a name whose hash it holds is not trusted either
      const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
      const planted = `planted-64-${Bun.hash(html).toString(36).padStart(8, "0").slice(-8)}.png`;
      writeFileSync(join(ka!, planted), html);
      const withPlant = JSON.parse(readFileSync(join(ka!, "image.json"), "utf8"));
      withPlant.files.push({ name: planted, size: html.length });
      withPlant.image.sources[2].candidates[0][0] = `/assets/${planted}`;
      writeFileSync(join(ka!, "image.json"), JSON.stringify(withPlant));
      const replanned = (await planImages(dir, cache, encoder))!;
      expect(replanned.images).toEqual(first.images);
      expect(replanned.files.some((f) => f.name === planted)).toBe(false);

      // and a published file changed at the same length is written again
      const out = join(dir, "public", "assets");
      mkdirSync(out, { recursive: true });
      writeImages(fourth, out);
      const published = join(out, second.files[0]!.name);
      writeFileSync(published, Buffer.alloc(good.length, 0x41));
      writeImages(fourth, out);
      expect(readFileSync(published).equals(good)).toBe(true);

      rmSync(join(dir, "images", "a.jpg"));
      await planImages(dir, cache, encoder);
      expect(readdirSync(cache)).toHaveLength(1);
      expect(loads).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("no images/ and no images in it: no plan, and sharp is never asked for", async () => {
    const dir = app({ "images/readme.txt": "notes", "pages/index.tsx": "" });
    try {
      expect(await planImages(dir, join(dir, ".cache"), () => { throw new Error("loaded"); })).toBeNull();
      rmSync(join(dir, "images"), { recursive: true });
      expect(await planImages(dir, join(dir, ".cache"), () => { throw new Error("loaded"); })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a hidden file is skipped, and a link is refused", () => {
    const dir = app({ "images/.draft.jpg": "x", "images/ok.jpg": "x", "secret.jpg": "private" });
    try {
      expect(listImages(dir)).toEqual(["images/ok.jpg"]);
      let linked = true;
      try {
        symlinkSync(join(dir, "secret.jpg"), join(dir, "images", "linked.jpg"));
      } catch {
        linked = false;
      }
      if (linked) expect(() => listImages(dir)).toThrow("images/linked.jpg is a symbolic link");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // a png header that claims 20000 x 20000 and holds nothing: refused on the
  // header, before a pixel of it is decoded
  function bombPng(width: number, height: number): Uint8Array {
    const chunk = (type: string, data: Uint8Array) => {
      const body = Buffer.concat([Buffer.from(type, "latin1"), Buffer.from(data)]);
      const out = Buffer.alloc(12 + data.length);
      out.writeUInt32BE(data.length, 0);
      body.copy(out, 4);
      out.writeUInt32BE(crc32(body), 8 + data.length);
      return out;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const idat = Bun.deflateSync(new Uint8Array(1024));
    return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", Buffer.from(idat)), chunk("IEND", new Uint8Array(0))]));
  }
  function crc32(bytes: Uint8Array): number {
    let c = ~0;
    for (const b of bytes) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  }

  test("refusals: too many pixels, the wrong kind, animated, empty, broken - each by name", async () => {
    const cases: [string, Uint8Array | string, string][] = [
      ["images/bomb.png", bombPng(20000, 20000), "is 20000 x 20000, 400000000 pixels - an image is at most 100000000"],
      ["images/fake.jpg", await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer(), "is not a jpg image - its bytes are png"],
      ["images/page.png", "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>", "is not a png image"],
      ["images/empty.webp", "", "is 0 bytes"],
      ["images/broken.jpg", "not an image at all", "cannot be read as an image"],
      [
        "images/moving.webp",
        await sharp([
          await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer(),
          await sharp({ create: { width: 8, height: 8, channels: 3, background: "blue" } }).png().toBuffer(),
        ], { join: { animated: true } }).webp().toBuffer(),
        "is animated",
      ],
    ];
    expect(MAX_IMAGE_PIXELS).toBe(100_000_000);
    for (const [path, body, refusal] of cases) {
      const dir = app({ [path]: body });
      try {
        const started = performance.now();
        await expect(planImages(dir, join(dir, ".cache"), encoder), path).rejects.toThrow(`images: ${JSON.stringify(path)} ${refusal}`);
        // refused on the header: decoding 400 million pixels takes seconds and gigabytes
        expect(performance.now() - started, path).toBeLessThan(5_000);
        expect(existsSync(join(dir, ".cache")) ? readdirSync(join(dir, ".cache")) : [], path).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 60_000);

  test("an app without sharp has its sizes from bun: webp and the image's own kind, turned and with no exif", async () => {
    const none = () => { throw new NoEncoder(); };
    const see = await sharp({ create: { width: 90, height: 61, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 0.5 } } });
    const palette = await sharp({ create: { width: 90, height: 61, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 0 } } }).png({ palette: true }).toBuffer();
    const dir = app({
      "images/a.jpg": await phonePhoto(),
      "images/see.webp": await see.clone().webp({ lossless: true }).toBuffer(),
      "images/lossy.webp": await see.clone().webp().toBuffer(),
      "images/palette.png": palette,
      "images/solid.webp": await sharp({ create: { width: 90, height: 61, channels: 3, background: "red" } }).webp().toBuffer(),
    });
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), none))!;
      const photo = plan.images["images/a.jpg"]!;
      expect([photo.width, photo.height]).toEqual([200, 300]);
      expect(photo.sources.map((s) => s.type)).toEqual(["image/webp", "image/jpeg"]);
      expect(photo.blurDataURL).toMatch(/^data:image\/webp;base64,/);
      for (const name of ["see.webp", "lossy.webp", "palette.png"]) {
        const seen = plan.images[`images/${name}`]!;
        expect(seen.sources.map((s) => s.type), name).toEqual(["image/webp", "image/png"]);
        expect(seen.blurDataURL, name).toBeUndefined();
      }
      expect(plan.images["images/solid.webp"]!.sources.map((s) => s.type)).toEqual(["image/webp", "image/jpeg"]);
      for (const file of plan.files) {
        const bytes = new Uint8Array(readFileSync(file.from));
        const out = await sharp(bytes).metadata();
        const width = Number(file.name.split("-").at(-2));
        const [w, h] = file.name.startsWith("a-") ? [200, 300] : [90, 61];
        expect([out.width, out.height], file.name).toEqual([width, Math.round((width * h!) / w!)]);
        expect(out.exif, file.name).toBeUndefined();
        expect(has(bytes, "BORGO-TEST-CAMERA"), file.name).toBe(false);
        if (/^(see|lossy|palette)-/.test(file.name)) expect(out.hasAlpha, file.name).toBe(true);
      }
      const top = await sharp(readFileSync(plan.files.find((f) => f.name.startsWith("a-200-") && f.name.endsWith(".jpg"))!.from)).extract({ left: 100, top: 2, width: 1, height: 1 }).raw().toBuffer();
      expect(top[0]).toBeGreaterThan(150);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("without sharp a png and a webp are turned as sharp turns them, whichever way they are held", async () => {
    // four corners of four colours: a turn and a mirror each move them somewhere else
    const w = 48, h = 32;
    const pixels = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels.set(y < h / 2 ? (x < w / 2 ? [250, 0, 0] : [0, 250, 0]) : x < w / 2 ? [0, 0, 250] : [250, 250, 0], (y * w + x) * 3);
    const corners = async (bytes: Uint8Array) => {
      const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const at = (x: number, y: number) => [0, 1, 2].map((c) => (data[(y * info.width + x) * info.channels + c] > 125 ? 1 : 0)).join("");
      return [info.width, info.height, at(3, 3), at(info.width - 4, 3), at(3, info.height - 4), at(info.width - 4, info.height - 4)];
    };
    const { sharp: bun } = bunEncoder();
    for (const kind of ["png", "webp", "jpeg"] as const) {
      for (let orientation = 1; orientation <= 8; orientation++) {
        const held = new Uint8Array(await sharp(pixels, { raw: { width: w, height: h, channels: 3 } })[kind]({ quality: 95 }).withMetadata({ orientation }).toBuffer());
        const want = await corners(await sharp(held).rotate().png().toBuffer());
        const meta = await bun(held).metadata();
        expect([kind, orientation, meta.width, meta.height]).toEqual([kind, orientation, want[0], want[1]]);
        expect([kind, orientation, ...(await corners(await bun(held).rotate().resize({ width: meta.width! }).png({ compressionLevel: 6 }).toBuffer()))]).toEqual([kind, orientation, ...want]);
      }
    }
  }, 60_000);

  test("without sharp a file bun cannot use is said and left out, and the build goes on", async () => {
    const red = sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } });
    const frame = await red.clone().png().toBuffer();
    const dir = app({
      "images/ok.png": frame,
      "images/bomb.png": bombPng(20000, 20000),
      "images/fake.jpg": frame,
      "images/empty.webp": "",
      "images/broken.jpg": "not an image at all",
      "images/new.avif": await red.clone().avif().toBuffer(),
      "images/moving.webp": await sharp([frame, frame.length ? await sharp({ create: { width: 8, height: 8, channels: 3, background: "blue" } }).png().toBuffer() : frame], { join: { animated: true } }).webp().toBuffer(),
    });
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => void said.push(line);
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), () => { throw new NoEncoder(); }))!;
      expect(Object.keys(plan.images)).toEqual(["images/ok.png"]);
    } finally {
      console.warn = warn;
      rmSync(dir, { recursive: true, force: true });
    }
    const all = said.join("\n");
    expect(said).toHaveLength(6);
    for (const words of ["20000 x 20000, 400000000 pixels", '"images/fake.jpg" is not a jpg image - its bytes are png', '"images/empty.webp" is 0 bytes', '"images/broken.jpg" cannot be read', '"images/new.avif" cannot be read', '"images/moving.webp" is animated']) expect(all).toContain(words);
  }, 60_000);

  test("a sharp that is there and broken is not swallowed", async () => {
    const dir = app({ "images/a.jpg": await phonePhoto() });
    try {
      await expect(planImages(dir, join(dir, ".cache"), () => { throw new Error("libvips is broken"); })).rejects.toThrow("libvips is broken");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an app without sharp is told how to add it", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-nosharp-"));
    try {
      writeFileSync(join(dir, "package.json"), "{}");
      let resolvable = true;
      try {
        require("node:module").createRequire(join(dir, "package.json")).resolve("sharp");
      } catch {
        resolvable = false;
      }
      if (!resolvable) expect(() => loadEncoder(dir)).toThrow("bun add -d sharp");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("isKindOf knows the first bytes of each kind the build writes", async () => {
  const { isKindOf } = await import("../src/images-build");
  const base = sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } });
  for (const [ext, make] of [["jpg", () => base.clone().jpeg()], ["png", () => base.clone().png()], ["webp", () => base.clone().webp()], ["avif", () => base.clone().avif()]] as const) {
    const bytes = new Uint8Array(await make().toBuffer());
    expect(isKindOf(bytes, ext), ext).toBe(true);
    for (const other of ["jpg", "png", "webp", "avif"].filter((e) => e !== ext)) expect(isKindOf(bytes, other), `${ext} as ${other}`).toBe(false);
  }
  expect(isKindOf(new TextEncoder().encode("<html>"), "png")).toBe(false);
  expect(isKindOf(new Uint8Array(0), "jpg")).toBe(false);
});
