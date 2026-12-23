// the image encoder of an app without sharp: bun's own, which writes webp, jpeg
// and png. It has no avif outside macOS and Windows, so it makes none anywhere:
// a build answers the same files on every machine.
import type { Encoder, Sharp, SharpMeta } from "./images-build";

type Format = "webp" | "jpeg" | "png";
type Asked = { quality?: number; compressionLevel?: number };

const ascii = (b: Uint8Array, at: number, text: string) => [...text].every((ch, i) => b[at + i] === ch.charCodeAt(0));

// what Bun.Image's metadata leaves out, read from the header: whether the
// image can be transparent, and whether it moves
export function headerFacts(b: Uint8Array): { hasAlpha: boolean; moves: boolean } {
  if (b[0] === 0x89 && ascii(b, 1, "PNG")) {
    // colour types 4 and 6 carry alpha; the others may name a transparent colour in tRNS, before the pixels
    if (b[25] === 4 || b[25] === 6) return { hasAlpha: true, moves: false };
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let at = 8; at + 8 <= b.length && !ascii(b, at + 4, "IDAT"); at += 12 + view.getUint32(at)) {
      if (ascii(b, at + 4, "tRNS")) return { hasAlpha: true, moves: false };
    }
  }
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) {
    if (ascii(b, 12, "VP8X")) return { hasAlpha: (b[20]! & 0x10) !== 0, moves: (b[20]! & 0x02) !== 0 };
    if (ascii(b, 12, "VP8L")) return { hasAlpha: (b[24]! & 0x10) !== 0, moves: false };
  }
  return { hasAlpha: false, moves: false };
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
    // the exif orientation is applied by bun unless it is told not to
    rotate: () => pipeline,
    resize: (o) => {
      size = o;
      return pipeline;
    },
    avif: () => {
      throw new Error("bun writes no avif");
    },
    webp: as("webp"),
    jpeg: as("jpeg"),
    png: as("png"),
    // width and height are those of the image as it is seen, so no orientation is said
    metadata: async (): Promise<SharpMeta> => {
      const { width, height, format } = await image().metadata();
      const { hasAlpha, moves } = headerFacts(input);
      return { width, height, format, hasAlpha, pages: moves ? 2 : 1 };
    },
    toBuffer: async () => {
      let img = image();
      if (size.width) {
        let height = size.height;
        if (!height) {
          // bun 1.5.0 cuts the height it works out instead of rounding it: 20 x 39 from 30 x 60
          const own = await image().metadata();
          height = Math.max(1, Math.round((size.width * own.height) / own.width));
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

export const bunEncoder = (): Encoder => ({ sharp: open, version: `bun ${Bun.version}`, avif: false });
