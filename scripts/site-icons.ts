// The raster files a browser, a phone and a link preview ask of the site, drawn
// from its two svgs and one html card. Run by hand when the artwork changes
// (`bun scripts/site-icons.ts`); the files it writes are committed.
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

// the card a link to the site unfolds into
const serif = `'Iowan Old Style','Palatino Linotype',Palatino,'Book Antiqua',Georgia,serif`;
await shot(
  `<div style="width:1200px;height:630px;box-sizing:border-box;padding:72px 80px;background:linear-gradient(135deg,#FBF6EC 0%,#F3E9D7 60%,#EAD8BA 100%);display:flex;align-items:center;gap:64px;font-family:${serif};color:#2B2420;position:relative;overflow:hidden">
     <div style="position:absolute;right:-120px;bottom:-220px;width:560px;height:560px;border-radius:50%;background:#C06B45;opacity:.10"></div>
     <div style="flex:none;filter:drop-shadow(0 18px 30px rgba(120,70,30,.28))">${img(uri(crest), 300)}</div>
     <div>
       <div style="font:600 22px/1 system-ui,'Segoe UI',sans-serif;letter-spacing:.2em;text-transform:uppercase;color:#A8542F">borgo</div>
       <div style="font-size:74px;line-height:1.06;font-weight:600;letter-spacing:-.015em;margin-top:22px">The React framework you host <em style="color:#A8542F">yourself</em>.</div>
       <div style="font:400 27px/1.4 system-ui,'Segoe UI',sans-serif;color:#5A4D43;margin-top:26px">React pages on Bun. API routes in Go. Typed end to end.</div>
     </div>
   </div>`,
  1200,
  630,
  "og.png",
  false,
);

await browser.close();
