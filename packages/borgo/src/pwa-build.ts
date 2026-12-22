// pwa.ts at build: what it names is looked for - the routes, the icons and
// their sizes - and the manifest, the head's tags and an iPhone's pictures
// are made from it. An app without the file runs none of this.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAppModule } from "./app-module";
import { c, g } from "./colors";
import { contentHash } from "./fonts-build";
import type { I18n } from "./i18n";
import { detectedAddress } from "./i18n-server";
import { loadEncoder, NoEncoder } from "./images-build";
import type { LocalizedRoute } from "./localized";
import { definePwa, pwaScript, type PwaConfig } from "./pwa-app";
import type { TrailingSlash } from "./redirects";
import { matchRoute } from "./router";
import { escapeHtml } from "./util";

export const MANIFEST_PATH = "/manifest.webmanifest";

// head: what goes before </head>. files: the pictures, for public/assets
export type PwaPlan = { manifest: string; head: string; files: { name: string; bytes: Uint8Array }[] };

export async function readPwa(dir = process.cwd()): Promise<PwaConfig | null> {
  // a module an app already had under this name is its own, and is not run
  try {
    if (!readFileSync(join(dir, "pwa.ts"), "utf8").includes("definePwa")) return null;
  } catch {
    return null;
  }
  const read = await readAppModule(dir, "pwa.ts", "m.pwa ?? null");
  if (!read) return null;
  if (!read.value || typeof read.value !== "object" || Array.isArray(read.value)) {
    throw new Error('pwa.ts must export const pwa = definePwa({ ... }) from "borgo-framework"');
  }
  // again here: definePwa is what refuses a wrong option, and an object built by hand skipped it
  return definePwa(read.value as PwaConfig);
}

type AppRoutes = { routes: readonly LocalizedRoute[]; i18n: I18n | null; trailingSlash: TrailingSlash | null };

// The addresses the browser keeps after the install, asked of the router: a
// page renamed since is a dead shortcut on somebody's taskbar
export function refuseDeadAddresses(pwa: PwaConfig, app: AppRoutes): void {
  const named: [string, string][] = [
    ["start", pwa.start ?? "/"],
    ...(pwa.shortcuts ?? []).map((s): [string, string] => [`the shortcut ${JSON.stringify(s.name)}`, s.url]),
    ...(pwa.share ? [["share", pwa.share] as [string, string]] : []),
    ...Object.entries(pwa.desk?.protocols ?? {}).map(([p, url]): [string, string] => [`desk.protocols[${JSON.stringify(p)}]`, url]),
  ];
  const answered = (path: string) => {
    if (matchRoute(path, [...app.routes])) return true;
    // i18n.ts's detect sends an address with no language in it to the visitor's
    return Boolean(app.i18n && detectedAddress(app.i18n, app.routes, path, app.i18n.defaultLanguage, app.trailingSlash));
  };
  for (const [what, url] of named) {
    const { pathname } = new URL(url, "http://borgo.invalid");
    if (!answered(pathname)) throw new Error(`pwa.ts: ${what} opens ${url}, and no page of pages/ answers ${pathname} - name the page as it is now, or href() so that tsc says it first`);
  }
}

type Icon = { width: number; height: number; alpha: boolean; svg: boolean };

// the size a PNG says in its first bytes; an SVG has whichever is asked
export function iconSize(bytes: Uint8Array, path: string): Icon | null {
  if (/\.svg$/i.test(path)) {
    return /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4096))) ? { width: 0, height: 0, alpha: true, svg: true } : null;
  }
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || !signature.every((b, i) => bytes[i] === b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const colorType = bytes[25]!;
  return { width: view.getUint32(16), height: view.getUint32(20), alpha: colorType === 4 || colorType === 6, svg: false };
}

const typeOf = (path: string) => (/\.svg$/i.test(path) ? "image/svg+xml" : "image/png");

// The screens of the iPhones iOS 16.4 and later runs on - the first with a
// manifest's id and push - in points, and the pixels in each. An iPhone takes
// the one picture that is its screen to the pixel, and none is a white page.
// Not an iPad's: three sizes of window each, and two ways up
export const SCREENS: readonly [number, number, number][] = [
  [440, 956, 3], // 16 Pro Max, 17 Pro Max
  [420, 912, 3], // Air
  [402, 874, 3], // 16 Pro, 17, 17 Pro
  [430, 932, 3], // 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
  [393, 852, 3], // 14 Pro, 15, 15 Pro, 16
  [428, 926, 3], // 12 Pro Max, 13 Pro Max, 14 Plus
  [390, 844, 3], // 12, 13, 14, 16e
  [375, 812, 3], // X, XS, 11 Pro, 12 mini, 13 mini
  [414, 896, 3], // XS Max, 11 Pro Max
  [414, 896, 2], // XR, 11
  [375, 667, 2], // 8, SE
];
const TOUCH_ICON = 180;
// raised when the pictures are drawn another way: the cache key carries it
const DRAWN = 1;

