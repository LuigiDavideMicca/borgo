// Fontsource, read by `borgo font` at development time and never by a build:
// the catalogue from api.fontsource.org, the files and the licence from the
// npm packages as cdn.jsdelivr.net mirrors them.
import { unicodeRanges, type FontStyle } from "./fonts";

export type FontOrigins = { api: string; cdn: string };

export const FONTSOURCE: FontOrigins = { api: "https://api.fontsource.org", cdn: "https://cdn.jsdelivr.net" };

export const LIMITS = {
  catalogue: 16 * 1024 * 1024,
  metadata: 2 * 1024 * 1024,
  font: 8 * 1024 * 1024,
  licence: 256 * 1024,
  total: 64 * 1024 * 1024,
  timeoutMs: 30_000,
};

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}$/;

// BORGO_FONT_SOURCE is the tests' fake source: loopback only, so no setting
// sends a download to a host other than the two above
export function fontOrigins(env: Record<string, string | undefined> = process.env): FontOrigins {
  const override = env.BORGO_FONT_SOURCE;
  if (override === undefined || override === "") return FONTSOURCE;
  if (!LOOPBACK.test(override) || Number(override.slice(override.lastIndexOf(":") + 1)) > 65535) throw new FontSourceError(`BORGO_FONT_SOURCE is ${JSON.stringify(override)} - it can only name a test server on loopback, http://127.0.0.1:<port>`);
  return { api: override, cdn: override };
}

export class FontSourceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const hostOf = (url: string) => new URL(url).host;

const networkHint = (url: string, error: unknown): string => {
  const e = error as { name?: string; code?: string; message?: string };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return `${hostOf(url)} did not answer in ${LIMITS.timeoutMs / 1000}s`;
  const code = e?.code ? ` (${e.code})` : "";
  return (
    `could not reach ${hostOf(url)}${code} - offline? Behind a proxy, set HTTPS_PROXY, which borgo's fetch uses.` +
    ` Or download the files by hand: docs/fonts.md#where-the-files-come-from`
  );
};

