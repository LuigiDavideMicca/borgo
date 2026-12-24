// the image encoder of an app without sharp: bun's own, which writes webp, jpeg
// and png. It has no avif outside macOS and Windows, so it makes none anywhere:
// a build answers the same files on every machine.
import type { Encoder, Sharp, SharpMeta } from "./images-build";

type Format = "webp" | "jpeg" | "png";
type Asked = { quality?: number; compressionLevel?: number };

const ascii = (b: Uint8Array, at: number, text: string) => [...text].every((ch, i) => b[at + i] === ch.charCodeAt(0));

// what Bun.Image's metadata leaves out, read from the header: whether the
// image can be transparent, whether it moves, and the exif orientation of a
// png or a webp, which bun applies to a jpeg alone
export function headerFacts(b: Uint8Array): { hasAlpha: boolean; moves: boolean; orientation: number } {
  const facts = { hasAlpha: false, moves: false, orientation: 1 };
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] === 0x89 && ascii(b, 1, "PNG")) {
    // colour types 4 and 6 carry alpha; the others may name a transparent colour in tRNS
    facts.hasAlpha = b[25] === 4 || b[25] === 6;
    for (let at = 8; at + 8 <= b.length; at += 12 + view.getUint32(at)) {
      if (ascii(b, at + 4, "tRNS")) facts.hasAlpha = true;
      if (ascii(b, at + 4, "eXIf")) facts.orientation = exifOrientation(b.subarray(at + 8, at + 8 + view.getUint32(at)));
    }
  }
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) {
    if (ascii(b, 12, "VP8L")) facts.hasAlpha = (b[24]! & 0x10) !== 0;
    if (ascii(b, 12, "VP8X")) {
      facts.hasAlpha = (b[20]! & 0x10) !== 0;
      facts.moves = (b[20]! & 0x02) !== 0;
      for (let at = 12; at + 8 <= b.length; ) {
        const size = view.getUint32(at + 4, true);
        if (ascii(b, at, "EXIF")) facts.orientation = exifOrientation(b.subarray(at + 8, at + 8 + size));
        at += 8 + size + (size % 2);
      }
    }
  }
  return facts;
}

// tag 0x0112 of the first directory, or 1: a block that is not exif, or is cut, turns nothing
function exifOrientation(b: Uint8Array): number {
  if (ascii(b, 0, "Exif")) b = b.subarray(6);
  const little = ascii(b, 0, "II");
  if (b.length < 8 || (!little && !ascii(b, 0, "MM"))) return 1;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const dir = view.getUint32(4, little);
  if (dir + 2 > b.length) return 1;
  for (let i = 0, at = dir + 2; i < view.getUint16(dir, little) && at + 12 <= b.length; i++, at += 12) {
    if (view.getUint16(at, little) !== 0x0112) continue;
    const value = view.getUint16(at + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

const open: Sharp = (input, options) => {
  // the static codecs, whose bytes are the same on every system
  Bun.Image.backend = "bun";
  // bun counts the pixels itself; the header alone is read without a limit
  const limit = options?.limitInputPixels;
  const image = () => new Bun.Image(input, { maxPixels: typeof limit === "number" ? limit : Number.MAX_SAFE_INTEGER });
  let size: { width?: number; height?: number; fit?: string } = {};
  let format: Format = "webp";
  let asked: Asked = {};
  const as = (f: Format) => (o: object) => {
    format = f;
    asked = o as Asked;
    return pipeline;
  };
  const pipeline: ReturnType<Sharp> = {
    // always asked for: a jpeg is turned by bun, the others in toBuffer
    rotate: () => pipeline,
    resize: (o) => {
      size = o;
      return pipeline;
    },
    avif: () => {
      throw new Error("bun writes no avif");
    },
    // bun's Image cuts nothing and writes no animation: the build refuses both before it asks
    extract: () => {
      throw new Error("bun cuts no image");
    },
    gif: () => {
      throw new Error("bun writes no gif");
    },
    webp: as("webp"),
    jpeg: as("jpeg"),
    png: as("png"),
    // width and height are those of the image as it is seen, so no orientation is said
    metadata: async (): Promise<SharpMeta> => {
      const { width, height, format } = await image().metadata();
      const { hasAlpha, moves, orientation } = headerFacts(input);
      const [w, h] = orientation >= 5 ? [height, width] : [width, height];
      return { width: w, height: h, format, hasAlpha: hasAlpha || format === "gif", pages: moves ? 2 : 1 };
    },
    toBuffer: async () => {
      let img = image();
      // bun turns, then mirrors, then resizes, in whatever order it is asked
      const { orientation } = headerFacts(input);
      const turn = { 3: 180, 5: 90, 6: 90, 7: 90, 8: 270 }[orientation];
      if (turn) img = img.rotate(turn);
      if (orientation === 2 || orientation === 5) img = img.flop();
      if (orientation === 4 || orientation === 7) img = img.flip();
      if (size.width) {
        let height = size.height;
        if (!height) {
          // bun 1.5.0 cuts the height it works out instead of rounding it: 20 x 39 from 30 x 60
          const own = await image().metadata();
          const [w, h] = orientation >= 5 ? [own.height, own.width] : [own.width, own.height];
          height = Math.max(1, Math.round((size.width * h) / w));
        }
        img = img.resize(size.width, height, { fit: "fill" });
      }
      if (format === "webp") return img.webp({ quality: asked.quality }).bytes();
      if (format === "jpeg") return img.jpeg({ quality: asked.quality, progressive: true }).bytes();
      return img.png({ compressionLevel: asked.compressionLevel }).bytes();
    },
  };
  return pipeline;
};

export const bunEncoder = (): Encoder => ({ sharp: open, version: `bun ${Bun.version}`, avif: false, whole: true });