type Painter = {
  resize(o: object): Painter;
  flatten(o: object): Painter;
  composite(o: object[]): Painter;
  png(o: object): Painter;
  toBuffer(): Promise<Uint8Array>;
};
type Paint = (input: unknown, options?: object) => Painter;

// a picture made once per input: eleven screens take a second or two
async function kept(dir: string, key: string, make: () => Promise<Uint8Array>): Promise<Uint8Array> {
  const path = join(dir, `${key}.png`);
  try {
    const bytes = new Uint8Array(readFileSync(path));
    if (iconSize(bytes, path)) return bytes;
  } catch {}
  const bytes = new Uint8Array(await make());
  try {
    mkdirSync(dir, { recursive: true });
    // whole or not there: a build killed here must not leave half a picture to be found
    writeFileSync(`${path}.tmp`, bytes);
    renameSync(`${path}.tmp`, path);
  } catch {}
  return bytes;
}

export function manifestOf(pwa: PwaConfig, sizeOf: (path: string) => Icon): string {
  const icon = (src: string, purpose?: string) => {
    const size = sizeOf(src);
    return { src, sizes: size.svg ? "any" : `${size.width}x${size.height}`, type: typeOf(src), ...(purpose ? { purpose } : {}) };
  };
  const start = pwa.start ?? "/";
  const { desk, phone } = pwa;
  const protocols = Object.entries(desk?.protocols ?? {});
  return (
    JSON.stringify(
      {
        id: pwa.id ?? start,
        name: pwa.name,
        ...(pwa.shortName ? { short_name: pwa.shortName } : {}),
        ...(pwa.description ? { description: pwa.description } : {}),
        ...(pwa.lang ? { lang: pwa.lang } : {}),
        start_url: start,
        scope: "/",
        display: "standalone",
        ...(desk?.titleBar ? { display_override: ["window-controls-overlay", "standalone"] } : {}),
        launch_handler: { client_mode: [desk?.launch ?? "focus-existing", "auto"] },
        ...(phone?.orientation ? { orientation: phone.orientation } : {}),
        background_color: pwa.background,
        // one colour is all a manifest holds: the two of a scheme are in the head
        theme_color: typeof pwa.themeColor === "string" ? pwa.themeColor : pwa.themeColor.light,
        ...(pwa.categories?.length ? { categories: pwa.categories } : {}),
        icons: [...pwa.icons.map((src) => icon(src, "any")), ...(pwa.maskable ? [icon(pwa.maskable, "maskable")] : [])],
        ...(pwa.shortcuts?.length
          ? {
              shortcuts: pwa.shortcuts.map((s) => ({
                name: s.name,
                ...(s.shortName ? { short_name: s.shortName } : {}),
                ...(s.description ? { description: s.description } : {}),
                url: s.url,
                ...(s.icon ? { icons: [icon(s.icon)] } : {}),
              })),
            }
          : {}),
        ...(pwa.share ? { share_target: { action: pwa.share, method: "GET", enctype: "application/x-www-form-urlencoded", params: { title: "title", text: "text", url: "url" } } } : {}),
        ...(protocols.length ? { protocol_handlers: protocols.map(([protocol, url]) => ({ protocol, url: `${url}${url.includes("?") ? "&" : "?"}link=%s` })) } : {}),
        ...pwa.manifest,
      },
      null,
      2,
    ) + "\n"
  );
}

// The room the window's buttons and a phone's edges take, as lengths a
// stylesheet can add up: 0 wherever there is none - a tab, a desk, a window
// whose title bar is its own - so a page is laid out once
export function pwaCss(pwa: PwaConfig): string {
  const sides = ["top", "right", "bottom", "left"].map((side) => `--safe-${side}:env(safe-area-inset-${side},0px)`).join(";");
  if (!pwa.desk?.titleBar) return `:root{${sides}}`;
  return (
    `:root{${sides};--titlebar:0px;--titlebar-left:0px;--titlebar-width:100%}` +
    `@media (display-mode:window-controls-overlay){:root{--titlebar:env(titlebar-area-height,0px);--titlebar-left:env(titlebar-area-x,0px);--titlebar-width:env(titlebar-area-width,100%)}}`
  );
}

