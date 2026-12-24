// `borgo font add --url`: one font file fetched once from an address the
// developer names, at development time. Never by a build, never by a server.
// The address is the developer's own, and still not trusted: only https, no
// name and password in it, no host of this machine or of a private network -
// by the address its name resolves to, asked again at every redirect - a few
// redirects at most, a size past which the answer is dropped, and bytes that
// are a font before a byte is written.
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { fontFormat, type FontFormat } from "./font-metrics";
import { FontSourceError, LIMITS } from "./font-source";

export const MAX_URL_REDIRECTS = 3;

const refusedAddress = (message: string) => new FontSourceError(`${message} [BORGO_E4125]`);
const refusedAnswer = (message: string) => new FontSourceError(`${message} [BORGO_E4126]`);

// what is printed of an address: no query, which may hold a token, and nothing a terminal would act on
export function printableUrl(url: string | URL): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`.replace(/[^\x21-\x7e]/g, "?").slice(0, 200);
  } catch {
    return "that address";
  }
}

const v4 = (ip: string): number[] | null => {
  const parts = ip.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^[0-9]{1,3}$/.test(p) || Number(p) > 255)) return null;
  return parts.map(Number);
};

function v4Refusal(a: number[]): string | null {
  const [x, y, z] = a as [number, number, number, number];
  if (x === 0) return "this network (0.0.0.0/8)";
  if (x === 10) return "a private network (10.0.0.0/8)";
  if (x === 100 && y >= 64 && y <= 127) return "a carrier's shared network (100.64.0.0/10)";
  if (x === 127) return "this machine (127.0.0.0/8)";
  if (x === 169 && y === 254) return "a link-local address (169.254.0.0/16), where a cloud keeps its metadata";
  if (x === 172 && y >= 16 && y <= 31) return "a private network (172.16.0.0/12)";
  if (x === 192 && y === 0 && z === 0) return "a protocol assignment (192.0.0.0/24)";
  if (x === 192 && y === 0 && z === 2) return "a documentation network (192.0.2.0/24)";
  if (x === 192 && y === 168) return "a private network (192.168.0.0/16)";
  if (x === 198 && (y === 18 || y === 19)) return "a benchmarking network (198.18.0.0/15)";
  if (x === 198 && y === 51 && z === 100) return "a documentation network (198.51.100.0/24)";
  if (x === 203 && y === 0 && z === 113) return "a documentation network (203.0.113.0/24)";
  if (x >= 224) return "a multicast or reserved address";
  return null;
}

// the sixteen-bit groups of an ipv6 address, whatever way it is written
function v6Groups(ip: string): number[] | null {
  let text = ip.replace(/^\[|\]$/g, "").split("%")[0]!;
  const dotted = /(^|:)([0-9]{1,3}(?:\.[0-9]{1,3}){3})$/.exec(text);
  if (dotted) {
    const a = v4(dotted[2]!);
    if (!a) return null;
    text = `${text.slice(0, text.length - dotted[2]!.length)}${((a[0]! << 8) | a[1]!).toString(16)}:${((a[2]! << 8) | a[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((g) => (/^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const head = parse(halves[0]!);
  const tail = halves.length === 2 ? parse(halves[1]!) : [];
  const groups = halves.length === 2 ? [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g))) return null;
  return groups;
}

// Why an address is not one a font is fetched from, or null for a public one.
// loopback: this machine is allowed, for a server the developer runs on it
export function addressRefusal(ip: string, loopback = false): string | null {
  const four = v4(ip);
  if (four) {
    if (loopback && four[0] === 127) return null;
    return v4Refusal(four);
  }
  const g = v6Groups(ip);
  if (!g) return "not an address";
  const embedded = (hi: number, lo: number) => addressRefusal(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, loopback);
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(8)) return "the unspecified address (::)";
  if (zeros(7) && g[7] === 1) return loopback ? null : "this machine (::1)";
  // an ipv4 address inside an ipv6 one is the ipv4 address
  if (zeros(5) && g[5] === 0xffff) return embedded(g[6]!, g[7]!);
  if (zeros(6)) return embedded(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b) return embedded(g[6]!, g[7]!);
  if (g[0] === 0x2002) return embedded(g[1]!, g[2]!);
  if ((g[0]! & 0xfe00) === 0xfc00) return "a private network (fc00::/7)";
  if ((g[0]! & 0xffc0) === 0xfe80) return "a link-local address (fe80::/10)";
  if ((g[0]! & 0xffc0) === 0xfec0) return "a site-local address (fec0::/10)";
  if ((g[0]! & 0xff00) === 0xff00) return "a multicast address (ff00::/8)";
  if (g[0] === 0x2001 && g[1] === 0x0db8) return "a documentation network (2001:db8::/32)";
  if (g[0] === 0x2001 && g[1] === 0) return "a Teredo address (2001::/32)";
  return null;
}

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

// the shape of the address, before anything is asked of anybody
export function fontUrlRefusal(url: string, loopback = false): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "is not an address: https://example.com/fonts/name.woff2";
  }
  if (u.username || u.password) return "has a name or a password in it, which would be written into the lock file and the terminal - a font is fetched from an address that needs none";
  const local = LOOPBACK_NAMES.has(u.hostname.toLowerCase());
  if (u.protocol === "http:" && !(loopback && local)) return "is plain http: a font is fetched over https, so that what arrives is what the host sent";
  if (u.protocol !== "https:" && u.protocol !== "http:") return `is ${u.protocol.replace(/[^a-z0-9+.:-]/gi, "?").slice(0, 20)} - a font is fetched over https`;
  if (!u.hostname) return "names no host";
  return null;
}

