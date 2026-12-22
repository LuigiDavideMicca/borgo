import { afterAll, describe, expect, test } from "bun:test";
import { unmaskCsrfToken } from "../src/csrf-mask";
import { createContext, createElement, Suspense, use, useContext, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { CsrfField, Island } from "../src/index";
import { registerCsrf, registerIslands } from "../src/internal";
import type { PageModule, Route } from "../src/router";
import { createSecurity, prepareShell, renderPage, type RenderPageOptions, type RenderStream } from "../src/util";
// server.ts resolves react from the app's directory at module scope, so it
// is imported from one that can (local-path.test.ts does the same), and the
// cwd is put back at once: it is process-wide, and left here it moved every
// file that ran after this one in the same `bun test` - on linux, where the
// files run in directory order, body-limit.test.ts then read
// packages/borgo/packages/borgo/src and failed
const cwd = process.cwd();
process.chdir(join(import.meta.dir, ".."));
const { pageStream, redactLocalPaths } = await import("../src/server");
process.chdir(cwd);

// A render with nothing pending leaves as one body, gzipped by Bun.gzipSync
// for a gzip client, instead of through three stream layers and a node:zlib
// stream. What may not move: the bytes (the stream's, exactly), the headers
// (the stream's, and a length), and a page with a boundary still pending,
// which streams as before.

const SHELL =
  "<!doctype html><html><head><title>Shell</title>" +
  '<link rel="stylesheet" href="/assets/app.css"></head>' +
  '<body><div id="root"><!--app--></div><!--props-->' +
  '<script type="module" src="/assets/client.js"></script></body></html>';

const ROOT = process.platform === "win32" ? "C:\\srv\\app" : "/srv/app";
const needles = process.platform === "win32" ? [ROOT, ROOT.replaceAll("\\", "/"), "file:///C:/srv/app"] : ["file:///srv/app"];
// what of the root a page can leak and have redacted: on linux the bare path
// is no needle, by the limit local-path.test.ts declares, only its file url
const LEAK = process.platform === "win32" ? ROOT : `file://${ROOT}`;

const Toggle = () => createElement("button", null, "theme");
registerCsrf({ createElement, createContext, useContext });
registerIslands({ Toggle }, createElement);
afterAll(() => {
  registerCsrf(null);
  registerIslands(null as never, createElement);
});

const route = (module: Partial<PageModule> = {}): Route => ({
  pattern: "/x",
  file: "x.tsx",
  module: { default: () => null, ...module } as PageModule,
  layouts: [],
});

// the same render twice: as server.ts wires it, and with allReady hidden,
// which is the stream every document took before
const options = (tree: () => ReactNode, streamed: boolean, nonce = true): RenderPageOptions => {
  let n = 0;
  return {
    dev: false,
    shell: prepareShell(SHELL, false),
    security: createSecurity(false, nonce ? {} : { csp: "default-src 'self'" }),
    csrfCookieAttrs: "Path=/; SameSite=Lax",
    runLoader: async () => ({ greeting: "hi", where: `${ROOT}/data.json` }),
    compose: () => tree(),
    renderToStream: async (element, init) => {
      const stream = pageStream(await renderToReadableStream(element, init), needles);
      if (!streamed) return stream;
      // the iteration alone: what renderPage saw before 1.4
      const bare: RenderStream = { [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator]() };
      return bare;
    },
    redactText: (text) => text,
    randomToken: () => `t${n++}`,
    onError: () => {},
  };
};

const request = (encoding?: string, cookie?: string) =>
  new Request("http://app.test/x", {
    headers: { ...(encoding ? { "accept-encoding": encoding } : {}), ...(cookie ? { cookie } : {}) },
  });

const decoded = async (res: Response) => {
  const raw = Buffer.from(await res.arrayBuffer());
  return res.headers.get("Content-Encoding") === "gzip" ? gunzipSync(raw).toString() : raw.toString();
};

const headersOf = (res: Response) => {
  const out: string[] = [];
  res.headers.forEach((value, key) => {
    if (key !== "content-length") out.push(`${key}: ${value}`);
  });
  return out.sort();
};

const pages: Record<string, () => ReactNode> = {
  "a plain page": () => createElement("main", null, createElement("h1", null, "hello"), createElement("p", null, "a".repeat(3000))),
  "a page carrying the machine's path": () => createElement("main", null, `see ${LEAK}/pages/x.tsx and ${LEAK}lication and ${LEAK}`),
  "a page with a csrf field and an island": () =>
    createElement("form", null, createElement(CsrfField), createElement(Island, { name: "Toggle" } as never)),
};

describe("a complete document is one body", () => {
  for (const [name, tree] of Object.entries(pages)) {
    for (const encoding of [undefined, "gzip"]) {
      for (const zeroJs of [false, true]) {
        test(`${name}, ${encoding ?? "identity"}${zeroJs ? ", hydrate = false" : ""}: the stream's bytes and headers, with a length`, async () => {
          const r = route(zeroJs ? { hydrate: false } : {});
          const whole = await renderPage(request(encoding), r, {}, 200, options(tree, false));
          const streamed = await renderPage(request(encoding), r, {}, 200, options(tree, true));
          expect(whole.headers.get("Content-Length")).not.toBeNull();
          expect(streamed.headers.get("Content-Length")).toBeNull();
          expect(headersOf(whole)).toEqual(headersOf(streamed));
          const wire = Buffer.from(await whole.clone().arrayBuffer());
          expect(Number(whole.headers.get("Content-Length"))).toBe(wire.byteLength);
          // the csrf field is masked afresh in every response (BREACH): the
          // two bodies are the same document with a different pad
          const unpadded = async (res: Response) => (await decoded(res)).replace(/value="m[0-9a-f]+"/g, 'value="masked"');
          expect(await unpadded(whole)).toBe(await unpadded(streamed));
        });
      }
    }
  }

  test("the path of this machine is redacted on the whole body as on the stream", async () => {
    const res = await renderPage(request(), route(), {}, 200, options(pages["a page carrying the machine's path"], false));
    const body = await res.text();
    expect(body).toContain("[redacted]/pages/x.tsx");
    // a name that only begins like the root is not the root
    expect(body).toContain(`${LEAK}lication`);
    expect(body).toContain("and [redacted]</main>");
  });

  test("the whole body is one piece for the front to read", async () => {
    const res = await renderPage(request("gzip"), route(), {}, 200, options(pages["a plain page"], false));
    let pieces = 0;
    for await (const _ of res.body as unknown as AsyncIterable<Uint8Array>) pieces++;
    expect(pieces).toBe(1);
  });

  // the islands are known once the body is: a page without a bundle that
  // drew one gets the islands entry, in one body as in the stream, and one
  // that drew none ships no script
  test("an island drawn on a hydrate = false page brings the islands entry, in one body", async () => {
    const r = route({ hydrate: false });
    const drawn = await renderPage(request(), r, {}, 200, options(pages["a page with a csrf field and an island"], false));
    expect(drawn.headers.get("Content-Length")).not.toBeNull();
    expect(await drawn.text()).toContain('src="/assets/islands-client.js"');
    const plain = await renderPage(request(), r, {}, 200, options(pages["a plain page"], false));
    expect(plain.headers.get("Content-Length")).not.toBeNull();
    expect(await plain.text()).not.toContain("<script");
  });

  test("a csrf cookie minted for the field goes in the header, as the stream sent it", async () => {
    const tree = pages["a page with a csrf field and an island"];
    const whole = await renderPage(request(), route(), {}, 200, options(tree, false));
    const streamed = await renderPage(request(), route(), {}, 200, options(tree, true));
    expect(whole.headers.getSetCookie()).toEqual(streamed.headers.getSetCookie());
    expect(whole.headers.getSetCookie().join()).toContain("borgo_csrf=");
  });

  // BREACH: the field holds the token masked, a different string in every
  // response, and never the token itself
  test("the field is the cookie's token masked afresh, never the token", async () => {
    const tree = pages["a page with a csrf field and an island"];
    const held = "deadbeefcafe4444aaaa000011112222";
    const field = async () => {
      const body = await (await renderPage(request(undefined, `borgo_csrf=${held}`), route(), {}, 200, options(tree, false))).text();
      expect(body).not.toContain(held);
      return /name="__borgo_csrf" value="([^"]*)"/.exec(body)?.[1] ?? "";
    };
    const a = await field();
    const b = await field();
    expect(a).not.toBe(b);
    expect(unmaskCsrfToken(a)).toBe(held);
    expect(unmaskCsrfToken(b)).toBe(held);
  });
});

