// The csrf token as a page carries it: masked, a different string in every
// response, so that the bytes of a document never repeat the secret.
//
// Why. A page is gzip-compressed, and a page may reflect what its address
// asked for (`/login?next=...`). Then the size of the compressed response
// says how much of the reflected text matched something else in the page,
// and an attacker who can watch the encrypted traffic and make the victim's
// browser ask for many addresses learns the token one character at a time
// (BREACH). The secret is only learnable if it is the same bytes in every
// response: XOR it with a fresh random pad each time, send the pad beside
// it, and every response holds a different string that unmasks to the same
// token - what Rails and Django do. The cookie itself is not in the body,
// and headers are not compressed with it.
//
// The form: "m" + hex(pad) + hex(pad XOR token), over the UTF-8 bytes of the
// token. A token borgo mints is 32 hex characters and never begins with "m",
// and the check compares both readings anyway - the token as given, and the
// token unmasked - so a client that echoes the cookie as it is (apiFetch,
// a field rendered in the browser, a page rendered before 1.4.3 and still
// open in a tab) passes as it always did. Masking is for what a server
// writes into a document; what a script reads from document.cookie and
// sends never passes through a compressed response.
//
// Shared by both sides: the browser needs no part of it, but CsrfField runs
// in both, and the same module must load in each - crypto.getRandomValues
// and TextEncoder are in Bun and in every browser.

const MASK_PREFIX = "m";

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function fromHex(text: string): Uint8Array | null {
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) return null;
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The token masked with a fresh pad: a different string on every call. "" stays "". */
export function maskCsrfToken(token: string): string {
  if (!token) return "";
  const bytes = new TextEncoder().encode(token);
  const pad = crypto.getRandomValues(new Uint8Array(bytes.length));
  const masked = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) masked[i] = bytes[i]! ^ pad[i]!;
  return MASK_PREFIX + hex(pad) + hex(masked);
}

/**
 * The token a masked value stands for, or null when the value is not one -
 * the caller then compares the value as given. Never throws: what a client
 * sends is anything.
 */
export function unmaskCsrfToken(given: string): string | null {
  if (!given.startsWith(MASK_PREFIX)) return null;
  const both = given.slice(MASK_PREFIX.length);
  if (both.length === 0 || both.length % 4 !== 0) return null;
  const pad = fromHex(both.slice(0, both.length / 2));
  const masked = fromHex(both.slice(both.length / 2));
  if (!pad || !masked) return null;
  const bytes = new Uint8Array(pad.length);
  for (let i = 0; i < pad.length; i++) bytes[i] = pad[i]! ^ masked[i]!;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * A script expression that evaluates to the token, for the one place a
 * server writes the token into a document as a value rather than a field:
 * the cookie set at a streamed document's end. It carries the masked form
 * and unmasks it in the browser. Hex tokens only - what borgo mints - since
 * the unmasking is per byte; anything else is returned as a plain string
 * literal, as it was before masking.
 */
export function maskedTokenScript(token: string): string {
  if (!/^[0-9a-f]+$/i.test(token)) return scriptString(token);
  const masked = maskCsrfToken(token).slice(MASK_PREFIX.length);
  return `((m,h)=>{let s="";for(let i=0;i<h;i+=2)s+=String.fromCharCode(parseInt(m.slice(i,i+2),16)^parseInt(m.slice(h+i,h+i+2),16));return s})(${scriptString(masked)},${masked.length / 2})`;
}

// A string literal that is safe inside an inline <script>: JSON's own
// escaping, plus the characters that end or confuse a script element in HTML
// (<, >, &) and the two line separators older parsers took for line ends.
function scriptString(value: string): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
