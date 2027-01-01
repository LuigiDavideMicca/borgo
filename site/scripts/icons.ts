// The icons of the site, made from the two drawings of its mark: public/logo.svg,
// and public/favicon.svg, the same tower and house on a grid of sixteen pixels
// for the sizes where the first one blurs. Run by hand when a drawing changes:
//
//   bun scripts/icons.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const at = (name: string) => join(import.meta.dir, "..", "public", name);
const large = readFileSync(at("logo.svg"), "utf8");
const small = readFileSync(at("favicon.svg"), "utf8");
const png = (svg: string, size: number) => sharp(Buffer.from(svg.replace("<svg ", `<svg width="${size}" height="${size}" `))).png({ compressionLevel: 9 }).toBuffer();

// a phone cuts these to a shape of its own: the ground goes to the edges, and
// the drawing stays inside the part that is always shown
const filled = (scale: number) => {
  const ground = /<rect [^>]*\/>/.exec(large)![0];
  const inside = large.slice(large.indexOf(ground) + ground.length, large.indexOf("</svg>"));
  const [cx, cy] = [32.5, 32];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${ground.replace(/ rx="\d+"/, "")}<g transform="translate(32 32) scale(${scale}) translate(${-cx} ${-cy})">${inside}</g></svg>`;
};

writeFileSync(at("favicon-32.png"), await png(small, 32));
writeFileSync(at("icon-192.png"), await png(large, 192));
writeFileSync(at("icon-512.png"), await png(large, 512));
writeFileSync(at("apple-touch-icon.png"), await png(filled(0.9), 180));
// the safe area of a maskable icon is a circle, four fifths of it across
writeFileSync(at("icon-maskable.png"), await png(filled(0.72), 512));

// favicon.ico: the png of each size, one after the other, behind a table of where each begins
const sizes = await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(small, size) })));
const table = Buffer.alloc(6 + 16 * sizes.length);
table.writeUInt16LE(1, 2);
table.writeUInt16LE(sizes.length, 4);
let offset = table.length;
sizes.forEach(({ size, data }, i) => {
  const row = 6 + 16 * i;
  table.writeUInt8(size, row);
  table.writeUInt8(size, row + 1);
  table.writeUInt16LE(1, row + 4);
  table.writeUInt16LE(32, row + 6);
  table.writeUInt32LE(data.length, row + 8);
  table.writeUInt32LE(offset, row + 12);
  offset += data.length;
});
writeFileSync(at("favicon.ico"), Buffer.concat([table, ...sizes.map((s) => s.data)]));