// index.html: the app's own document. The manifest's link is borgo's alone;
// any other tag the app wrote is kept, and borgo writes no second one
const hasTag = (shell: string, attribute: "name" | "rel", value: string) =>
  new RegExp(`<(?:meta|link)\\b[^>]*\\s${attribute}\\s*=\\s*["']?${value}["'\\s/>]`, "i").test(shell.replace(/<!--[\s\S]*?(?:-->|$)/g, ""));

export function pwaHead(pwa: PwaConfig, shell: string, made: { touchIcon: string | null; splash: { href: string; screen: readonly [number, number, number] }[] }, themed: boolean): string {
  const tags: string[] = [];
  const meta = (name: string, content: string) => {
    if (!hasTag(shell, "name", name)) tags.push(`<meta name="${name}" content="${escapeHtml(content)}">`);
  };
  tags.push(`<link rel="manifest" href="${MANIFEST_PATH}">`);
  const color = pwa.themeColor;
  const ownColor = hasTag(shell, "name", "theme-color");
  if (typeof color === "string") meta("theme-color", color);
  else if (!ownColor) for (const scheme of ["light", "dark"] as const) tags.push(`<meta name="theme-color" media="(prefers-color-scheme: ${scheme})" content="${color[scheme]}">`);
  if (made.touchIcon && !hasTag(shell, "rel", "apple-touch-icon")) tags.push(`<link rel="apple-touch-icon" href="${escapeHtml(made.touchIcon)}">`);
  // the manifest says standalone already; the pictures of the first screen are
  // from before it, and are shown to a page that says it their way
  meta("mobile-web-app-capable", "yes");
  meta("apple-mobile-web-app-capable", "yes");
  meta("apple-mobile-web-app-title", pwa.shortName ?? pwa.name);
  if (pwa.phone?.statusBar) meta("apple-mobile-web-app-status-bar-style", pwa.phone.statusBar);
  if (!hasTag(shell, "rel", "apple-touch-startup-image")) {
    for (const { href, screen: [w, h, ratio] } of made.splash) {
      tags.push(`<link rel="apple-touch-startup-image" media="(device-width:${w}px) and (device-height:${h}px) and (-webkit-device-pixel-ratio:${ratio}) and (orientation:portrait)" href="${href}">`);
    }
  }
  tags.push(`<style>${pwaCss(pwa)}</style>`);
  tags.push(`<script>${pwaScript(themed && typeof color !== "string" && !ownColor ? color : null)}</script>`);
  return tags.join("");
}