export type Lookup = (host: string) => Promise<string[]>;

const systemLookup: Lookup = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

export type FetchedFont = { bytes: Uint8Array; format: FontFormat; url: string };

// One font from one address. Every hop is held to the same rules as the
// first: its shape, and every address its host resolves to
export async function fetchFontUrl(url: string, options: { loopback?: boolean; lookup?: Lookup; max?: number; timeoutMs?: number } = {}): Promise<FetchedFont> {
  const loopback = options.loopback === true;
  const lookup = options.lookup ?? systemLookup;
  const max = options.max ?? LIMITS.font;
  const deadline = AbortSignal.timeout(options.timeoutMs ?? LIMITS.timeoutMs);
  let at = url;
  for (let hop = 0; ; hop++) {
    const shape = fontUrlRefusal(at, loopback);
    if (shape) throw refusedAddress(`${hop ? `the redirect to ${printableUrl(at)}` : printableUrl(at)} ${shape}`);
    const u = new URL(at);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    let addresses: string[];
    if (isIP(host)) addresses = [host];
    else {
      try {
        addresses = await lookup(host);
      } catch (error) {
        throw refusedAddress(`${u.hostname} does not resolve (${(error as { code?: string }).code ?? "no answer"}) - offline, or a name that is not one`);
      }
      if (!addresses.length) throw refusedAddress(`${u.hostname} resolves to no address`);
    }
    // every address, not the first: a name that answers one public and one private is asked for either
    for (const address of addresses) {
      const why = addressRefusal(address, loopback);
      if (why) {
        throw refusedAddress(
          `${u.hostname} is ${why}${isIP(host) ? "" : ` (${address})`} - a font is downloaded from a public host; ` +
            `copy one of a private network into fonts/ by hand${addressRefusal(address, true) === null ? ", or add --allow-loopback for a server on this machine" : ""}`,
        );
      }
    }
    let res: Response;
    try {
      res = await fetch(at, { redirect: "manual", signal: deadline, credentials: "omit", headers: { accept: "font/woff2,font/woff,font/ttf,font/otf,*/*;q=0.1" } });
    } catch (error) {
      const name = (error as { name?: string }).name;
      if (name === "TimeoutError" || name === "AbortError") throw refusedAnswer(`${u.host} did not send the font in ${(options.timeoutMs ?? LIMITS.timeoutMs) / 1000}s`);
      throw refusedAnswer(`could not reach ${u.host}${(error as { code?: string }).code ? ` (${(error as { code?: string }).code})` : ""}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      const location = res.headers.get("location");
      if (!location) throw refusedAnswer(`${printableUrl(at)} answered ${res.status} with no address to go to`);
      if (hop >= MAX_URL_REDIRECTS) throw refusedAddress(`${printableUrl(url)} leads through more than ${MAX_URL_REDIRECTS} redirects - give the address the font is at`);
      try {
        at = new URL(location, at).href;
      } catch {
        throw refusedAddress(`${printableUrl(at)} redirects to something that is not an address`);
      }
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw refusedAnswer(`${printableUrl(at)} answered ${res.status}`);
    }
    const declared = Number(res.headers.get("content-length"));
    if (declared > max) {
      await res.body?.cancel();
      throw refusedAnswer(`${printableUrl(at)} is ${declared} bytes, past the ${max} borgo takes for a font`);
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
          throw refusedAnswer(`${printableUrl(at)} sent more than the ${max} bytes borgo takes for a font`);
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof FontSourceError) throw error;
      throw refusedAnswer(`${u.host} stopped sending before the font was whole`);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    // by its bytes, whatever the address ends in and whatever type the host says
    const format = fontFormat(bytes);
    if (!format) {
      const text = /^\s*(<|@|\/\*|\{)/.test(new TextDecoder().decode(bytes.subarray(0, 64)));
      throw refusedAnswer(
        `${printableUrl(at)} is not a font: its bytes are no woff2, woff, ttf or otf` +
          (text ? " - it reads as a page or a stylesheet; give the address of the font file itself" : ""),
      );
    }
    return { bytes, format, url: at };
  }
}

export const EXTENSION_OF: Record<FontFormat, string> = { woff2: ".woff2", woff: ".woff", truetype: ".ttf", opentype: ".otf" };
