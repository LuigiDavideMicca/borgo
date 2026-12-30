// What the server of borgo dev --intarsio hands to the process of the second drawing (drawing-process.ts) with a page
// it has sent, and how it is packed. Everything in it is a copy: neither process holds anything of the other's.
import { deserialize, serialize } from "node:v8";
import type { PermissionAnswer } from "./permission-scope";

export type Answered =
  // body: what the page read of it; null where it read nothing, and then nobody may
  | { status: number; statusText: string; headers: [string, string][]; url: string; redirected: boolean; body: string | Uint8Array | null }
  | { name: string; message: string };

export type HandedPage = {
  // "pages/x.tsx", and which of the app's pages it is
  file: string;
  at: number | "404" | "500";
  params: Record<string, unknown>;
  status: number;
  request: { url: string; method: string; headers: [string, string][] };
  // what the loaders gave, and what was added to it
  loaded: unknown;
  extra?: Record<string, unknown>;
  // each call the page made while it was drawn, with its answers in their order, and each question of permission
  calls: Map<string, Answered[]>;
  asked: Map<string, PermissionAnswer>;
  // the places of this page a difference was already said of
  said: string[];
};
export type Drawing = {
  warnings: { name: "error" | "warn"; text: string; place?: string }[];
  difference: { at: string; ours: string; react: string } | null;
  // of the process that drew it, in bytes
  memory: number;
};
// off: it cannot load the app, or its Intarsio refuses this React. ended: this page is not drawn to its end
export type Said = { ready: true } | { off: string } | { ended: string } | { drawn: Drawing };

export const pack = (page: HandedPage): Uint8Array => serialize(page);
export const unpack = (bytes: Uint8Array): HandedPage => deserialize(bytes);

/** Which call it is: what would be sent, whole. null: one whose body cannot be told without reading it. */
export function callOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string | null {
  const from = input instanceof Request ? input : null;
  const body = init?.body;
  if (body != null && typeof body !== "string" && !(body instanceof URLSearchParams)) return null;
  if (from?.body && body == null) return null;
  const headers = [...new Headers(init?.headers ?? from?.headers)].sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([(init?.method ?? from?.method ?? "GET").toUpperCase(), from ? from.url : String(input), headers, body == null ? "" : String(body), init?.redirect ?? from?.redirect ?? "follow"]);
}
/** The same, short, to be shown: no user, password, query or header, which may hold a secret. */
export function callName(input: Parameters<typeof fetch>[0], init?: RequestInit): string {
  const [method, url] = [(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(), input instanceof Request ? input.url : String(input)];
  if (!URL.canParse(url)) return "an address that cannot be read";
  const { protocol, host, pathname } = new URL(url);
  return `${/^[A-Z]{1,10}$/.test(method) ? method : "?"} ${`${protocol}//${host}${pathname}`.slice(0, 120)}`;
}

const MOST = 100_000;
/** Why a value would not be the same in another process; null: it would. Its size is `room`'s to bound, in bytes. */
export function staysHere(value: unknown, room: number): string | null {
  const seen = new Set<object>();
  const todo: [unknown, string][] = [[value, ""]];
  for (let next = todo.pop(); next; next = todo.pop()) {
    const [one, at] = next;
    const refused = (what: string) => `${what}${at ? ` (${at})` : ""}`;
    if (typeof one === "function") return refused("a function");
    if (typeof one === "symbol") return refused("a symbol");
    if (typeof one === "string") room -= one.length * 2;
    if ((room -= 8) < 0) return "more than is handed over";
    if (typeof one !== "object" || one === null || seen.has(one)) continue;
    if (seen.add(one).size > MOST) return "more than is handed over";
    const add = (kid: unknown, name: string) => void todo.push([kid, at.length < 80 ? `${at}${at && "."}${name}` : at]);
    const kind = Object.getPrototypeOf(one);
    if (kind === Array.prototype) (one as unknown[]).forEach((kid, i) => add(kid, String(i)));
    else if (kind === Map.prototype) for (const [key, kid] of one as Map<unknown, unknown>) add(key, "key"), add(kid, "value");
    else if (kind === Set.prototype) for (const kid of one as Set<unknown>) add(kid, "value");
    else if (kind === Uint8Array.prototype || kind === ArrayBuffer.prototype) room -= (one as Uint8Array).byteLength;
    else if (kind === Object.prototype || kind === null) {
      if (Object.getOwnPropertySymbols(one).length) return refused("a symbol");
      for (const key of Object.keys(one)) {
        room -= key.length * 2;
        // (a key may be a name or an address of somebody's)
        add((one as Record<string, unknown>)[key], /^[A-Za-z_$][\w$]{0,30}$/.test(key) ? key : "?");
      }
    } else if (kind !== Date.prototype) return refused(/^[\w$]+$/.test(String(kind.constructor?.name)) ? `a ${kind.constructor.name} object` : "an object of a class");
  }
  return room < 0 ? "more than is handed over" : null;
}
