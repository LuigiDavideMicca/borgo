// `borgo font add --url`: one font file fetched once from an address the
// developer names, at development time. Never by a build, never by a server.
// The address is the developer's own, and still not trusted: only https, no
// name and password in it, no host of this machine or of a private network -
// by the address its name resolves to, asked again at every redirect - a few
// redirects at most, a size past which the answer is dropped, and bytes that
// are a font before a byte is written.
//
// The name is resolved once per hop, here, and the socket is opened to the
// address that was checked, with the name sent as the host and - over https
// - as the name the certificate must carry. fetch would resolve the name a
// second time by itself, and a name that answered a public address to the
// check could answer a private one to the connection; it would also hand
// the whole request to a proxy of the environment, which resolves the name
// where no check of ours reaches. So the request is written on a socket of
// node:net or node:tls, which read no HTTP_PROXY, HTTPS_PROXY or ALL_PROXY.
import { lookup as dnsLookup } from "node:dns/promises";
import { connect as connectPlain, isIP, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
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

type Answer = { status: number; headers: Map<string, string>; body: Uint8Array };

class AnswerError extends Error {
  constructor(
    readonly kind: "reach" | "time" | "large" | "cut" | "shape",
    readonly code = "",
  ) {
    super(kind);
  }
}

const MAX_HEAD = 64 * 1024;

const indexOf = (bytes: Uint8Array, needle: number[], from = 0): number => {
  outer: for (let i = from; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};

// the body of an answer sent in chunks; null while its last chunk has not come
function dechunk(raw: Uint8Array, max: number): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let size = 0;
  let at = 0;
  for (;;) {
    const end = indexOf(raw, [13, 10], at);
    if (end < 0) {
      if (raw.length - at > 1024) throw new AnswerError("shape");
      return null;
    }
    const line = new TextDecoder().decode(raw.subarray(at, end)).split(";")[0]!.trim();
    if (!/^[0-9a-fA-F]{1,8}$/.test(line)) throw new AnswerError("shape");
    const length = Number.parseInt(line, 16);
    at = end + 2;
    if (length === 0) break;
    size += length;
    if (size > max) throw new AnswerError("large");
    if (at + length + 2 > raw.length) return null;
    parts.push(raw.subarray(at, at + length));
    at += length + 2;
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// One GET on a socket opened to `address`: the name of `u` is what the server
// is told and what its certificate is held to, and is never resolved again.
// The answer is read to `max` bytes of body and no further.
function pinnedGet(u: URL, address: string, max: number, deadline: AbortSignal, ca?: string): Promise<Answer> {
  const secure = u.protocol === "https:";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const port = u.port ? Number(u.port) : secure ? 443 : 80;
  return new Promise<Answer>((resolve, reject) => {
    let settled = false;
    let socket: Socket;
    const chunks: Uint8Array[] = [];
    let received = 0;
    let head: { status: number; headers: Map<string, string>; bodyAt: number } | null = null;
    const finish = (error: AnswerError | null, answer?: Answer) => {
      if (settled) return;
      settled = true;
      deadline.removeEventListener("abort", onAbort);
      socket?.destroy();
      if (error) reject(error);
      else resolve(answer!);
    };
    const onAbort = () => finish(new AnswerError("time"));
    if (deadline.aborted) return void reject(new AnswerError("time"));
    deadline.addEventListener("abort", onAbort);
    const whole = (): Uint8Array => {
      if (chunks.length !== 1) {
        const all = new Uint8Array(received);
        let offset = 0;
        for (const c of chunks) {
          all.set(c, offset);
          offset += c.length;
        }
        chunks.length = 0;
        chunks.push(all);
      }
      return chunks[0] ?? new Uint8Array();
    };
    // what has come so far, read as far as it goes; `ended` once the server closed
    const read = (ended: boolean) => {
      try {
        if (!head) {
          const all = whole();
          const end = indexOf(all, [13, 10, 13, 10]);
          if (end < 0) {
            if (all.length > MAX_HEAD || ended) throw new AnswerError(ended ? "cut" : "shape");
            return;
          }
          const lines = new TextDecoder("latin1").decode(all.subarray(0, end)).split("\r\n");
          const status = /^HTTP\/1\.[01] ([0-9]{3})(?: |$)/.exec(lines[0] ?? "");
          if (!status) throw new AnswerError("shape");
          const headers = new Map<string, string>();
          for (const line of lines.slice(1)) {
            const colon = line.indexOf(":");
            if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
          }
          head = { status: Number(status[1]), headers, bodyAt: end + 4 };
        }
        const { status, headers, bodyAt } = head;
        const done = (body: Uint8Array) => finish(null, { status, headers, body });
        // a redirect, an error: nothing of the body is wanted
        if (status < 200 || status >= 300) return done(new Uint8Array());
        const declared = headers.get("content-length");
        if (declared !== undefined && !/^[0-9]{1,15}$/.test(declared)) throw new AnswerError("shape");
        const chunked = /(^|,)\s*chunked\s*$/i.test(headers.get("transfer-encoding") ?? "");
        // by its header, before a byte of it is kept
        if (!chunked && declared !== undefined && Number(declared) > max) return done(new Uint8Array());
        const body = received - bodyAt;
        // chunk sizes and their line ends ride with a chunked body: room for them, no more
        if (body > (chunked ? max + (max >> 3) + 4096 : max)) throw new AnswerError("large");
        if (chunked) {
          const out = dechunk(whole().subarray(bodyAt), max);
          if (out) return done(out);
          if (ended) throw new AnswerError("cut");
          return;
        }
        if (declared !== undefined) {
          if (body >= Number(declared)) return done(whole().subarray(bodyAt, bodyAt + Number(declared)));
          if (ended) throw new AnswerError("cut");
          return;
        }
        if (ended) done(whole().subarray(bodyAt));
      } catch (error) {
        finish(error instanceof AnswerError ? error : new AnswerError("shape"));
      }
    };
    const send = () => {
      socket.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nAccept: font/woff2,font/woff,font/ttf,font/otf,*/*;q=0.1\r\n` +
          "Accept-Encoding: identity\r\nUser-Agent: borgo-font-add\r\nConnection: close\r\n\r\n",
      );
    };
    try {
      socket = secure
        ? connectTls({ host: address, port, servername: isIP(host) ? undefined : host, ALPNProtocols: ["http/1.1"], rejectUnauthorized: true, ...(ca ? { ca } : {}) }, send)
        : connectPlain({ host: address, port }, send);
    } catch (error) {
      return void finish(new AnswerError("reach", (error as { code?: string }).code));
    }
    socket.on("data", (chunk: Uint8Array) => {
      chunks.push(chunk);
      received += chunk.length;
      read(false);
    });
    socket.on("end", () => read(true));
    socket.on("close", () => finish(new AnswerError(head ? "cut" : "reach")));
    socket.on("error", (error: { code?: string }) => finish(new AnswerError(head ? "cut" : "reach", error.code)));
  });
}

// a body the server packed though it was asked not to
function unpacked(body: Uint8Array, encoding: string, max: number): Uint8Array {
  const how = encoding.trim().toLowerCase();
  if (how === "" || how === "identity") return body;
  try {
    const options = { maxOutputLength: max + 1 };
    if (how === "gzip" || how === "x-gzip") return new Uint8Array(gunzipSync(body, options));
    if (how === "deflate") return new Uint8Array(inflateSync(body, options));
    if (how === "br") return new Uint8Array(brotliDecompressSync(body, options));
  } catch (error) {
    throw new AnswerError((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "large" : "shape");
  }
  throw new AnswerError("shape");
}

// One font from one address. Every hop is held to the same rules as the
// first: its shape, and every address its host resolves to
export async function fetchFontUrl(
  url: string,
  // ca: certificates to trust besides the system's - a test's own; nothing of the command sets it
  options: { loopback?: boolean; lookup?: Lookup; max?: number; timeoutMs?: number; ca?: string } = {},
): Promise<FetchedFont> {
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
    // to the first of the addresses that were checked - all of them were - and to no other
    let res: Answer;
    let bytes: Uint8Array;
    try {
      res = await pinnedGet(u, addresses[0]!, max, deadline, options.ca);
      bytes = res.status >= 200 && res.status < 300 ? unpacked(res.body, res.headers.get("content-encoding") ?? "", max) : res.body;
    } catch (error) {
      const kind = error instanceof AnswerError ? error.kind : "reach";
      if (kind === "time") throw refusedAnswer(`${u.host} did not send the font in ${(options.timeoutMs ?? LIMITS.timeoutMs) / 1000}s`);
      if (kind === "large") throw refusedAnswer(`${printableUrl(at)} sent more than the ${max} bytes borgo takes for a font`);
      if (kind === "cut") throw refusedAnswer(`${u.host} stopped sending before the font was whole`);
      if (kind === "shape") throw refusedAnswer(`${u.host} answered something that is not an http answer`);
      const code = error instanceof AnswerError ? error.code.replace(/[^A-Z0-9_]/g, "").slice(0, 40) : "";
      throw refusedAnswer(`could not reach ${u.host}${code ? ` (${code})` : ""}`);
    }
    if (res.status >= 300 && res.status < 400) {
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
    if (res.status < 200 || res.status >= 300) throw refusedAnswer(`${printableUrl(at)} answered ${res.status}`);
    const declared = Number(res.headers.get("content-length"));
    if (declared > max) throw refusedAnswer(`${printableUrl(at)} is ${declared} bytes, past the ${max} borgo takes for a font`);
    if (bytes.length > max) throw refusedAnswer(`${printableUrl(at)} sent more than the ${max} bytes borgo takes for a font`);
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
