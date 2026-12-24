import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, createElement, Fragment, useContext, useSyncExternalStore } from "react";
import { preload } from "react-dom";
import { renderToString } from "react-dom/server";
import { registerCsrf } from "../src/internal";
import { Image, isStaticImage, type StaticImage } from "../src/images";
import {
  MAX_ANIMATION_FRAMES,
  MAX_ANIMATION_PIXELS,
  MAX_ANIMATION_SECONDS,
  animationFacts,
  importedImage,
  loadEncoder,
  planImages,
  readBuiltImages,
  type Encoder,
} from "../src/images-build";
import { bunEncoder } from "../src/images-bun";
import { buildAssets, buildLeftUnfinished, readBuildImages, readBuildOutputs } from "../src/build";
import { existsSync, statSync } from "node:fs";

const repo = join(import.meta.dir, "..", "..", "..");
const encoder = () => loadEncoder(repo);
const sharp = encoder().sharp as unknown as (input?: unknown, options?: unknown) => any;

function app(files: Record<string, Uint8Array | string>): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-animated-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

const frame = (background: string, width = 40, height = 20) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const moving = async (kind: "gif" | "webp", width = 40, height = 20): Promise<Uint8Array> => {
  const joined = sharp(await Promise.all(["red", "green", "blue"].map((b) => frame(b, width, height))), { join: { animated: true } });
  return new Uint8Array(await (kind === "gif" ? joined.gif({ delay: [100, 100, 100] }) : joined.webp({ delay: [100, 100, 100] })).toBuffer());
};

// a gif written by hand: a canvas of any size it likes to claim, and frames of one pixel
function gif(width: number, height: number, frames: number, delay = 10): Uint8Array {
  const out: number[] = [...Buffer.from("GIF89a"), width & 255, width >> 8, height & 255, height >> 8, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
  for (let i = 0; i < frames; i++) {
    out.push(0x21, 0xf9, 4, 0, delay & 255, delay >> 8, 0, 0);
    out.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0);
  }
  out.push(0x3b);
  return new Uint8Array(out);
}

// an animated webp of headers alone: the canvas it claims, and frames with no picture in them
function webp(width: number, height: number, frames: number, ms = 100): Uint8Array {
  const u24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
  const chunk = (name: string, body: number[]) => [...Buffer.from(name), body.length & 255, (body.length >> 8) & 255, 0, 0, ...body, ...(body.length % 2 ? [0] : [])];
  const body = [
    ...Buffer.from("WEBP"),
    ...chunk("VP8X", [0x02, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)]),
    ...chunk("ANIM", [0, 0, 0, 0, 0, 0]),
    ...Array.from({ length: frames }, () => chunk("ANMF", [...u24(0), ...u24(0), ...u24(width - 1), ...u24(height - 1), ...u24(ms), 0])).flat(),
  ];
  return new Uint8Array([...Buffer.from("RIFF"), body.length & 255, (body.length >> 8) & 255, (body.length >> 16) & 255, 0, ...body]);
}

// an encoder that says when a file was opened: a refusal from the header opens none
function watched(): { encoder: () => Encoder; opened: () => number } {
  let opened = 0;
  const real = encoder();
  return {
    opened: () => opened,
    encoder: () => ({
      ...real,
      sharp: ((input: Uint8Array, options?: object) => {
        opened++;
        return real.sharp(input, options);
      }) as Encoder["sharp"],
    }),
  };
}