// one GET on one of the two origins: no redirect followed, no body past max
export async function fetchLimited(url: string, origins: FontOrigins, max: number, stop?: AbortSignal): Promise<Uint8Array> {
  const parsed = new URL(url);
  if (parsed.origin !== new URL(origins.api).origin && parsed.origin !== new URL(origins.cdn).origin) {
    throw new FontSourceError(`${url} is not on ${hostOf(origins.api)} or ${hostOf(origins.cdn)}`);
  }
  let res: Response;
  try {
    res = await fetch(url, { redirect: "manual", signal: stop ? AbortSignal.any([stop, AbortSignal.timeout(LIMITS.timeoutMs)]) : AbortSignal.timeout(LIMITS.timeoutMs) });
  } catch (error) {
    throw new FontSourceError(networkHint(url, error));
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    const location = (res.headers.get("location") ?? "").replace(/[^ -~]/g, "?").slice(0, 200);
    throw new FontSourceError(`${url} answered with a redirect${location ? ` to ${location}` : ""} - borgo follows none`, res.status);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new FontSourceError(`${url} answered ${res.status}`, res.status);
  }
  const declared = Number(res.headers.get("content-length"));
  if (declared > max) {
    await res.body?.cancel();
    throw new FontSourceError(`${url} is ${declared} bytes, past the ${max} borgo takes for it`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw new FontSourceError(`${url} sent more than the ${max} bytes borgo takes for it`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof FontSourceError) throw error;
    throw new FontSourceError(networkHint(url, error));
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

async function fetchJson(url: string, origins: FontOrigins, max: number): Promise<unknown> {
  const bytes = await fetchLimited(url, origins, max);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new FontSourceError(`${url} did not answer JSON`);
  }
}

export type CatalogueFont = {
  id: string;
  family: string;
  subsets: string[];
  weights: number[];
  styles: FontStyle[];
  defSubset: string;
  variable: boolean;
  category: string;
  license: string;
  // google, or other: a font Google Fonts does not serve
  type: string;
  // the npm version of @fontsource/<id>, absent from the list of all fonts
  version?: string;
  unicodeRange: Record<string, string>;
};

// every name below becomes a part of a URL or of a file name
export const ID = /^[a-z0-9][a-z0-9-]{0,99}$/;
const SUBSET = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERSION = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/;
const PRINTABLE = /^[\x20-\x7e]{1,100}$/;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// a font of the catalogue as it answered, or null: what fails a check is never a name we use
export function readCatalogueFont(value: unknown): CatalogueFont | null {
  if (!isObject(value)) return null;
  const { id, family, subsets, weights, styles, defSubset, variable, category, license, npmVersion, unicodeRange, type } = value;
  if (typeof id !== "string" || !ID.test(id)) return null;
  // printed by search and list: no control character reaches the terminal
  if (typeof family !== "string" || !/^[^\p{Cc}\p{Cf}]{1,100}$/u.test(family)) return null;
  if (!Array.isArray(subsets) || !Array.isArray(weights) || !Array.isArray(styles)) return null;
  const ranges: Record<string, string> = {};
  if (isObject(unicodeRange)) {
    for (const [subset, range] of Object.entries(unicodeRange)) {
      if (SUBSET.test(subset) && typeof range === "string" && unicodeRanges(range)) ranges[subset] = range;
    }
  }
  const font: CatalogueFont = {
    id,
    family,
    subsets: subsets.filter((s): s is string => typeof s === "string" && SUBSET.test(s)),
    weights: weights.filter((w): w is number => Number.isInteger(w) && w >= 1 && w <= 1000).sort((a, b) => a - b),
    styles: styles.filter((s): s is FontStyle => s === "normal" || s === "italic"),
    defSubset: typeof defSubset === "string" && SUBSET.test(defSubset) ? defSubset : "latin",
    variable: variable === true || isObject(variable),
    category: typeof category === "string" && PRINTABLE.test(category) ? category : "other",
    license: typeof license === "string" && PRINTABLE.test(license) ? license : "unknown",
    type: type === "google" ? "google" : "other",
    unicodeRange: ranges,
  };
  if (typeof npmVersion === "string" && VERSION.test(npmVersion)) font.version = npmVersion;
  if (!font.subsets.length || !font.weights.length || !font.styles.length) return null;
  return font;
}

export async function fetchCatalogue(origins: FontOrigins): Promise<CatalogueFont[]> {
  const list = await fetchJson(`${origins.api}/v1/fonts`, origins, LIMITS.catalogue);
  if (!Array.isArray(list)) throw new FontSourceError(`${hostOf(origins.api)} answered a catalogue that is not a list`);
  return list.map(readCatalogueFont).filter((f): f is CatalogueFont => f !== null);
}

export async function fetchFont(id: string, origins: FontOrigins): Promise<CatalogueFont | null> {
  if (!ID.test(id)) return null;
  let value: unknown;
  try {
    value = await fetchJson(`${origins.api}/v1/fonts/${id}`, origins, LIMITS.metadata);
  } catch (error) {
    if (error instanceof FontSourceError && error.status === 404) return null;
    throw error;
  }
  const font = readCatalogueFont(value);
  if (!font || font.id !== id) throw new FontSourceError(`${hostOf(origins.api)} answered for ${id} with something that is not that font`);
  if (!font.version) throw new FontSourceError(`${hostOf(origins.api)} gave no package version for ${id}`);
  return font;
}

// the weight axis of the variable font, or null when it has none
export async function fetchWeightAxis(id: string, origins: FontOrigins): Promise<[number, number] | null> {
  let value: unknown;
  try {
    value = await fetchJson(`${origins.api}/v1/variable/${id}`, origins, LIMITS.metadata);
  } catch (error) {
    if (error instanceof FontSourceError && error.status === 404) return null;
    throw error;
  }
  const wght = isObject(value) && isObject(value.axes) && isObject(value.axes.wght) ? value.axes.wght : null;
  if (!wght) return null;
  const digits = (v: unknown) => (typeof v === "string" && /^[1-9][0-9]{0,3}$/.test(v) ? Number(v) : typeof v === "number" ? v : NaN);
  const min = digits(wght.min);
  const max = digits(wght.max);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 1000 || min > max) return null;
  return [min, max];
}

export const packageOf = (id: string, variable: boolean) => `@fontsource${variable ? "-variable" : ""}/${id}`;

export async function fetchPackageVersion(pkg: string, origins: FontOrigins): Promise<string> {
  const value = await fetchJson(`${origins.cdn}/npm/${pkg}@latest/package.json`, origins, LIMITS.metadata);
  const version = isObject(value) ? value.version : undefined;
  if (typeof version !== "string" || !VERSION.test(version)) throw new FontSourceError(`${pkg} has no version borgo can read`);
  return version;
}

export const fileUrl = (origins: FontOrigins, pkg: string, version: string, file: string) => `${origins.cdn}/npm/${pkg}@${version}/files/${file}`;

export const licenceUrl = (origins: FontOrigins, pkg: string, version: string) => `${origins.cdn}/npm/${pkg}@${version}/LICENSE`;

// the licence as text: utf-8, no control character but line breaks and tabs
export function readLicence(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
  return text;
}
