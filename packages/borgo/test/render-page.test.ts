import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createContext, createElement, Suspense, use, useContext, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { gunzipSync } from "node:zlib";
import { Island } from "../src/index";
import { registerCsrf, registerIslands } from "../src/internal";
import type { PageModule, Route } from "../src/router";
import { serverElement } from "./island-page";
import { originSaid } from "../src/runtime";
import {
  DEV_INLINE_CLIENT,
  ISLANDS_SLOT,
  NONCE_SLOT,
  createSecurity,
  markShellScripts,
  prepareShell,
  renderPage,
  withCookies,
  type RenderPageOptions,
} from "../src/util";

const SHELL =
  "<!doctype html><html><head><title>Shell</title>" +
  '<link rel="stylesheet" href="/assets/app.css"></head>' +
  '<body><div id="root"><!--app--></div><!--props-->' +
  '<script type="module" src="/assets/client.js"></script></body></html>';

const encoder = new TextEncoder();
const chunks = (...parts: string[]): AsyncIterable<Uint8Array> => ({
  async *[Symbol.asyncIterator]() {
    for (const part of parts) yield encoder.encode(part);
  },
});

const route = (module: Partial<PageModule> = {}, extra: Partial<Route> = {}): Route => ({
  pattern: "/x",
  file: "x.tsx",
  module: { default: () => null, ...module } as PageModule,
  layouts: [],
  ...extra,
});

// tokens are deterministic and distinct: the first mint is t0, the next t1
const opts = (over: Partial<RenderPageOptions> = {}, dev = false): RenderPageOptions => {
  let n = 0;
  return {
    dev,
    shell: prepareShell(SHELL, dev),
    security: createSecurity(dev, {}),
    csrfCookieAttrs: "Path=/; SameSite=Lax",
    runLoader: async () => ({}),
    compose: (_route, props) => ({ marker: "composed", props }) as never,
    renderToStream: async () => chunks("<h1>page</h1>"),
    randomToken: () => `t${n++}`,
    onError: () => {},
    ...over,
  };
};

const get = (headers: Record<string, string> = {}) =>
  new Request("http://app.test/x", { headers });

const render = (
  o: RenderPageOptions,
  init: {
    req?: Request;
    route?: Route;
    params?: Record<string, string>;
    status?: number;
    extraProps?: Record<string, unknown>;
    extraCookies?: string[];
  } = {},
) =>
  renderPage(
    init.req ?? get(),
    init.route ?? route(),
    init.params ?? {},
    init.status ?? 200,
    o,
    init.extraProps,
    init.extraCookies ?? [],
  );

// react for real, for what only a real render can tell: an <Island> in the tree
const Toggle = () => createElement("button", null, "theme");
const useRealReact = () => {
  registerCsrf({ createElement, createContext, useContext });
  registerIslands({ Toggle }, createElement);
};
const rendering = (tree: ReactNode): Partial<RenderPageOptions> => ({
  compose: () => tree,
  renderToStream: (element, init) => renderToReadableStream(element, init) as never,
});