describe("what an animation says of itself, read without decoding a frame", () => {
  test("the canvas, the frames and how long they last", async () => {
    expect(animationFacts(await moving("gif"))).toEqual({ width: 40, height: 20, frames: 3, ms: 300 });
    expect(animationFacts(await moving("webp"))).toEqual({ width: 40, height: 20, frames: 3, ms: 300 });
    expect(animationFacts(gif(65535, 65535, 2))).toEqual({ width: 65535, height: 65535, frames: 2, ms: 200 });
    expect(animationFacts(webp(16384, 16384, 5, 40))).toEqual({ width: 16384, height: 16384, frames: 5, ms: 200 });
    // a frame of no delay is shown a tenth of a second
    expect(animationFacts(gif(1, 1, 4, 0))!.ms).toBe(400);
  });

  test("a still image is one frame, and what is neither kind is null", async () => {
    expect(animationFacts(new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).webp().toBuffer()))!.frames).toBe(1);
    expect(animationFacts(gif(8, 8, 1))!.frames).toBe(1);
    expect(animationFacts(new Uint8Array(await frame("red")))).toBeNull();
    expect(animationFacts(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  test("a file cut anywhere is read to its end and no further", async () => {
    const whole = gif(10, 10, 6);
    for (let cut = 0; cut <= whole.length; cut++) expect(() => animationFacts(whole.subarray(0, cut))).not.toThrow();
    const riff = webp(10, 10, 6);
    for (let cut = 0; cut <= riff.length; cut++) expect(() => animationFacts(riff.subarray(0, cut))).not.toThrow();
    // a block that claims more bytes than the file has ends the count
    const lying = new Uint8Array([...gif(10, 10, 1).subarray(0, -1), 0x21, 0xff, 255]);
    expect(animationFacts(lying)!.frames).toBe(1);
  });
});

describe("an animation that asks for more than it may is refused from its header", () => {
  test("the limits", () => {
    expect([MAX_ANIMATION_FRAMES, MAX_ANIMATION_PIXELS, MAX_ANIMATION_SECONDS]).toEqual([1000, 100_000_000, 300]);
  });

  const bombs: [string, Uint8Array, string][] = [
    // 90 bytes that claim two frames of 81 million pixels: each under what a still image may be, the two over
    ["two frames of a canvas a still image may have", webp(9000, 9000, 2), "is 9000 x 9000 over 2 frames, 162000000 pixels - an animation is at most 100000000 over all its frames"],
    // each frame small, the sum not: 1000 x 1000 over 200 frames
    ["many frames of a middling canvas", webp(1000, 1000, 200), "is 1000 x 1000 over 200 frames, 200000000 pixels"],
    ["more frames than a build makes", webp(4, 4, 1001), "has 1001 frames - an animation is at most 1000"],
    ["an animation of an hour", webp(4, 4, 4, 900_000), "lasts 3600 seconds - an animation is at most 300"],
  ];
  for (const [name, bytes, refusal] of bombs) {
    test(`${name}: refused by name and by code, and never opened`, async () => {
      const dir = app({ "images/bomb.webp": bytes });
      const watch = watched();
      try {
        const refused = planImages(dir, join(dir, ".cache"), watch.encoder);
        await expect(refused).rejects.toThrow(`images: "images/bomb.webp" ${refusal}`);
        await expect(refused).rejects.toThrow("BORGO_E4141");
        expect(watch.opened()).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test("a gif of the same claims: said, never opened, and the build goes on - a .gif was no image of the build in 1.x", async () => {
    const dir = app({ "images/bomb.gif": gif(9000, 9000, 2), "images/canvas.gif": gif(65535, 65535, 2), "images/long.gif": gif(2, 2, 3, 65535), "images/many.gif": gif(2, 2, 1001), "images/noise.gif": "GIF89a and then nothing a decoder reads", "images/ok.png": await frame("red") });
    const watch = watched();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), watch.encoder))!;
      expect(Object.keys(plan.images)).toEqual(["images/ok.png"]);
      const said = warn.mock.calls.flat().join("\n");
      expect(said).toContain('"images/bomb.gif" is 9000 x 9000 over 2 frames');
      expect(said).toContain('"images/canvas.gif" is 65535 x 65535, 4294836225 pixels - an image is at most 100000000');
      // ok.png alone was opened: its header, its three files and its blur
      expect(watch.opened()).toBe(5);
      expect(said).toContain('"images/long.gif" lasts 1966 seconds');
      expect(said).toContain('"images/many.gif" has 1001 frames');
      expect(said).toContain('"images/noise.gif"');
      expect(said).toContain("BORGO_E4141");
      // importing one of them says where to look
      expect(() => importedImage(plan.images, join(dir, "images", "bomb.gif"), dir)).toThrow("the last build made no sizes of it");
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a gif of one frame that claims a canvas of billions is refused as a still image is", async () => {
    const dir = app({ "images/still.gif": gif(65535, 65535, 1) });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const plan = await planImages(dir, join(dir, ".cache"), encoder);
      expect(Object.keys(plan!.images)).toEqual([]);
      expect(warn.mock.calls.flat().join("\n")).toMatch(/still\.gif" is 65535 x 65535, 4294836225 pixels - an image is at most 100000000/);
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a build with an image that moves", () => {
  const pagesOf = async (file: string) => {
    const meta = await sharp(readFileSync(file), { animated: true }).metadata();
    return { pages: meta.pages ?? 1, width: meta.width, height: meta.pageHeight ?? meta.height, format: meta.format };
  };

  for (const kind of ["gif", "webp"] as const) {
    test(`an animated ${kind}: every size as an animated webp and a gif, and its first frame still for reduced motion`, async () => {
      const dir = app({ [`images/spin.${kind}`]: await moving(kind, 200, 100) });
      try {
        const cache = join(dir, ".cache");
        const plan = (await planImages(dir, cache, encoder, { widths: [64, 512] }))!;
        const image = plan.images[`images/spin.${kind}`]!;
        expect(isStaticImage(image)).toBe(true);
        expect([image.width, image.height]).toEqual([200, 100]);
        expect(image.sources.map((s) => s.type)).toEqual(["image/webp", "image/gif"]);
        expect(image.src).toMatch(/^\/assets\/spin-200-[a-z0-9]+\.gif$/);
        const from = (url: string) => plan.files.find((f) => `/assets/${f.name}` === url)!.from;
        for (const source of image.sources) {
          expect(source.candidates.map(([, w]) => w)).toEqual([64, 200]);
          for (const [url, width] of source.candidates) {
            expect(await pagesOf(from(url))).toEqual({ pages: 3, width, height: width / 2, format: source.type.slice(6) });
          }
        }
        // no avif that moves: the encoder would write the frames as one tall still picture
        expect(image.still!.map((s) => s.type)).toEqual(["image/avif", "image/webp", kind === "gif" ? "image/png" : "image/jpeg"]);
        for (const source of image.still!) {
          for (const [url, width] of source.candidates) {
            const made = await pagesOf(from(url));
            expect([made.pages, made.width, made.height]).toEqual([1, width, width / 2]);
          }
        }
        // the record goes through what reads the build's inventory, and the cache answers the second build
        expect(readBuiltImages(plan.images)).toEqual(plan.images);
        const watch = watched();
        const again = (await planImages(dir, cache, watch.encoder, { widths: [64, 512] }))!;
        expect(again.images).toEqual(plan.images);
        expect(watch.opened()).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test("a crop cuts every frame", async () => {
    const dir = app({ "images/spin.gif": await moving("gif", 200, 100) });
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), encoder, { widths: [512], crop: { aspect: [1, 1] } }))!;
      const image = plan.images["images/spin.gif"]!;
      expect([image.width, image.height]).toEqual([100, 100]);
      expect(await pagesOf(plan.files.find((f) => `/assets/${f.name}` === image.src)!.from)).toEqual({ pages: 3, width: 100, height: 100, format: "gif" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a gif of one frame is a still image: avif, webp and a png, and nothing for reduced motion", async () => {
    const dir = app({ "images/dot.gif": new Uint8Array(await sharp(await frame("red")).gif().toBuffer()) });
    try {
      const image = (await planImages(dir, join(dir, ".cache"), encoder, { widths: [512] }))!.images["images/dot.gif"]!;
      expect(image.sources.map((s) => s.type)).toEqual(["image/avif", "image/webp", "image/png"]);
      expect(image.still).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("without sharp an animation is said by its code and no sizes are made of it; a still gif is made", async () => {
    const dir = app({ "images/spin.gif": await moving("gif"), "images/dot.gif": new Uint8Array(await sharp(await frame("red")).gif().toBuffer()) });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), () => bunEncoder()))!;
      expect(Object.keys(plan.images)).toEqual(["images/dot.gif"]);
      expect(plan.images["images/dot.gif"]!.sources.map((s) => s.type)).toEqual(["image/webp", "image/png"]);
      const said = warn.mock.calls.flat().join("\n");
      expect(said).toContain('"images/spin.gif" is animated, and bun writes no animation - sharp does: bun add -d sharp [BORGO_E4142]');
    } finally {
      warn.mockRestore();
      log.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("<Image> of an image that moves", () => {
  const candidates = (name: string, ext: string) => [64, 200].map((w) => [`/assets/${name}-${w}-abcdefgh.${ext}`, w] as const);
  const spin: StaticImage = {
    src: "/assets/spin-200-abcdefgh.gif",
    width: 200,
    height: 100,
    sources: [
      { type: "image/webp", candidates: candidates("spin", "webp") },
      { type: "image/gif", candidates: candidates("spin", "gif") },
    ],
    still: [
      { type: "image/avif", candidates: candidates("still", "avif") },
      { type: "image/webp", candidates: candidates("still", "webp") },
      { type: "image/png", candidates: candidates("still", "png") },
    ],
  };
  beforeAll(() => registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload }));
  const render = (props: Record<string, unknown>) => renderToString(createElement(Image as never, props as never));
  const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map((m) => m[0]);

  test("the first frame for a visitor who asked for reduced motion, in every format; the animation for the rest", () => {
    const html = render({ src: spin, alt: "", sizes: "100vw" });
    const sources = tags(html, "source");
    expect(sources).toHaveLength(4);
    for (const [i, type] of ["image/avif", "image/webp", "image/png"].entries()) {
      expect(sources[i]).toContain('media="(prefers-reduced-motion: reduce)"');
      expect(sources[i]).toContain(`type="${type}"`);
      expect(sources[i]).toContain("/assets/still-");
    }
    expect(sources[3]).not.toContain("media=");
    expect(sources[3]).toContain("/assets/spin-64-abcdefgh.webp 64w");
    const img = tags(html, "img")[0]!;
    expect(img).toContain("/assets/spin-200-abcdefgh.gif");
    expect(img).toContain('width="200"');
  });

  test("priority preloads the one the visitor is shown, not both", () => {
    const links = tags(render({ src: spin, alt: "", sizes: "100vw", priority: true }), "link");
    expect(links).toHaveLength(2);
    expect(links[0]).toContain('media="(prefers-reduced-motion: reduce)"');
    expect(links[0]).toContain("/assets/still-");
    expect(links[1]).toContain('media="(prefers-reduced-motion: no-preference)"');
    expect(links[1]).toContain("/assets/spin-");
  });

  test("as an entry of art it keeps the still frame, under the entry's media", () => {
    const wide: StaticImage = { src: "/assets/wide-200-abcdefgh.jpg", width: 200, height: 100, sources: [{ type: "image/jpeg", candidates: candidates("wide", "jpg") }] };
    const sources = tags(render({ src: wide, alt: "", art: [{ media: "(max-width: 40rem)", src: spin }] }), "source");
    expect(sources).toHaveLength(5);
    expect(sources[0]).toContain('media="(max-width: 40rem) and (prefers-reduced-motion: reduce)"');
    expect(sources[3]).toContain('media="(max-width: 40rem)"');
    expect(sources[3]).toContain("/assets/spin-");
  });

  test("a record whose still frames are not sources is no record", () => {
    expect(isStaticImage({ ...spin, still: [] })).toBe(false);
    expect(isStaticImage({ ...spin, still: [{ type: "text/html", candidates: [["/x", 1]] }] })).toBe(false);
    expect(readBuiltImages({ "images/spin.gif": { ...spin, still: [{ type: "image/png", candidates: [["https://elsewhere.example/a.png", 64]] }] } })).toBeNull();
  });
});

describe("a whole build with a gif in images/", () => {
  const host = join(repo, "examples", "tasks");
  const ready = existsSync(join(host, "node_modules/react"));
  test.skipIf(!ready)(
    "the animation and its still frame land in public/assets, vouched for by length, and the page's chunk carries both",
    async () => {
      const dir = mkdtempSync(join(host, "borgo-images-animated-"));
      const cwd = process.cwd();
      try {
        const files: Record<string, string | Uint8Array> = {
          "index.html": readFileSync(join(repo, "packages/create-borgo/templates/base/index.html"), "utf8"),
          "style.scss": "body { color: rebeccapurple; }\n",
          "images.ts": 'import { defineImages } from "borgo-framework";\nexport const images = defineImages({ widths: [64, 512] });\n',
          "images/spin.gif": await moving("gif", 120, 60),
          "pages/index.tsx": 'import { Image } from "borgo-framework";\nimport spin from "@/images/spin.gif";\nexport default () => <Image src={spin} alt="" />;\n',
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] }, jsx: "react-jsx" } }),
        };
        mkdirSync(join(dir, "public"), { recursive: true });
        for (const [rel, body] of Object.entries(files)) {
          mkdirSync(join(dir, rel, ".."), { recursive: true });
          writeFileSync(join(dir, rel), body);
        }
        process.chdir(dir);
        await buildAssets(false);
        const record = readBuildImages()!["images/spin.gif"]!;
        expect(record.sources.map((s) => s.type)).toEqual(["image/webp", "image/gif"]);
        expect(record.still!.map((s) => s.type)).toEqual(["image/avif", "image/webp", "image/png"]);
        const outputs = readBuildOutputs();
        for (const source of [...record.sources, ...record.still!]) {
          for (const [url] of source.candidates) {
            const name = url.slice("/assets/".length);
            expect(outputs.sizes.get(name), name).toBe(statSync(join(dir, "public", "assets", name)).size);
          }
        }
        const js = [...new Bun.Glob("public/assets/*.js").scanSync(dir)].map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
        expect(js).toContain(record.src);
        expect(js).toContain(record.still![0]!.candidates[0]![0]);
        expect(buildLeftUnfinished()).toBe(false);
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
