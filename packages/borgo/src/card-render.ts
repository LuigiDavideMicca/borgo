// A card drawn: its JSX checked and made plain, its fonts read from the app,
// satori to svg and resvg (wasm) to png. Both are the app's own dependencies,
// loaded from the app's node_modules the first time a card is drawn.
import { createRequire } from "node:module";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fontFormat } from "./font-metrics";
import { fontSourceRefusal } from "./fonts-build";
import type { Font } from "./fonts";
import { CARD_SIZE, type Card, type CardContext } from "./card";

// what one card may hold: past these it is refused, never drawn slowly
export const CARD_LIMITS = {
  elements: 2_000,
  depth: 64,
  // characters of text, all of it: 2,000 of a script the font lacks took ~0.3 s, latin ~30 ms
  text: 2_000,
  imageBytes: 4 * 1024 * 1024,
  imagesBytes: 8 * 1024 * 1024,
  // decoded pixels of one image, and of all of them
  imagePixels: 4096 * 4096,
  imagesPixels: 2 * 4096 * 4096,
};
const MAX_FONT_FILE = 32 * 1024 * 1024;

export class CardRefused extends Error {}

export const RENDERER_MISSING =
  "a page exports a card, and cards are drawn with satori and @resvg/resvg-wasm, which this app does not have - bun add satori @resvg/resvg-wasm";

type Plain = { type: string; props: Record<string, unknown> };
type Child = Plain | string;

const REFUSED_TAGS = new Set(["style", "script", "link", "iframe", "object", "embed", "foreignobject", "meta", "base"]);
const URL_PROPS = new Set(["src", "href", "xlinkHref", "xlink:href", "srcSet", "srcset", "poster"]);
const DATA_URI = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\s]*)$/i;

type Budget = { elements: number; text: number; bytes: number; pixels: number };

export type ImageSource = { publicDir: string };

// the size an image says it decodes to, from its header; null when it is not a png or a jpeg
export function imageDimensions(bytes: Uint8Array): { type: "image/png" | "image/jpeg"; width: number; height: number } | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && v.getUint32(12) === 0x49484452) {
    return { type: "image/png", width: v.getUint32(16), height: v.getUint32(20) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      if (marker === 0xff) {
        at++;
        continue;
      }
      const length = v.getUint16(at + 2);
      // every start-of-frame but the huffman table (c4), jpeg-ls (c8) and arithmetic conditioning (cc)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: "image/jpeg", width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
      }
      if (length < 2) return null;
      at += 2 + length;
    }
  }
  return null;
}

export const isSvg = (bytes: Uint8Array) => {
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^﻿/, "").trimStart();
  // a comment is read as "<!--", then what is not "-->", then "-->": one way
  // to match each, where [\s\S]*? let a run of empty comments be split a
  // thousand ways and a kilobyte took a second
  return /^(<\?xml[^>]*>\s*)?(<!--(?:[^-]|-(?!->))*-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head);
};

function charge(budget: Budget, bytes: number, pixels: number, what: string) {
  if (bytes > CARD_LIMITS.imageBytes) throw new CardRefused(`${what} is ${bytes} bytes, over the ${CARD_LIMITS.imageBytes} an image of a card may be`);
  if (pixels > CARD_LIMITS.imagePixels) throw new CardRefused(`${what} decodes to ${pixels} pixels, over the ${CARD_LIMITS.imagePixels} an image of a card may be`);
  budget.bytes += bytes;
  budget.pixels += pixels;
  if (budget.bytes > CARD_LIMITS.imagesBytes) throw new CardRefused(`the images of the card are over ${CARD_LIMITS.imagesBytes} bytes together`);
  if (budget.pixels > CARD_LIMITS.imagesPixels) throw new CardRefused(`the images of the card decode to over ${CARD_LIMITS.imagesPixels} pixels together`);
}

const dataUri = (type: string, bytes: Uint8Array) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

const WINDOWS_ALIAS = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i;

