// BORGO_ASSET_ORIGIN, where the build's files are read from when a cdn
// serves them: the render service is told at boot, and the browser reads
// the meta tag the shell carries. One answer on both sides, so <Image>
// hydrates with the urls it was rendered with.

export const ASSET_ORIGIN_META = "borgo-asset-origin";

const KEY = Symbol.for("borgo.assetOrigin");
type Holder = { [KEY]?: string };

// the shape the server writes: an origin and nothing else
const ORIGIN = /^https?:\/\/[a-z0-9.:[\]-]+$/;

export function setAssetOrigin(origin: string): void {
  (globalThis as Holder)[KEY] = origin;
}

export function assetOrigin(): string {
  const holder = globalThis as Holder;
  const known = holder[KEY];
  if (typeof known === "string") return known;
  if (typeof document === "undefined") return "";
  const said = document.querySelector(`meta[name="${ASSET_ORIGIN_META}"]`)?.getAttribute("content") ?? "";
  holder[KEY] = ORIGIN.test(said) ? said : "";
  return holder[KEY]!;
}

// a url the build wrote under /assets, under the origin they are served from
export function assetUrl(url: string): string {
  if (!url.startsWith("/assets/")) return url;
  return assetOrigin() + url;
}