describe("a page with a boundary still pending streams as before", () => {
  test("the shell arrives before the boundary resolves, and the boundary after", async () => {
    for (const encoding of [undefined, "gzip"]) {
      let resolve!: (value: string) => void;
      const late = new Promise<string>((r) => (resolve = r));
      const Late = () => createElement("p", null, use(late));
      const tree = () => createElement("main", null, createElement("h1", null, "first"), createElement(Suspense, { fallback: createElement("i", null, "wait") }, createElement(Late)));
      const res = await renderPage(request(encoding), route(), {}, 200, options(tree, false));
      expect(res.headers.get("Content-Length")).toBeNull();
      const reader = res.body!.getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);
      resolve("arrived");
      const rest: Uint8Array[] = [first.value!];
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        rest.push(next.value);
      }
      const raw = Buffer.concat(rest);
      const html = encoding ? gunzipSync(raw).toString() : raw.toString();
      expect(html).toContain("<i>wait</i>");
      expect(html).toContain("arrived");
    }
  });

  test("a csrf field under a pending boundary still gets the late cookie", async () => {
    let resolve!: () => void;
    const late = new Promise<void>((r) => (resolve = r));
    const Late = () => {
      use(late);
      return createElement(CsrfField);
    };
    const tree = () => createElement("form", null, createElement(Suspense, { fallback: null }, createElement(Late)));
    const res = await renderPage(request(), route(), {}, 200, options(tree, false));
    setTimeout(resolve, 10);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await res.text()).toContain("document.cookie=");
  });
});

