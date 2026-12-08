// The raster files a browser and a phone ask of the site, drawn from its two
// svgs. Run by hand when the artwork changes (`bun scripts/site-icons.ts`);
// the files it writes are committed. The card a link unfolds into is drawn by
// the site itself, from site/lib/card.tsx.
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pub = join(import.meta.dir, "..", "site", "public");
const crest = readFileSync(join(pub, "logo.svg"), "utf8");
const small = readFileSync(join(pub, "favicon.svg"), "utf8");
const uri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function shot(html: string, width: number, height: number, name: string, transparent = true) {
  await page.setViewportSize({ width, height });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${html}</body></html>`);
  await page.screenshot({ path: join(pub, name), omitBackground: transparent, clip: { x: 0, y: 0, width, height } });
  console.log(name);
}

const img = (src: string, size: number) => `<img src="${src}" width="${size}" height="${size}" style="display:block">`;

await shot(img(uri(small), 32), 32, 32, "favicon-32.png");
await shot(`<div style="background:#FBF6EC;width:180px;height:180px;display:grid;place-items:center">${img(uri(crest), 156)}</div>`, 180, 180, "apple-touch-icon.png", false);
await shot(img(uri(crest), 192), 192, 192, "icon-192.png");
await shot(img(uri(crest), 512), 512, 512, "icon-512.png");
// a maskable icon is cropped to a circle or a squircle by the phone: the
// crest sits inside the safe zone, on the paper it is printed on
await shot(`<div style="background:#F3E9D7;width:512px;height:512px;display:grid;place-items:center">${img(uri(crest), 360)}</div>`, 512, 512, "icon-maskable.png", false);

await browser.close();