export function publicPathRefusal(decoded: string): string | null {
  if (!decoded.startsWith("/") || decoded === "/") return "names no file of public/";
  if ([...decoded].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return "has a control character";
  if (decoded.includes(String.fromCharCode(92)) || decoded.includes(":")) return "has a backslash or a colon";
  const segments = decoded.slice(1).split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return "has an empty or a dot segment";
  if (segments.some((s) => s.startsWith("."))) return "names a hidden file or directory";
  // windows reads these as other names: PRIVAT~1 is .private, logo.png. is logo.png
  if (segments.some((s) => /~[0-9]/.test(s) || s.endsWith(".") || s.endsWith(" ") || WINDOWS_ALIAS.test(s))) {
    return "has a segment windows reads as another name";
  }
  if (!/\.(png|jpe?g|svg)$/i.test(decoded)) return "is not a .png, .jpg or .svg file";
  return null;
}

// a file of public/, named as the site serves it: /logo.svg. Never out of it,
// never a hidden file, never through a link
export function publicImage(path: string, publicDir: string): Uint8Array {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path.split(/[?#]/)[0]!);
  } catch {
    throw new CardRefused(`${JSON.stringify(path)} is not a path of public/`);
  }
  const why = publicPathRefusal(decoded);
  if (why) throw new CardRefused(`${JSON.stringify(path)} ${why}`);
  const root = realpathSync(publicDir);
  const full = join(root, ...decoded.slice(1).split("/"));
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new CardRefused(`${JSON.stringify(path)} is not a file of public/`);
  }
  if (real !== full || !real.startsWith(root + sep) || !lstatSync(real).isFile()) {
    throw new CardRefused(`${JSON.stringify(path)} is not a file of public/`);
  }
  const size = lstatSync(real).size;
  if (size > CARD_LIMITS.imageBytes) throw new CardRefused(`${path} is ${size} bytes, over the ${CARD_LIMITS.imageBytes} an image of a card may be`);
  return new Uint8Array(readFileSync(real));
}

// an image a card names, as the data: address satori is handed: a png or a
// jpeg as data:, or a png, jpeg or svg of public/. Nothing is fetched
function imageSource(value: unknown, source: ImageSource, budget: Budget, at: string): string {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return raster(bytes, budget, `${at} (bytes)`);
  }
  if (typeof value !== "string") throw new CardRefused(`${at} is an address, a string`);
  const s = value.trim();
  const data = DATA_URI.exec(s);
  if (data) {
    const bytes = new Uint8Array(Buffer.from(data[2]!.replace(/\s+/g, ""), "base64"));
    const said = data[1]!.toLowerCase();
    const src = raster(bytes, budget, `${at} (a data: ${said})`);
    if (!src.startsWith(`data:${said};`)) throw new CardRefused(`${at} says ${said} and its bytes are not`);
    return src;
  }
  if (s.startsWith("/") && !s.startsWith("//")) {
    const bytes = publicImage(s, source.publicDir);
    if (isSvg(bytes)) {
      charge(budget, bytes.length, 0, s);
      return dataUri("image/svg+xml", bytes);
    }
    return raster(bytes, budget, s);
  }
  throw new CardRefused(
    `${at} ${JSON.stringify(s.slice(0, 80))} is not an image a card draws: a card fetches nothing - name a file of public/, /logo.png, or pass a png or jpeg as data:image/png;base64,...`,
  );
}

function raster(bytes: Uint8Array, budget: Budget, what: string): string {
  const dims = imageDimensions(bytes);
  if (!dims) throw new CardRefused(`${what} is not a png or a jpeg`);
  if (dims.width === 0 || dims.height === 0) throw new CardRefused(`${what} has no pixels`);
  charge(budget, bytes.length, dims.width * dims.height, what);
  return dataUri(dims.type, bytes);
}