export async function planPwa(pwa: PwaConfig, app: AppRoutes & { themed: boolean }, root = process.cwd(), warn: (line: string) => void = console.warn, load = loadEncoder): Promise<PwaPlan> {
  const say = (line: string) => warn(`  ${c.terracotta(g.change)} pwa.ts: ${line}`);
  if (existsSync(join(root, "public", MANIFEST_PATH))) {
    throw new Error(`pwa.ts writes the manifest, and public${MANIFEST_PATH} is one written by hand at the same address - move what it says into pwa.ts and delete it, or leave pwa.ts out`);
  }
  const shell = readFileSync(join(root, "index.html"), "utf8");
  if (hasTag(shell, "rel", "manifest")) throw new Error('pwa.ts writes the link to the manifest in every page: take <link rel="manifest"> out of index.html');
  refuseDeadAddresses(pwa, app);

  const read = new Map<string, { bytes: Uint8Array; size: Icon }>();
  const open = (path: string, at: string) => {
    const held = read.get(path);
    if (held) return held;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(readFileSync(join(root, "public", path)));
    } catch {
      throw new Error(`pwa.ts: ${at} is ${path}, and there is no public${path}`);
    }
    const size = iconSize(bytes, path);
    if (!size) throw new Error(`pwa.ts: ${at} is ${path}, whose bytes are not ${/\.svg$/i.test(path) ? "an SVG" : "a PNG"}`);
    const file = { bytes, size };
    read.set(path, file);
    return file;
  };
  const square = (path: string, at: string, least: number) => {
    const { size } = open(path, at);
    if (size.svg) return;
    if (size.width !== size.height) throw new Error(`pwa.ts: ${at} is ${path}, ${size.width} x ${size.height} - an icon is a square`);
    if (size.width < least) throw new Error(`pwa.ts: ${at} is ${path}, ${size.width} px - it is at least ${least}`);
  };
  const { icons, maskable, phone } = pwa;
  icons.forEach((path, i) => square(path, `icons[${i}]`, 48));
  if (maskable) square(maskable, "maskable", 192);
  (pwa.shortcuts ?? []).forEach((s) => s.icon && square(s.icon, `the icon of ${JSON.stringify(s.name)}`, 96));
  const widths = icons.map((path) => read.get(path)!.size).filter((s) => !s.svg).map((s) => s.width);
  // the two sizes chromium asks for; an svg alone installs there and is no icon on an iphone
  for (const size of [192, 512]) if (!widths.includes(size)) say(`icons has no PNG of ${size} px, which Chrome asks for`);
  if (!maskable) say("no maskable icon: an Android phone shows the icon small, on a white disc");
  if (phone?.icon) {
    const { size } = open(phone.icon, "phone.icon");
    square(phone.icon, "phone.icon", TOUCH_ICON);
    if (size.width !== TOUCH_ICON) say(`phone.icon is ${size.width} px, and an iPhone's is ${TOUCH_ICON}`);
    if (size.alpha) say("phone.icon has an alpha channel: what is transparent in it is black on an iPhone");
  }
  if (phone?.statusBar === "black-translucent" && !/viewport-fit\s*=\s*cover/i.test(shell)) {
    say("phone.statusBar draws the page under the bar, and index.html's viewport has no viewport-fit=cover: --safe-top is 0 without it");
  }

  const cache = join(root, ".borgo", "cache", "pwa");
  const files: PwaPlan["files"] = [];
  const asset = (name: string, bytes: Uint8Array) => {
    const file = `${name}-${contentHash(bytes)}.png`;
    files.push({ name: file, bytes });
    return `/assets/${file}`;
  };
  let touchIcon = phone?.icon ?? null;
  const splash: { href: string; screen: readonly [number, number, number] }[] = [];
  if ((!touchIcon && maskable) || phone?.splash) {
    let encoder: ReturnType<typeof loadEncoder> | null = null;
    try {
      encoder = load(root);
    } catch (error) {
      if (!(error instanceof NoEncoder)) throw error;
      if (phone?.splash) throw new Error("pwa.ts: phone.splash is made into one picture for each iPhone with sharp, which this app does not have - bun add -d sharp");
      say(`an iPhone's icon is made from maskable with sharp, which this app does not have ${g.dot} bun add -d sharp, or name one of ${TOUCH_ICON} px in phone.icon`);
    }
    if (encoder) {
      const paint = encoder.sharp as unknown as Paint;
      const key = (bytes: Uint8Array, ...rest: unknown[]) => `${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 32)}-${contentHash(JSON.stringify([DRAWN, encoder!.version, pwa.background, ...rest]))}`;
      const readable = async (path: string, at: string, make: () => Promise<Uint8Array>) => {
        try {
          return await make();
        } catch (error) {
          throw new Error(`pwa.ts: ${at} is ${path}, which cannot be drawn: ${(error as Error).message}`);
        }
      };
      if (!touchIcon && maskable) {
        const { bytes } = open(maskable, "maskable");
        const made = await readable(maskable, "maskable", () =>
          kept(cache, key(bytes, TOUCH_ICON), () => paint(bytes, { density: 300 }).resize({ width: TOUCH_ICON, height: TOUCH_ICON }).flatten({ background: pwa.background }).png({ compressionLevel: 9 }).toBuffer()),
        );
        touchIcon = asset("apple-touch-icon", made);
      }
      if (phone?.splash) {
        const path = phone.splash;
        const { bytes } = open(path, "phone.splash");
        const made = await Promise.all(
          SCREENS.map(([w, h, ratio]) => {
            const [width, height] = [w * ratio, h * ratio];
            return readable(path, "phone.splash", () =>
              kept(cache, key(bytes, width, height), async () => {
                const box = Math.round(width * 0.36);
                const picture = await paint(bytes, { density: 300 }).resize({ width: box, height: box, fit: "inside" }).png({}).toBuffer();
                return paint({ create: { width, height, channels: 3, background: pwa.background } }).composite([{ input: picture, gravity: "centre" }]).png({ compressionLevel: 9, palette: true }).toBuffer();
              }),
            );
          }),
        );
        made.forEach((picture, i) => splash.push({ href: asset(`splash-${SCREENS[i]![0] * SCREENS[i]![2]}`, picture), screen: SCREENS[i]! }));
      }
    }
  }
  const manifest = manifestOf(pwa, (path) => read.get(path)!.size);
  return { manifest, head: pwaHead(pwa, shell, { touchIcon, splash }, app.themed), files };
}