// the whole body is searched once per needle where the stream redacts piece
// by piece, holding back what could straddle two pieces: the same output, on
// documents cut into random pieces with the root at every boundary
describe("pageStream: the whole body and the stream agree", () => {
  const cut = (text: string, seed: number): Uint8Array[] => {
    const bytes = Buffer.from(text);
    const parts: Uint8Array[] = [];
    let at = 0;
    let s = seed;
    while (at < bytes.length) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const n = 1 + (s % 9);
      parts.push(bytes.subarray(at, at + n));
      at += n;
    }
    return parts;
  };
  const react = (parts: Uint8Array[]) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(p);
        c.close();
      },
    });
  const fills = ["", "/", "lication", ".", " ", "\"", "x", "%20"];
  test("on 400 documents", async () => {
    for (let i = 0; i < 400; i++) {
      let text = "";
      for (let j = 0; j < 6; j++) text += `${"ab".repeat(i % 5)}${needles[(i + j) % needles.length]}${fills[(i * 7 + j) % fills.length]}`;
      const streamed: Uint8Array[] = [];
      for await (const chunk of redactLocalPaths(react(cut(text, i)) as never, needles)) streamed.push(chunk);
      const whole = await pageStream(react(cut(text, i)), needles).whole!();
      expect(Buffer.from(whole).toString()).toBe(Buffer.concat(streamed).toString());
    }
  });
});

// a module script waits for the document wherever it stands, so an app may
// keep the client's in <head>: hydrated pages work, and the others must be
// spared it there as they are at the end of the body
describe("the client script in the shell's head", () => {
  const IN_HEAD =
    '<!doctype html><html><head><title>Shell</title><script type="module" src="/assets/client.js"></script></head>' +
    '<body><div id="root"><!--app--></div><!--props--></body></html>';
  const render = async (hydrate: boolean, tree: () => ReactNode, streamed: boolean) =>
    decoded(await renderPage(request(), route(hydrate ? {} : { hydrate: false }), {}, 200, { ...options(tree, streamed), shell: prepareShell(IN_HEAD, false) }));
  const plain = () => createElement("h1", null, "hi");
  const island = () => createElement(Island, { name: "Toggle" } as never);

  for (const streamed of [false, true]) {
    test(`a page that ships no javascript ships none, ${streamed ? "streamed" : "in one body"}`, async () => {
      expect(await render(false, plain, streamed)).not.toContain("<script");
    });

    test(`one with an island gets the islands' entry alone, ${streamed ? "streamed" : "in one body"}`, async () => {
      const html = await render(false, island, streamed);
      expect(html).not.toContain('src="/assets/client.js"');
      expect(html.match(/src="\/assets\/islands-client\.js"/g)).toHaveLength(1);
      expect(html.indexOf("islands-client.js")).toBeGreaterThan(html.indexOf('id="root"'));
      expect(html).toEndWith("</body></html>");
    });

    test(`a hydrated page keeps it where it is, ${streamed ? "streamed" : "in one body"}`, async () => {
      const html = await render(true, plain, streamed);
      expect(html.match(/src="\/assets\/client\.js"/g)).toHaveLength(1);
      expect(html.indexOf("/assets/client.js")).toBeLessThan(html.indexOf("</head>"));
    });
  }
});