// every url( in a string, made a data: address or refused; url(#id) is the svg's own
function withUrls(value: string, source: ImageSource, budget: Budget, at: string): string {
  if (!/url\s*\(/i.test(value)) return value;
  const out = value.replace(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (whole, _q, inner: string) => {
    if (inner.trim().startsWith("#")) return whole;
    return `url(${JSON.stringify(imageSource(inner, source, budget, at))})`;
  });
  // what the pattern did not take whole is not one address, and is not passed on
  if (/url\s*\(\s*(?!"data:image\/|['"]?#)/i.test(out)) throw new CardRefused(`${at} has a url( that is not one address`);
  return out;
}

function plainValue(value: unknown, source: ImageSource, budget: Budget, at: string): unknown {
  if (typeof value === "string") return withUrls(value, source, budget, at);
  if (Array.isArray(value)) return value.map((v, i) => plainValue(v, source, budget, `${at}[${i}]`));
  if (value && typeof value === "object" && !ArrayBuffer.isView(value) && !(value instanceof ArrayBuffer)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = plainValue(v, source, budget, `${at}.${k}`);
    return out;
  }
  return value;
}

const FRAGMENT = Symbol.for("react.fragment");

// The card's JSX as plain { type, props }: components called, fragments
// flattened, every address made data:, and the whole of it counted
export function plainCard(node: unknown, source: ImageSource, budget: Budget = { elements: 0, text: 0, bytes: 0, pixels: 0 }, depth = 0): Child[] {
  if (depth > CARD_LIMITS.depth) throw new CardRefused(`the card is nested deeper than ${CARD_LIMITS.depth} elements`);
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") {
    const text = String(node);
    budget.text += text.length;
    if (budget.text > CARD_LIMITS.text) throw new CardRefused(`the card has over ${CARD_LIMITS.text} characters of text`);
    return [text];
  }
  if (Array.isArray(node)) return node.flatMap((n) => plainCard(n, source, budget, depth + 1));
  if (typeof node !== "object" || !("type" in node) || !("props" in node)) {
    throw new CardRefused(`the card holds ${typeof node === "object" ? "an object" : `a ${typeof node}`} where an element or text goes`);
  }
  const { type, props } = node as { type: unknown; props: Record<string, unknown> | null };
  const given = props ?? {};
  if (type === FRAGMENT) return plainCard(given.children, source, budget, depth + 1);
  if (typeof type === "function") {
    if ((type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) {
      throw new CardRefused(`${(type as { name?: string }).name || "a class component"} is a class: a card draws function components only`);
    }
    return plainCard((type as (p: unknown) => unknown)(given), source, budget, depth + 1);
  }
  if (typeof type !== "string") throw new CardRefused("the card holds an element of a kind it cannot draw - a context, a portal, a lazy component");
  if (REFUSED_TAGS.has(type.toLowerCase())) throw new CardRefused(`<${type}> is not drawn in a card: styles go in style={{ }}, and a card runs and fetches nothing`);
  if (++budget.elements > CARD_LIMITS.elements) throw new CardRefused(`the card has over ${CARD_LIMITS.elements} elements`);
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(given)) {
    if (name === "children" || name === "key" || name === "ref") continue;
    if (name === "dangerouslySetInnerHTML") throw new CardRefused(`<${type}> sets dangerouslySetInnerHTML, which a card does not draw`);
    if (/^on[A-Z]/.test(name) || value === undefined) continue;
    const at = `<${type} ${name}>`;
    if (URL_PROPS.has(name)) {
      if (name === "srcSet" || name === "srcset") throw new CardRefused(`${at}: a card draws one image, src`);
      out[name] = (name === "href" || name === "xlinkHref" || name === "xlink:href") && typeof value === "string" && value.startsWith("#")
        ? value
        : imageSource(value, source, budget, at);
      continue;
    }
    out[name] = plainValue(value, source, budget, at);
  }
  const children = plainCard(given.children, source, budget, depth + 1);
  if (children.length) out.children = children.length === 1 ? children[0] : children;
  return [{ type, props: out }];
}

// --- fonts -------------------------------------------------------------------

type SatoriFont = { key: string; name: string; data: Uint8Array; weight: number; style: "normal" | "italic" };

const fontFiles = new Map<string, Uint8Array>();

// A family's faces as satori is handed them: its card files when it names
// them - static, each at its own weight, so satori picks the one nearest what
// the card asks, as a browser picks among @font-face rules - else its src
// a font file as the build reads one: the file a link leads to, measured,
// a regular file, at most 32 MiB, and the bytes read the size measured. A
// file that is not there is the card's refusal, not the render service's 500
function readCardFont(full: string, what: string): Uint8Array {
  let size: number;
  try {
    const stat = statSync(full);
    if (!stat.isFile()) throw new CardRefused(`${what} is not a file`);
    size = stat.size;
  } catch (error) {
    if (error instanceof CardRefused) throw error;
    const code = (error as { code?: string }).code;
    throw new CardRefused(`${what} ${code === "ENOENT" || code === "ENOTDIR" ? "does not exist" : `cannot be read (${code ?? (error as Error).message})`}`);
  }
  if (size === 0 || size > MAX_FONT_FILE) throw new CardRefused(`${what} is ${size} bytes - a font file is between 1 byte and 32 MiB`);
  const data = new Uint8Array(readFileSync(full));
  // stat and read are two moments: the size checked is the size read
  if (data.length !== size) throw new CardRefused(`${what} changed while it was read`);
  return data;
}

export function cardFonts(fonts: readonly Font[], root: string): SatoriFont[] {
  const out: SatoriFont[] = [];
  for (const font of fonts) {
    const faces: ReadonlyArray<{ path: string; weight?: number | string; style?: "normal" | "italic" }> = font.declaration.card?.length ? font.declaration.card : font.declaration.src;
    for (const s of faces) {
      const why = fontSourceRefusal(s.path);
      if (why) throw new CardRefused(`${font.family}: ${JSON.stringify(s.path)} ${why}`);
      let data = fontFiles.get(s.path);
      if (!data) {
        data = readCardFont(join(root, s.path), `${font.family}: ${s.path}`);
        if (!fontFormat(data)) throw new CardRefused(`${font.family}: ${s.path} is not a font`);
        fontFiles.set(s.path, data);
      }
      // a variable font of src, "100 900", is drawn at its default instance:
      // card files are how a family is drawn at the weight asked
      const weight = Number(String(s.weight ?? 400).trim().split(/\s+/)[0]);
      out.push({ key: s.path, name: font.family, data, weight, style: s.style ?? "normal" });
    }
  }
  return out;
}

// --- the renderer ------------------------------------------------------------

export function rendererPaths(root: string): { satori: string; resvg: string; wasm: string } | null {
  const appRequire = createRequire(join(root, "package.json"));
  try {
    const satori = appRequire.resolve("satori");
    const resvg = appRequire.resolve("@resvg/resvg-wasm");
    return { satori, resvg, wasm: join(dirname(resvg), "index_bg.wasm") };
  } catch {
    return null;
  }
}

// the drawing runs in a worker: the render service stays free for pages
// while a card is drawn, and a card that will not finish is stopped
export const CARD_TIMEOUT_MS = 8_000;
let timeoutMs = CARD_TIMEOUT_MS;
// for tests
export const setCardTimeout = (ms: number) => void (timeoutMs = ms);
let loadDelay = 0;
export const setCardLoadDelay = (ms: number) => void (loadDelay = ms);
type Pending = { resolve: (png: Uint8Array) => void; reject: (error: Error) => void; started: () => void };
// loading satori and the wasm in a fresh worker, before a draw is timed
const LOAD_TIMEOUT_MS = 30_000;
let worker: Worker | null = null;
const pending = new Map<number, Pending>();
let nextJob = 0;

function drawer(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./card-worker.ts", import.meta.url).href);
  w.onmessage = (event: MessageEvent<{ id: number; png?: Uint8Array; error?: string; started?: boolean }>) => {
    const job = pending.get(event.data.id);
    if (!job) return;
    if (event.data.started) return job.started();
    pending.delete(event.data.id);
    if (event.data.png) job.resolve(event.data.png);
    else job.reject(new Error(event.data.error ?? "the drawing failed"));
  };
  w.onerror = (event) => stopDrawer(new Error(`the card worker failed: ${(event as ErrorEvent).message ?? event}`));
  // a worker left alone must not hold the process open
  (w as unknown as { unref(): void }).unref();
  worker = w;
  return w;
}

function stopDrawer(error: Error) {
  worker?.terminate();
  worker = null;
  for (const job of pending.values()) job.reject(error);
  pending.clear();
}

function drawn(job: Record<string, unknown>, transfer: Transferable[]): Promise<Uint8Array> {
  const id = ++nextJob;
  return new Promise<Uint8Array>((resolve, reject) => {
    let timer = setTimeout(() => stopDrawer(new Error(`the card renderer did not load in ${LOAD_TIMEOUT_MS / 1000}s`)), LOAD_TIMEOUT_MS);
    pending.set(id, {
      resolve: (png) => (clearTimeout(timer), resolve(png)),
      reject: (error) => (clearTimeout(timer), reject(error)),
      started: () => {
        clearTimeout(timer);
        timer = setTimeout(() => stopDrawer(new CardRefused(`the card took over ${timeoutMs / 1000}s to draw and was stopped`)), timeoutMs);
      },
    });
    drawer().postMessage({ ...job, id, loadDelay }, transfer);
  });
}

// one card at a time, a few waiting
export const CARD_QUEUE = 16;
let drawing: Promise<unknown> = Promise.resolve();
let waiting = 0;

export class CardBusy extends Error {}

export async function drawCard(
  card: Card,
  props: Record<string, unknown>,
  context: CardContext,
  where: { root: string; publicDir: string },
): Promise<Uint8Array> {
  if (waiting >= CARD_QUEUE) throw new CardBusy(`${waiting} cards are waiting to be drawn`);
  const paths = rendererPaths(where.root);
  if (!paths) throw new Error(RENDERER_MISSING);
  const tree = plainCard(card.render(props, context), { publicDir: where.publicDir });
  if (tree.length !== 1 || typeof tree[0] === "string") throw new CardRefused("render returns one element, the card's frame");
  const size = card.size ?? CARD_SIZE;
  const fonts = cardFonts(card.fonts ?? [], where.root);
  waiting++;
  const turn = drawing.then(async () => {
    try {
      return await drawn({ paths, tree: tree[0], width: size.width, height: size.height, fonts: fonts.map((f) => ({ ...f, data: f.data.slice() })) }, []);
    } catch (error) {
      if (!fonts.length && /font/i.test((error as Error).message)) throw new CardRefused("the card draws text and names no font - fonts: [sans], a family of fonts.ts");
      throw error;
    }
  });
  drawing = turn.catch(() => {});
  try {
    return await turn;
  } finally {
    waiting--;
  }
}