describe("renderPage: document assembly", () => {
  test("shell head, rendered chunks, props tail - in that order", async () => {
    const res = await render(opts({ runLoader: async () => ({ greeting: "hi" }) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Vary")).toBe("Accept-Encoding");
    const body = await res.text();
    const root = body.indexOf('<div id="root"><h1>page</h1></div>');
    const props = body.indexOf('window.__PROPS__={"greeting":"hi"}');
    const title = body.indexOf(';window.__BORGO_TITLE__="Shell"</script>');
    expect(root).toBeGreaterThan(-1);
    expect(props).toBeGreaterThan(root);
    expect(title).toBeGreaterThan(props);
    expect(body.startsWith("<!doctype html>")).toBe(true);
    expect(body.endsWith("</body></html>")).toBe(true);
  });

  test("the loader's props reach the component and the wire", async () => {
    let composed: Record<string, unknown> | undefined;
    const res = await render(
      opts({
        runLoader: async (_req, _route, params) => ({ id: params.id, n: 7 }),
        compose: (_route, props) => {
          composed = props;
          return { props } as never;
        },
      }),
      { params: { id: "42" } },
    );
    expect(composed).toEqual({ id: "42", n: 7 });
    expect(await res.text()).toContain('window.__PROPS__={"id":"42","n":7}');
  });

  test("extraProps (actionData) merge over the loader's", async () => {
    const res = await render(opts({ runLoader: async () => ({ a: 1, b: 1 }) }), {
      extraProps: { b: 2 },
    });
    expect(await res.text()).toContain('window.__PROPS__={"a":1,"b":2}');
  });

  test("props that could close the script tag travel escaped", async () => {
    const res = await render(
      opts({ runLoader: async () => ({ x: "</script><script>alert(1)</script>" }) }),
    );
    const body = await res.text();
    expect(body).not.toContain("</script><script>alert(1)");
    // escaping "<" alone is what neutralizes a premature close
    expect(body).toContain('\\u003c/script>\\u003cscript>alert(1)');
  });

  test("the status is the caller's: error pages render with their own", async () => {
    expect((await render(opts(), { status: 404 })).status).toBe(404);
    expect((await render(opts(), { status: 500 })).status).toBe(500);
  });

  test("a loader that yields unserializable props fails before the render starts", async () => {
    let renderCalled = false;
    const o = opts({
      runLoader: async () => ({ big: 1n }) as never,
      renderToStream: async () => {
        renderCalled = true;
        return chunks("never");
      },
    });
    await expect(render(o)).rejects.toThrow();
    await Bun.sleep(1);
    expect(renderCalled).toBe(false);
  });

  test("a rejecting render rejects the page: the caller owns the 500", async () => {
    const o = opts({
      renderToStream: async () => {
        throw new Error("react gave up");
      },
    });
    await expect(render(o)).rejects.toThrow("react gave up");
  });
});

describe("renderPage: loader short-circuits", () => {
  test("a Response from the loader ships as-is, cookies attached", async () => {
    const res = await render(
      opts({
        runLoader: async (_req, _route, _params, onSetCookie) => {
          onSetCookie(["borgo_session=fresh; HttpOnly"]);
          return new Response(null, { status: 302, headers: { Location: "/login" } });
        },
      }),
      { extraCookies: ["from_action=1"] },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/login");
    // action cookies first, then what the loader's api calls collected
    expect(res.headers.getSetCookie()).toEqual(["from_action=1", "borgo_session=fresh; HttpOnly"]);
  });

  test("a short-circuit renders nothing and mints no csrf cookie", async () => {
    let renderCalled = false;
    const res = await render(
      opts({
        runLoader: async () => new Response("guarded", { status: 403 }),
        renderToStream: async () => {
          renderCalled = true;
          return chunks("never");
        },
      }),
    );
    expect(res.status).toBe(403);
    expect(renderCalled).toBe(false);
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

describe("renderPage: csrf token and cookies", () => {
  // the isr contract: a copy that may be served to everyone mints nothing.
  // the field a page renders anyway stays detectable, which is exactly how
  // the cache's residue check refuses to share it
  test("a shared render mints no csrf cookie", async () => {
    const res = await render(opts({ sharedRender: true }));
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  // a fake react: withCsrf's tree is the token's provider around the
  // provider of the function a <CsrfField /> calls when it reads the token
  const fakeReact = () =>
    registerCsrf({
      createElement: ((type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children })) as never,
      createContext: ((value: unknown) => ({ Provider: { ctx: true }, value })) as never,
      useContext: (() => "") as never,
    });
  type Wrapped = { props: { value: string }; children: Array<{ props: { value: () => void } }> };
  const readField = (element: unknown) => (element as Wrapped).children[0].props.value();

  test("a page nobody posts from sets no cookie", async () => {
    fakeReact();
    const res = await render(opts());
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await res.text()).not.toContain("document.cookie");
  });

  test("a page that rendered a field gets the token minted, with the given attributes", async () => {
    fakeReact();
    const res = await render(
      opts({
        renderToStream: async (element) => {
          readField(element);
          return chunks("<h1>page</h1>");
        },
      }),
    );
    expect(res.headers.getSetCookie()).toEqual(["borgo_csrf=t0; Path=/; SameSite=Lax"]);
    expect(await res.text()).not.toContain("document.cookie");
  });

  test("a session without a token gets one: its calls to /api echo it", async () => {
    fakeReact();
    const res = await render(opts(), { req: get({ cookie: "borgo_session=s" }) });
    expect(res.headers.getSetCookie()).toEqual(["borgo_csrf=t0; Path=/; SameSite=Lax"]);
  });

  test("a session that began in this very response gets one too", async () => {
    fakeReact();
    const res = await render(
      opts({
        runLoader: async (_req, _route, _params, onSetCookie) => {
          onSetCookie(["borgo_session=s1; HttpOnly"]);
          return {};
        },
      }),
    );
    expect(res.headers.getSetCookie()).toEqual(["borgo_session=s1; HttpOnly", "borgo_csrf=t0; Path=/; SameSite=Lax"]);
  });

  test("a session that ended in this response is no session", async () => {
    fakeReact();
    const res = await render(
      opts({
        runLoader: async (_req, _route, _params, onSetCookie) => {
          onSetCookie(["borgo_session=; Max-Age=0"]);
          return {};
        },
      }),
    );
    expect(res.headers.getSetCookie()).toEqual(["borgo_session=; Max-Age=0"]);
  });

  test("a field read after the headers left sets the cookie from the document's end", async () => {
    fakeReact();
    const res = await render(
      opts({
        renderToStream: async (element) => ({
          async *[Symbol.asyncIterator]() {
            yield encoder.encode("<h1>shell</h1>");
            // a suspense boundary resolving: its field is rendered now
            readField(element);
            yield encoder.encode("<form></form>");
          },
        }),
      }),
    );
    expect(res.headers.getSetCookie()).toEqual([]);
    const body = await res.text();
    // t0 is the token, t1 the nonce of the page
    // a token that is not hex - only a test mints one - is written as it is
    expect(body).toContain('<script nonce="t1">document.cookie="borgo_csrf="+"t0"+"; Path=/; SameSite=Lax"</script>');
    expect(body.indexOf("document.cookie")).toBeGreaterThan(body.indexOf("<form></form>"));
  });

  // BREACH: the late cookie is the one place the token is written into a
  // document as a value. It is written masked, and unmasked by the script
  test("the late cookie carries the token masked, and the script sets the token itself", async () => {
    fakeReact();
    const token = "deadbeefcafe4444aaaa000011112222";
    let n = 0;
    const late = () =>
      render(
        opts({
          randomToken: () => (n++ === 0 ? token : `nonce${n}`),
          renderToStream: async (element) => ({
            async *[Symbol.asyncIterator]() {
              yield encoder.encode("<h1>shell</h1>");
              readField(element);
              yield encoder.encode("<form></form>");
            },
          }),
        }),
      ).then((res) => res.text());
    const body = await late();
    expect(body).not.toContain(token);
    const script = /<script nonce="[^"]+">(document\.cookie=.*?)<\/script>/.exec(body)?.[1];
    expect(script).toBeTruthy();
    const document = { cookie: "" };
    new Function("document", script!)(document);
    expect(document.cookie).toBe(`borgo_csrf=${token}; Path=/; SameSite=Lax`);
    n = 0;
    expect(await late()).not.toBe(body);
  });

  test("a shared render that read a field sets nothing, by header or by script", async () => {
    fakeReact();
    const res = await render(
      opts({
        sharedRender: true,
        renderToStream: async (element) => ({
          async *[Symbol.asyncIterator]() {
            readField(element);
            yield encoder.encode("<h1>shell</h1>");
            readField(element);
          },
        }),
      }),
    );
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await res.text()).not.toContain("document.cookie");
  });

  test("an existing token is reused: nothing is re-minted", async () => {
    const res = await render(opts(), { req: get({ cookie: "borgo_csrf=existing" }) });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  test("over https the cookie is __Host-, and a bare one is replaced and never adopted", async () => {
    const set = async (cookie: string) => (await render({ ...opts(), csrfCookieAttrs: "Path=/; SameSite=Lax; Secure" }, { req: get({ cookie }) })).headers.getSetCookie();
    expect(await set("borgo_csrf=tossed")).toEqual(["__Host-borgo_csrf=t0; Path=/; SameSite=Lax; Secure"]);
    expect(await set("borgo_csrf=tossed; __Host-borgo_csrf=own")).toEqual([]);
    expect(await set("__Host-borgo_session=s")).toEqual(["__Host-borgo_csrf=t0; Path=/; SameSite=Lax; Secure"]);
  });

  test("ambiguous duplicate tokens read as none: a fresh one is minted", async () => {
    const res = await render(opts(), { req: get({ cookie: "borgo_csrf=a; borgo_csrf=b" }) });
    expect(res.headers.getSetCookie()).toEqual(["borgo_csrf=t0; Path=/; SameSite=Lax"]);
  });

  test("the token in the tree is the token in the cookie", async () => {
    // a fake react captures what withCsrf wraps the tree with
    registerCsrf({
      createElement: ((type: unknown, props: unknown, ...children: unknown[]) => ({
        type,
        props,
        children,
      })) as never,
      createContext: ((value: unknown) => ({ Provider: { ctx: true }, value })) as never,
      useContext: (() => "") as never,
    });
    let wrapped: { props?: { value?: string } } | undefined;
    const res = await render(
      opts({
        renderToStream: async (element) => {
          wrapped = element as never;
          readField(element);
          return chunks("<h1>page</h1>");
        },
      }),
    );
    expect(wrapped?.props?.value).toBe("t0");
    expect(res.headers.getSetCookie()).toEqual(["borgo_csrf=t0; Path=/; SameSite=Lax"]);

    // and a cookie-held token is the one handed to the tree, not a fresh one
    await render(
      opts({
        renderToStream: async (element) => {
          wrapped = element as never;
          return chunks("x");
        },
      }),
      { req: get({ cookie: "borgo_csrf=held" }) },
    );
    expect(wrapped?.props?.value).toBe("held");
  });

  test("api cookies collected during the loader ride out with the mint", async () => {
    const res = await render(
      opts({
        runLoader: async (_req, _route, _params, onSetCookie) => {
          onSetCookie(["borgo_session=s1; HttpOnly"]);
          return {};
        },
      }),
      { extraCookies: ["seen_banner=1"] },
    );
    expect(res.headers.getSetCookie()).toEqual([
      "seen_banner=1",
      "borgo_session=s1; HttpOnly",
      "borgo_csrf=t0; Path=/; SameSite=Lax",
    ]);
  });
});

describe("renderPage: nonce and csp", () => {
  test("production: the props script and the csp share one nonce", async () => {
    const res = await render(opts());
    const body = await res.text();
    // t0 went to the csrf mint; the nonce is the second token
    expect(body).toContain('<script nonce="t1">window.__PROPS__=');
    expect(res.headers.get("Content-Security-Policy")).toContain("'nonce-t1'");
  });

  test("dev: under a policy of nonces, the reload client of a zero-js page has the page's", async () => {
    const res = await render(opts({ security: createSecurity(true, { csp: "script-src {nonce}" }) }, true), { route: route({ hydrate: false }) });
    const nonce = /'nonce-([^']+)'/.exec(res.headers.get("Content-Security-Policy")!)![1];
    expect(await res.text()).toContain(`<script nonce="${nonce}">window.__BORGO_DEV__=`);
  });

  test("the same nonce is handed to react for its own inline scripts", async () => {
    let given: string | undefined;
    await render(
      opts({
        renderToStream: async (_element, init) => {
          given = init.nonce;
          return chunks("x");
        },
      }),
      { req: get({ cookie: "borgo_csrf=held" }) },
    );
    expect(given).toBe("t0");
  });

  test("dev swaps the nonce for 'unsafe-inline': no nonce anywhere", async () => {
    const res = await render(opts({}, true));
    const body = await res.text();
    expect(body).toContain("<script>window.__PROPS__=");
    expect(body).not.toContain("nonce=");
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  test("security off entirely: no nonce, no csp, but the page still renders", async () => {
    const res = await render(opts({ security: null }));
    expect(await res.text()).toContain("<script>window.__PROPS__=");
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  test("react render errors are reported, not swallowed", async () => {
    const seen: unknown[] = [];
    await render(
      opts({
        onError: (v) => void seen.push(v),
        renderToStream: async (_element, init) => {
          init.onError(new Error("boundary blew up"));
          return chunks("fallback");
        },
      }),
    );
    expect((seen[0] as Error).message).toBe("boundary blew up");
  });
});

describe("renderPage: the scripts of index.html", () => {
  const OWN =
    "<!doctype html><html><head><title>Shell</title>" +
    "<script>window.theme=localStorage.theme</script>" +
    '<script type="application/ld+json">{"@type":"Thing"}</script></head>' +
    '<body><div id="root"><!--app--></div><!--props-->' +
    "<script>console.log(1)</script>" +
    '<script type="module" src="/assets/client.js"></script></body></html>';
  const nonces = (body: string) => [...body.matchAll(/<script\b[^>]*?\snonce="([^"]*)"/g)].map((m) => m[1]);
  const scripts = (body: string) => body.match(/<script\b/g)?.length ?? 0;

  test("every script of the shell carries the nonce the csp names", async () => {
    const res = await render(opts({ shell: prepareShell(OWN, false) }));
    const body = await res.text();
    const csp = res.headers.get("Content-Security-Policy")!;
    const named = csp.match(/'nonce-([^']+)'/)![1];
    // four of the shell, one of the props
    expect(scripts(body)).toBe(5);
    expect(nonces(body)).toEqual([named, named, named, named, named]);
    expect(body).toContain(`<script nonce="${named}">window.theme=localStorage.theme</script>`);
    expect(body).toContain(`<script nonce="${named}">console.log(1)</script>`);
    expect(body).not.toContain(NONCE_SLOT);
  });

  test("each render its own nonce, in the shell as in the header", async () => {
    const o = opts({ shell: prepareShell(OWN, false) });
    const first = await render(o);
    const second = await render(o);
    const a = nonces(await first.text());
    const b = nonces(await second.text());
    expect(new Set(a).size).toBe(1);
    expect(new Set(b).size).toBe(1);
    expect(a[0]).not.toBe(b[0]);
    expect(second.headers.get("Content-Security-Policy")).toContain(`'nonce-${b[0]}'`);
  });

  test("a zero-js page and an islands page nonce the shell's scripts too", async () => {
    for (const islands of [false, true]) {
      if (islands) useRealReact();
      const drawn = islands ? rendering(createElement(Island, { name: "Toggle" })) : {};
      const res = await render(opts({ shell: prepareShell(OWN, false), ...drawn }), {
        route: route({ hydrate: false }),
      });
      const body = await res.text();
      expect(body.includes("islands-client.js")).toBe(islands);
      const named = res.headers.get("Content-Security-Policy")!.match(/'nonce-([^']+)'/)![1];
      expect(nonces(body).length).toBe(scripts(body));
      expect(new Set(nonces(body))).toEqual(new Set([named]));
    }
    registerCsrf(null);
  });

  test("what React's islands download is linked where one is to live at once, whatever its client is written as, and nowhere else", async () => {
    useRealReact();
    registerIslands({ Toggle }, serverElement);
    const shell = prepareShell(OWN, false, {}, "", "1", { entry: ["loader-1.js"], react: ["react-1.js"] });
    for (const [client, linked] of [["visible", false], ["idle", false], ["load", true], [undefined, true], [null, true], [false, true], [0, true], [{}, true]] as const) {
      const res = await render(opts({ shell, ...rendering(createElement(Island, { name: "Toggle", client } as never)) }), { route: route({ hydrate: false }) });
      const body = await res.text();
      expect([client, res.status, body.includes("loader-1.js"), body.includes("react-1.js")]).toEqual([client, 200, true, linked]);
    }
    registerCsrf(null);
  });

  test("the language data an i18n app writes carries the nonce too, on a hydrated page and an islands page", async () => {
    const i18n = () => ({ lang: "it", version: "v1", messages: { a: "b" } });
    for (const module of [{}, { hydrate: false }] as const) {
      // the islands page draws one, for real: that is what gives it the islands entry
      useRealReact();
      const res = await render(opts({ shell: prepareShell(OWN, false), i18n, ...rendering(createElement(Island, { name: "Toggle" })) }), { route: route(module) });
      const body = await res.text();
      const named = res.headers.get("Content-Security-Policy")!.match(/'nonce-([^']+)'/)![1];
      expect(body).toContain(`<script type="application/json" id="borgo-i18n" nonce="${named}">`);
      expect(nonces(body).length).toBe(scripts(body));
      expect(new Set(nonces(body))).toEqual(new Set([named]));
    }
    registerCsrf(null);
  });

  test("with no nonce to give, the shell comes out as it was written", async () => {
    for (const o of [opts({ shell: prepareShell(OWN, false), security: null }), opts({ shell: prepareShell(OWN, true) }, true)]) {
      const body = await (await render(o)).text();
      expect(body).not.toContain("nonce=");
      expect(body).not.toContain(NONCE_SLOT);
      expect(body).toContain("<script>window.theme=localStorage.theme</script>");
    }
  });

  test("a slot spelled in a title the page computed is text, never a nonce", async () => {
    const res = await render(opts({ shell: prepareShell(OWN, false) }), {
      route: route({ head: () => ({ title: `x<script${NONCE_SLOT}>` }) }),
    });
    const body = await res.text();
    const named = res.headers.get("Content-Security-Policy")!.match(/'nonce-([^']+)'/)![1];
    expect(body.split(named).length - 1).toBe(5);
  });
});

describe("markShellScripts", () => {
  const marked = (html: string) => markShellScripts(html).replaceAll(NONCE_SLOT, "|");

  test("a script tag, any case, any attributes, is marked once", () => {
    expect(marked('<SCRIPT defer src="/a.js"></SCRIPT><script>1</script>')).toBe('<SCRIPT| defer src="/a.js"></SCRIPT><script|>1</script>');
  });

  test("what only looks like a tag is left alone", () => {
    expect(marked("<!-- <script>x</script> --><p>a</p>")).toBe("<!-- <script>x</script> --><p>a</p>");
    expect(marked('<script>document.write("<script>y</" + "script>")</script>')).toBe(
      '<script|>document.write("<script>y</" + "script>")</script>',
    );
    expect(marked("<title><script>t</script></title><textarea><script></textarea><style>a{}</style>")).toBe(
      "<title><script>t</script></title><textarea><script></textarea><style>a{}</style>",
    );
    expect(marked("<scripts></scripts><noscripted>")).toBe("<scripts></scripts><noscripted>");
  });

  test("a > inside a quoted attribute does not end the tag", () => {
    expect(marked('<script data-x="a>b">1</script>')).toBe('<script| data-x="a>b">1</script>');
  });

  test("a script that names a nonce of its own keeps it and gets no slot", () => {
    expect(marked('<script nonce="mine">1</script>')).toBe('<script nonce="mine">1</script>');
  });

  test("an unterminated tag or comment is kept as written", () => {
    expect(marked('<script data-x="a')).toBe('<script data-x="a');
    expect(marked("<!-- <script>")).toBe("<!-- <script>");
  });
});

describe("renderPage: head injection", () => {
  test("a page title replaces the shell's, and only in the document", async () => {
    const res = await render(opts(), { route: route({ head: { title: "Page Title" } }) });
    const body = await res.text();
    expect(body).toContain("<title>Page Title</title>");
    expect(body).not.toContain("<title>Shell</title>");
    // the shell's own title still reaches the client runtime as the base
    expect(body).toContain(';window.__BORGO_TITLE__="Shell"');
    // injected before </head>, not anywhere else
    expect(body.indexOf("<title>Page Title</title>")).toBeLessThan(body.indexOf("</head>"));
  });

  test("meta without a title keeps the shell title and adds the tags", async () => {
    const res = await render(opts(), {
      route: route({ head: { meta: [{ name: "description", content: "hello" }] } }),
    });
    const body = await res.text();
    expect(body).toContain("<title>Shell</title>");
    expect(body).toContain('<meta name="description" content="hello" data-borgo-head>');
  });

  test("a head computed from loader props sees them", async () => {
    const res = await render(
      opts({ runLoader: async () => ({ name: "Task 7" }) }),
      { route: route({ head: (props) => ({ title: `${props.name} - app` }) }) },
    );
    expect(await res.text()).toContain("<title>Task 7 - app</title>");
  });

  test("no head export leaves the shell start byte-identical", async () => {
    const res = await render(opts());
    const body = await res.text();
    expect(body.startsWith(SHELL.split("<!--app-->")[0])).toBe(true);
  });
});

// HeadContext.origin: the configured origin, for a canonical link. A request
// that names another host - the Host header, X-Forwarded-Host, an absolute
// request line - changes nothing of it: a copy cached under that name would
// carry it to every later visitor
describe("renderPage: the origin a head is told", () => {
  const canonical = route({
    head: (_props, { origin }) => ({ title: "x", links: origin ? [{ rel: "canonical", href: `${origin}/x` }] : [] }),
  });

  test("the configured origin is what the head writes its canonical link under", async () => {
    const body = await (await render(opts({ origin: "https://example.com" }), { route: canonical })).text();
    expect(body).toContain('<link rel="canonical" href="https://example.com/x" data-borgo-head>');
  });

  test("whatever host the request names, the origin is the configured one", async () => {
    const req = new Request("http://evil.test/x", {
      headers: { Host: "evil.test", "X-Forwarded-Host": "evil.test", "X-Forwarded-Proto": "https", Forwarded: "host=evil.test" },
    });
    const body = await (await render(opts({ origin: "https://example.com" }), { req, route: canonical })).text();
    expect(body).toContain('href="https://example.com/x"');
    expect(body).not.toContain("evil.test");
  });

  test("with no origin configured the head is told none, and nothing of the request stands in for it", async () => {
    const req = new Request("http://evil.test/x", { headers: { Host: "evil.test" } });
    const body = await (await render(opts(), { req, route: canonical })).text();
    expect(body).not.toContain('rel="canonical"');
    expect(body).not.toContain("evil.test");
    expect(body).not.toContain('id="borgo-origin"');
  });

  test("a page that hydrates is sent the origin, for the head a client navigation writes", async () => {
    const body = await (await render(opts({ origin: "https://example.com" }), { route: canonical })).text();
    expect(body).toContain('id="borgo-origin"');
    expect(body).toMatch(/<script type="application\/json" id="borgo-origin"[^>]*>"https:\/\/example\.com"<\/script>/);
  });

  test("a page with no javascript is not sent it", async () => {
    const body = await (await render(opts({ origin: "https://example.com" }), { route: route({ ...canonical.module, hydrate: false }) })).text();
    expect(body).toContain('href="https://example.com/x"');
    expect(body).not.toContain('id="borgo-origin"');
  });

  test("in an app with sites.ts the origin is the site's", async () => {
    const site = { id: "shop", origin: "https://shop.example", data: null };
    const body = await (await render(opts({ site: () => site, origin: "https://example.com" }), { route: canonical })).text();
    expect(body).toContain('href="https://shop.example/x"');
    expect(body).not.toContain('id="borgo-origin"');
  });
});

// the browser's half: the head a client navigation writes is told what the
// document said, and a document that said nothing leaves it out
describe("originSaid", () => {
  test("what the document's script says", () => {
    expect(originSaid('"https://example.com"', null)).toBe("https://example.com");
  });
  test("the site's, in an app with sites.ts", () => {
    expect(originSaid('"https://example.com"', { id: "shop", origin: "https://shop.example", data: null })).toBe("https://shop.example");
  });
  test("nothing said, or something that is not an origin's text, is no origin", () => {
    for (const said of [null, undefined, "", "{", "null", "42", '""', '{"origin":"https://x.test"}']) expect(originSaid(said, null)).toBeNull();
  });
});

describe("renderPage: hydrate=false and islands", () => {
  test("a zero-js page ships neither props nor the client script", async () => {
    const res = await render(opts(), { route: route({ hydrate: false }) });
    const body = await res.text();
    expect(body).toContain("<h1>page</h1>");
    expect(body).not.toContain("window.__PROPS__");
    expect(body).not.toContain("/assets/client.js");
    expect(body).not.toContain("islands-client");
  });


  test("in dev a zero-js page still carries the tiny reload client", async () => {
    const res = await render(opts({}, true), { route: route({ hydrate: false }) });
    const body = await res.text();
    expect(body).toContain(DEV_INLINE_CLIENT);
    expect(body).not.toContain("window.__PROPS__");
  });

  test("in production the zero-js tail has no per-request script at all", async () => {
    const res = await render(opts(), { route: route({ hydrate: false }) });
    expect(await res.text()).not.toContain("__borgo/dev");
  });

  test("hydrate: 'visible' still ships props - only false opts out", async () => {
    const res = await render(opts(), { route: route({ hydrate: "visible" }) });
    expect(await res.text()).toContain("window.__PROPS__=");
  });
});

// what decides the islands entry is what the render drew, so these render
// for real: react, react-dom's stream, borgo's <Island>
describe("renderPage: an island is found wherever it renders", () => {
  const island = () => createElement(Island, { name: "Toggle" });
  beforeEach(useRealReact);
  afterAll(() => registerCsrf(null));

  const reactOpts = (tree: ReactNode) => opts(rendering(tree));
  const zeroJs = route({ hydrate: false });

  test("an island on the page itself swaps in the islands entry", async () => {
    const body = await (await render(reactOpts(createElement("main", null, island())), { route: zeroJs })).text();
    expect(body).toContain('<script nonce="t1" type="module" src="/assets/islands-client.js"></script>');
    expect(body).not.toContain('src="/assets/client.js"');
    expect(body).not.toContain("window.__PROPS__");
  });

  test("an island in a component of a component of a layout gets the islands entry", async () => {
    // the shape of a site's theme toggle: layout -> Chrome -> Bar -> <Island>
    const Bar = () => createElement("nav", null, island());
    const Chrome = ({ children }: { children?: ReactNode }) => createElement("div", null, createElement(Bar), children);
    const Layout = ({ children }: { children?: ReactNode }) => createElement(Chrome, null, children);
    const Page = () => createElement("h1", null, "docs");
    const body = await (await render(reactOpts(createElement(Layout, null, createElement(Page))), { route: zeroJs })).text();
    expect(body).toContain('data-borgo-island="Toggle"');
    expect(body).toContain('src="/assets/islands-client.js"');
  });

  test("an island that streams in under suspense is counted, and the entry follows it", async () => {
    let resolve!: () => void;
    const ready = new Promise<void>((r) => (resolve = r));
    const Late = () => {
      use(ready);
      return island();
    };
    const tree = createElement("main", null, createElement(Suspense, { fallback: createElement("p", null, "wait") }, createElement(Late)));
    const res = await render(reactOpts(tree), { route: zeroJs });
    setTimeout(resolve, 20);
    const body = await res.text();
    const marker = body.indexOf('data-borgo-island="Toggle"');
    expect(marker).toBeGreaterThan(-1);
    expect(body.indexOf('src="/assets/islands-client.js"')).toBeGreaterThan(marker);
  });

  test("what is mounted is said once, in a table after the last part, under a key of this document that the entry's tag says", async () => {
    registerIslands({ Toggle: () => createElement("button", null, "toggle") }, serverElement);
    try {
      let resolve!: () => void;
      const ready = new Promise<void>((r) => (resolve = r));
      const late = createElement(Island, { name: "Toggle", props: { late: "</script>" }, client: "visible" });
      const Late = () => (use(ready), late);
      const tree = () => createElement("main", null, island(), createElement(Suspense, { fallback: createElement("p", null, "wait") }, createElement(Late)));
      const first = await render(reactOpts(tree()), { route: zeroJs });
      setTimeout(resolve, 20);
      const body = await first.text();
      const [, key, rows] = /<script type="application\/json" data-borgo-islands="([^"]+)">([^<]*)<\/script>/.exec(body)!;
      expect(JSON.parse(rows!)).toEqual({ i0: ["Toggle", "load", {}], i1: ["Toggle", "visible", { late: "</script>" }] });
      expect(body).toContain(`<script nonce="t1" type="module" src="/assets/islands-client.js" data-borgo-loader="${key}"></script>`);
      expect(body.split(`data-borgo-key="${key}"`).length).toBe(3);
      expect(body.indexOf("data-borgo-islands=")).toBeGreaterThan(body.lastIndexOf("data-borgo-key="));
      expect(body).not.toMatch(/data-borgo-props|data-borgo-client|borgo-islands\x01/);
      // (sent in one piece)
      expect(await (await render(reactOpts(createElement("main", null, island())), { route: zeroJs })).text()).toContain('>{"i0":["Toggle","load",{}]}</script>');
      // a page that hydrates has neither key nor table
      const whole = await (await render(reactOpts(createElement("main", null, island())), { route: route({}) })).text();
      expect(whole).toContain('<div data-borgo-island="Toggle" data-borgo-client="load">');
      expect(whole).not.toMatch(/data-borgo-(key|iid|islands|loader|props)/);
      expect(await (await render(reactOpts(createElement("main", null, "plain")), { route: zeroJs })).text()).not.toContain("data-borgo");
    } finally {
      registerIslands({ Toggle: () => createElement("button", null, "toggle") }, createElement);
    }
  });

  test("an island among children that wait has its row: they are in the page's script, and not in its markup", async () => {
    registerIslands({ Toggle: () => createElement("button", null, "toggle") }, serverElement);
    try {
      // (an element that is drawn, taken off the markup and sent as a record, as boundaries.ts does)
      let made = "";
      const o = reactOpts(createElement("main", null, island()));
      const res = await render({
        ...o,
        renderToStream: async (element, init) => {
          made = await new Response((await renderToReadableStream(element, init)) as never).text();
          return chunks("<main></main>") as never;
        },
        boundaries: () => ({ records: [[["", "div"], Object.fromEntries([...made.matchAll(/ (data-borgo-[a-z]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]))]], entry: "/assets/b.js", preload: [] }) as never,
      }, { route: zeroJs });
      const body = await res.text();
      expect(body).toContain('"data-borgo-iid":"i0"');
      expect(body).toContain('>{"i0":["Toggle","load",{}]}</script>');
    } finally {
      registerIslands({ Toggle: () => createElement("button", null, "toggle") }, createElement);
    }
  });

  test("a reader who goes away while a part is awaited ends the render at once", async () => {
    let ended = 0;
    const parts = [encoder.encode("<main>")];
    const waits = { [Symbol.asyncIterator]: () => ({ next: () => (parts.length ? Promise.resolve({ done: false, value: parts.shift()! }) : new Promise(() => {})), return: async () => (ended++, { done: true, value: undefined }) }), allReady: new Promise(() => {}) };
    const res = await render(opts({ renderToStream: async () => waits as never }), { route: zeroJs });
    const reader = res.body!.getReader();
    await reader.read();
    await reader.read();
    void reader.read();
    await Bun.sleep(5);
    await reader.cancel();
    expect(ended).toBe(1);
  });

  test("a zero-js page that renders no island ships no script at all", async () => {
    const body = await (await render(reactOpts(createElement("main", null, createElement("h1", null, "plain"))), { route: zeroJs })).text();
    expect(body).not.toContain("<script");
  });

  test("a hydrated page with an island keeps the one client entry", async () => {
    const body = await (await render(reactOpts(createElement("main", null, island())), { route: route() })).text();
    expect(body).toContain('src="/assets/client.js"');
    expect(body).not.toContain("islands-client");
  });

  test("two renders at once do not tell each other about their islands", async () => {
    const [withIsland, without] = await Promise.all([
      render(reactOpts(createElement("main", null, island())), { route: zeroJs }),
      render(reactOpts(createElement("main", null, "none")), { route: zeroJs }),
    ]);
    expect(await withIsland.text()).toContain("islands-client.js");
    expect(await without.text()).not.toContain("islands-client.js");
  });
});

describe("renderPage: dev vs prod compression", () => {
  test("production gzips for a client that accepts it, progressively", async () => {
    const res = await render(opts({ renderToStream: async () => chunks("<h1>a</h1>", "<p>b</p>") }), {
      req: get({ "accept-encoding": "gzip, br" }),
    });
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    const body = gunzipSync(Buffer.from(await res.arrayBuffer())).toString();
    expect(body).toContain("<h1>a</h1><p>b</p>");
    expect(body).toContain("window.__PROPS__=");
  });

  test("brotli is never negotiated for a rendered document", async () => {
    const res = await render(opts(), { req: get({ "accept-encoding": "br" }) });
    expect(res.headers.get("Content-Encoding")).toBeNull();
  });

  test("dev serves identity even to a gzip-accepting client", async () => {
    const res = await render(opts({}, true), { req: get({ "accept-encoding": "gzip" }) });
    expect(res.headers.get("Content-Encoding")).toBeNull();
    expect(await res.text()).toContain("<h1>page</h1>");
  });

  test("no accept-encoding, no compression", async () => {
    const res = await render(opts());
    expect(res.headers.get("Content-Encoding")).toBeNull();
  });
});

describe("prepareShell", () => {
  test("splits the shell once into head, tail and zero-js variants", () => {
    const s = prepareShell(SHELL, false);
    expect(s.start.endsWith('<div id="root">')).toBe(true);
    expect(s.head[0].endsWith('href="/assets/app.css">')).toBe(true);
    expect(s.head[1].startsWith("</head>")).toBe(true);
    expect(s.headNoTitle[0]).not.toContain("<title>");
    expect(s.endProps[0]).toBe("</div>");
    expect(s.endProps[1].startsWith(`<script${NONCE_SLOT} type="module" src="/assets/client.js">`)).toBe(true);
    expect(s.stateTail).toBe(';window.__BORGO_TITLE__="Shell"</script>');
  });

  test("zero-js tails drop the client script; islands swap it", () => {
    const s = prepareShell(SHELL, false);
    expect(s.zeroJsEnd.plain).toBe("</div></body></html>");
    expect(s.zeroJsEnd.islands).toBe(
      `</div><script${NONCE_SLOT} type="module" src="/assets/islands-client.js"${ISLANDS_SLOT}></script></body></html>`,
    );
  });

  test("the files of the islands' entry are linked before it, and those it downloads only where one is to live at once", () => {
    const s = prepareShell(SHELL, false, {}, "https://cdn.test", "1", { entry: ["shared-1.js"], react: ["islands-react-1.js", "react-1.js"] });
    const link = (name: string) => `<link rel="modulepreload" href="https://cdn.test/assets/${name}"${NONCE_SLOT}>`;
    const script = `<script${NONCE_SLOT} type="module" src="https://cdn.test/assets/islands-client.js"${ISLANDS_SLOT}></script>`;
    expect(s.zeroJsEnd.plain).not.toContain("modulepreload");
    expect(s.zeroJsEnd.islands).toContain(`</div>${link("shared-1.js")}${script}`);
    expect(s.zeroJsEnd.eager).toContain(`</div>${link("shared-1.js")}${link("islands-react-1.js")}${link("react-1.js")}${script}`);
  });

  test("the client script tag is found regardless of attribute order", () => {
    const shuffled = SHELL.replace(
      '<script type="module" src="/assets/client.js"></script>',
      '<script defer src="/assets/client.js" type="module" data-x="1"></script>',
    );
    const s = prepareShell(shuffled, false);
    expect(s.zeroJsEnd.plain).not.toContain("client.js");
  });

  test("dev wires the reload client into zero-js tails and flags the state", () => {
    const s = prepareShell(SHELL, true);
    const client = DEV_INLINE_CLIENT.replace("<script>", `<script${NONCE_SLOT}>`);
    expect(s.zeroJsEnd.plain).toContain(client);
    expect(s.zeroJsEnd.islands).toContain(client);
    expect(s.stateTail).toBe(';window.__BORGO_TITLE__="Shell";window.__BORGO_DEV__=1</script>');
  });

  // THE DEV FLAG HAS TO REACH EVERY PAGE THAT CAN RUN JS.
  //
  // __BORGO_DEV__ was written by the props script alone - and a hydrate=false
  // page emits no props script. Such a page is not inert: islands hydrate on it
  // through their own entry, so it runs client js with the flag absent, and
  // every guard reading it silently took the production branch. The one that
  // matters is registerServiceWorker, which index.ts advertises calling from an
  // island: it installed a caching service worker over a development session,
  // which then serves stale assets from cache and is the single most confusing
  // state to debug out of. The signal has to cover the pages that can execute
  // js, not the pages that hydrate.
  test("a zero-js dev page carries the dev flag, with or without islands", () => {
    const s = prepareShell(SHELL, true);
    for (const tail of [s.zeroJsEnd.plain, s.zeroJsEnd.islands]) {
      expect(tail).toContain("window.__BORGO_DEV__=1");
    }
    // the islands tail really is the zero-js page that still runs js
    expect(s.zeroJsEnd.islands).toContain("islands-client.js");
    expect(s.zeroJsEnd.islands).not.toContain("__PROPS__");
    // and it is set before the reload client opens its stream, so anything the
    // page runs afterwards sees it
    const tail = s.zeroJsEnd.plain;
    expect(tail.indexOf("__BORGO_DEV__")).toBeLessThan(tail.indexOf("EventSource"));
  });

  test("production zero-js tails carry no dev flag and no reload client", () => {
    const s = prepareShell(SHELL, false);
    for (const tail of [s.zeroJsEnd.plain, s.zeroJsEnd.islands]) {
      expect(tail).not.toContain("__BORGO_DEV__");
      expect(tail).not.toContain("EventSource");
    }
    expect(s.stateTail).not.toContain("__BORGO_DEV__");
  });

  // The scaffolded index.html names /assets/client.js and /assets/style.css
  // for the life of the app; a production build emits those bytes under a name
  // that carries their hash, and this is where the two are reconciled - once,
  // at boot, without the document on disk ever being touched.
  const HASHED = {
    "client.js": "client-6j5pq722.js",
    "islands-client.js": "islands-client-p5d0n9ga.js",
    "style.css": "style-9f3a1c07.css",
  };

  test("the emitted names replace the ones the document was written against", () => {
    const shell = SHELL.replace("/assets/app.css", "/assets/style.css");
    const s = prepareShell(shell, false, HASHED);
    expect(s.head[0]).toContain('href="/assets/style-9f3a1c07.css"');
    expect(s.head[0]).not.toContain("/assets/style.css");
    expect(s.endProps[1]).toContain('src="/assets/client-6j5pq722.js"');
    expect(s.endProps[1]).not.toContain('src="/assets/client.js"');
  });

  // a tag the regex no longer recognises is a client bundle left on a page
  // that must not hydrate; a name the build never emitted is a 404
  test("the zero-js tails follow the emitted names too", () => {
    const s = prepareShell(SHELL, false, HASHED);
    expect(s.zeroJsEnd.plain).toBe("</div></body></html>");
    expect(s.zeroJsEnd.islands).toBe(
      `</div><script${NONCE_SLOT} type="module" src="/assets/islands-client-p5d0n9ga.js"${ISLANDS_SLOT}></script></body></html>`,
    );
  });

  test("an unrecorded name is left exactly as the document spelled it", () => {
    const s = prepareShell(SHELL, false, { "style.css": "style-9f3a1c07.css" });
    expect(s.endProps[1]).toContain('src="/assets/client.js"');
    expect(s.zeroJsEnd.plain).toBe("</div></body></html>");
    expect(s.zeroJsEnd.islands).toContain('src="/assets/islands-client.js"');
  });

  test("a shell missing optional markers degrades instead of throwing", () => {
    const bare = "<html><body><!--app--></body></html>";
    const s = prepareShell(bare, false);
    expect(s.head).toEqual(["<html><body>", ""]);
    expect(s.headNoTitle).toEqual(["<html><body>", ""]);
    expect(s.endProps).toEqual(["</body></html>", ""]);
    expect(s.stateTail).toBe(';window.__BORGO_TITLE__=""</script>');
  });

  test("a shell title with script-breaking content is escaped into the state", () => {
    const s = prepareShell(SHELL.replace("<title>Shell</title>", "<title></script></title>"), false);
    expect(s.stateTail).toContain('"\\u003c/script>"');
    expect(s.stateTail.indexOf("</script>")).toBe(s.stateTail.length - "</script>".length);
  });
});

describe("withCookies", () => {
  test("appends without disturbing status, body or existing headers", async () => {
    const base = new Response("hello", { status: 201, headers: { "X-Keep": "1", "Set-Cookie": "a=1" } });
    const res = withCookies(base, ["b=2; HttpOnly", "c=3"]);
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("hello");
    expect(res.headers.get("X-Keep")).toBe("1");
    expect(res.headers.getSetCookie()).toEqual(["a=1", "b=2; HttpOnly", "c=3"]);
  });

  test("no cookies hands the very same response back", () => {
    const base = new Response("x");
    expect(withCookies(base, [])).toBe(base);
  });
});
