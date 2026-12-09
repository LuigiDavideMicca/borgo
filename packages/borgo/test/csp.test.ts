import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPageCsp, declaresCsp } from "../src/build";
import { checkCsp, cspKey, defineCsp, mergeCsp, routeCsp, withCsp, type Csp } from "../src/csp";
import type { PageModule, Route } from "../src/router";
import { CSP_DEFAULT, createSecurity, prepareShell, renderPage, runPropsRequest, type RenderPageOptions } from "../src/util";

describe("what a page may add", () => {
  test.each([
    [{ "frame-src": ["https://app.cal.com"] }],
    [{ "script-src": ["https://app.cal.com", "'self'"], "connect-src": ["https://api.cal.com", "wss://live.cal.com"] }],
    [{ "img-src": ["https://images.example.com/avatars/"] }],
    [{ "frame-src": ["https://www.youtube-nocookie.com:443"] }],
    [{ "script-src": ["'sha256-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG='"] }],
    [{ "frame-src": ["http://127.0.0.1:3931", "http://localhost:8080"] }],
    [{ "connect-src": ["ws://localhost:5173"] }],
    [{ "connect-src": ["'none'"] }],
  ] as Csp[][])("%j", (csp) => {
    expect(defineCsp(csp)).toEqual(csp);
  });

  test.each([
    [{ "script-src": ["'unsafe-inline'"] }, "loosens the policy for every script"],
    [{ "script-src": ["'unsafe-eval'"] }, "loosens the policy"],
    [{ "script-src": ["'strict-dynamic'"] }, "loosens the policy"],
    [{ "script-src": ["'nonce-abc'"] }, "the nonce is borgo's"],
    [{ "script-src": ["data:"] }, "run any text as code"],
    [{ "img-src": ["data:"] }, "allows every address of that scheme"],
    [{ "frame-src": ["https:"] }, "allows every address of that scheme"],
    [{ "frame-src": ["*"] }, "a wildcard"],
    [{ "frame-src": ["https://*.cal.com"] }, "a wildcard"],
    [{ "frame-src": ["http://app.cal.com"] }, "clear text"],
    [{ "frame-src": ["app.cal.com"] }, "an origin such as"],
    [{ "frame-src": ["https://app.cal.com; img-src https://x.example"] }, "visible ascii alone"],
    [{ "frame-src": ["https://app.cal.com;img-src"] }, "no space, quote, comma or semicolon"],
    [{ "frame-src": ["https://user@app.cal.com"] }, "no user"],
    [{ "frame-src": ["https://10.0.0.1"] }, "an ip address only for loopback"],
    [{ "frame-src": ["https://app.cal.com/../x"] }, "dot segment"],
    [{ "frame-src": ["wss://app.cal.com"] }, "connect-src covers"],
    [{ "frame-src": ["'sha256-abc='"] }, "script-src or style-src"],
    [{ "frame-src": ["'none'", "https://app.cal.com"] }, "'none' is written alone"],
    [{ "frame-src": [] }, "a list of sources"],
    [{ "frame-src": "https://app.cal.com" }, "a list of sources"],
    [{ "default-src": ["https://app.cal.com"] }, "the site's, not a page's - set it in BORGO_CSP"],
    [{ "frame-ancestors": ["https://partner.example"] }, "the site's"],
    [{ "object-src": ["https://x.example"] }, "the site's"],
    [{ "Frame-Src": ["https://app.cal.com"] }, "is written frame-src"],
    [{ "framesrc": ["https://app.cal.com"] }, "not a directive a page adds to"],
  ] as [unknown, string][])("refuses %j", (csp, why) => {
    expect(() => checkCsp(csp, "pages/contact.tsx: csp")).toThrow(why);
    expect(() => checkCsp(csp, "pages/contact.tsx: csp")).toThrow("pages/contact.tsx: csp");
  });

  test("loopback is a source of borgo dev, refused in a build and at a production boot", () => {
    for (const source of ["http://127.0.0.1:3931", "http://localhost:8080", "ws://[::1]:5173"]) {
      const csp = { [source.startsWith("ws") ? "connect-src" : "frame-src"]: [source] };
      expect(checkCsp(csp, "x", { dev: true })).toEqual(csp);
      expect(() => checkCsp(csp, "pages/x.tsx: csp", { dev: false })).toThrow("refused in a build");
    }
    const route = { file: "x.tsx", module: { csp: { "frame-src": ["http://localhost:3931"] } }, layouts: [] };
    expect(() => routeCsp(route)).toThrow("pages/x.tsx: csp: frame-src");
  });

  test.each(["https://app.cal.com\u00a0", "https://caf\u00e9.example", "https://app.cal.com\u0000", "https://a\u2028b.example"])(
    "a source outside visible ascii is refused: %s",
    (source) => {
      expect(() => checkCsp({ "frame-src": [source] })).toThrow("visible ascii alone");
    },
  );

  test("the boot asks Headers about the policy a page makes", () => {
    const route = { file: "y.tsx", module: { csp: { "frame-src": ["https://app.cal.com"] } }, layouts: [] };
    expect(routeCsp(route, { policy: CSP_DEFAULT + " 'nonce-probe'" }).key).toBe("frame-src https://app.cal.com");
    const bad = { file: "z.tsx", module: { csp: { "frame-src": ["https://app.cal.com"] } }, layouts: [] };
    expect(() => routeCsp(bad, { policy: "default-src 'self' x\u0000y" })).toThrow("pages/z.tsx: csp makes a policy no response can carry");
  });

  test("not an object", () => {
    expect(() => checkCsp(["https://app.cal.com"])).toThrow("pass an object of directives");
    expect(() => checkCsp(null)).toThrow("pass an object of directives");
  });
});

describe("the policy a document gets", () => {
  const nonced = CSP_DEFAULT + " 'nonce-n1'";

  test("a directive the policy names gets the sources after its own", () => {
    expect(withCsp(nonced, { "script-src": ["https://app.cal.com"], "connect-src": ["https://api.cal.com"] })).toBe(
      "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; " +
        "font-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.cal.com; script-src 'self' 'nonce-n1' https://app.cal.com",
    );
  });

  test("one it does not name starts from what it fell back to, so nothing is lost", () => {
    expect(withCsp(nonced, { "frame-src": ["https://app.cal.com"] })).toBe(nonced + "; frame-src 'self' https://app.cal.com");
    expect(withCsp("default-src 'self' https://cdn.example; child-src https://kids.example", { "frame-src": ["https://app.cal.com"] })).toBe(
      "default-src 'self' https://cdn.example; child-src https://kids.example; frame-src https://kids.example https://app.cal.com",
    );
    expect(withCsp("default-src 'none'; script-src 'self'", { "worker-src": ["https://w.example"] })).toBe(
      "default-src 'none'; script-src 'self'; worker-src 'self' https://w.example",
    );
  });

  test("a 'none' of the policy's own gives way, and the page's own 'none' wins", () => {
    expect(withCsp("default-src 'self'; frame-src 'none'", { "frame-src": ["https://app.cal.com"] })).toBe("default-src 'self'; frame-src https://app.cal.com");
    expect(withCsp("default-src 'self'; connect-src 'self'", { "connect-src": ["'none'"] })).toBe("default-src 'self'; connect-src 'none'");
    expect(withCsp("default-src 'self'", { "connect-src": ["'none'"] })).toBe("default-src 'self'; connect-src 'none'");
  });

  test("a directive with nothing to fall back to is unrestricted, and is left so", () => {
    expect(withCsp("script-src 'self'", { "frame-src": ["https://app.cal.com"], "form-action": ["https://pay.example"] })).toBe("script-src 'self'");
  });

  // a hash beside 'unsafe-inline' switches 'unsafe-inline' off in the browser:
  // a page adding one hash to the default style-src lost every style="" of
  // the document, theme.ts's color-scheme on <html> included, to allow one
  // <style> the policy already allowed
  test("a hash the policy's 'unsafe-inline' already allows is not added, so it does not switch it off", () => {
    const hash = "'sha256-q1Fv2VE2Kz6S0bGDF4vyBcU3H2bOb3G3kgu8a6Jm0Hs='";
    expect(withCsp(CSP_DEFAULT, { "style-src": [hash, "https://fonts.example"] })).toContain(
      "style-src 'self' 'unsafe-inline' https://fonts.example;",
    );
    // dev's script-src without a nonce: the same
    expect(withCsp("script-src 'self' 'unsafe-inline'", { "script-src": [hash] })).toBe("script-src 'self' 'unsafe-inline'");
    // where the policy has no 'unsafe-inline', or a nonce has switched it off already, the hash is what allows it
    expect(withCsp("style-src 'self'", { "style-src": [hash] })).toBe(`style-src 'self' ${hash}`);
    expect(withCsp("script-src 'self' 'unsafe-inline' 'nonce-n1'", { "script-src": [hash] })).toBe(
      `script-src 'self' 'unsafe-inline' 'nonce-n1' ${hash}`,
    );
  });

  test("no policy is no policy", () => {
    expect(withCsp("", { "frame-src": ["https://app.cal.com"] })).toBe("");
    expect(withCsp(nonced, {})).toBe(nonced);
  });

  test("layouts and the page merge, outermost first, once each", () => {
    const merged = mergeCsp([{ "frame-src": ["https://a.example"] }, undefined, { "frame-src": ["https://b.example", "https://a.example"], "img-src": ["https://i.example"] }]);
    expect(merged).toEqual({ "frame-src": ["https://a.example", "https://b.example"], "img-src": ["https://i.example"] });
    expect(mergeCsp([{ "connect-src": ["https://a.example"] }, { "connect-src": ["'none'"] }, { "connect-src": ["https://b.example"] }])).toEqual({ "connect-src": ["'none'"] });
    expect(cspKey(merged)).toBe("frame-src https://a.example https://b.example; img-src https://i.example");
    expect(cspKey({})).toBe("");
  });

  test("a route's additions are its layouts' and its own, checked with the file named", () => {
    const route = (module: unknown, layouts: unknown[] = []) => ({ file: "contact.tsx", module, layouts }) as never;
    // dev: a loopback source is tried there
    expect(routeCsp(route({ csp: { "frame-src": ["https://app.cal.com"] } }, [{ csp: { "img-src": ["https://i.example"] } }])).key).toBe(
      "frame-src https://app.cal.com; img-src https://i.example",
    );
    expect(routeCsp(route({})).key).toBe("");
    expect(() => routeCsp(route({ csp: { "script-src": ["'unsafe-inline'"] } }))).toThrow("pages/contact.tsx: csp: script-src");
    expect(() => routeCsp(route({}, [{ csp: { "frame-src": ["*"] } }]))).toThrow("the _layout.tsx above pages/contact.tsx: csp: frame-src");
  });
});

describe("renderPage writes the page's policy", () => {
  const shell = prepareShell('<!doctype html><html><head></head><body><div id="root"><!--app--></div><!--props--></body></html>', false);
  const route = (module: Partial<PageModule> = {}): Route => ({ pattern: "/x", file: "x.tsx", module: { default: () => null, ...module } as PageModule, layouts: [] });
  const opts = (csp?: string): RenderPageOptions => ({
    dev: false,
    shell,
    security: createSecurity(false, csp === undefined ? {} : { csp }),
    csrfCookieAttrs: "Path=/; SameSite=Lax",
    runLoader: async () => ({}),
    compose: () => null as never,
    renderToStream: async () => ({ async *[Symbol.asyncIterator]() {} }),
    randomToken: () => "n0nce",
    onError: () => {},
  });
  const cal = { "frame-src": ["https://app.cal.com"] } as const;
  const req = () => new Request("http://app.test/x");

  test("into the nonced default, and names it in the document for the runtime", async () => {
    const res = await renderPage(req(), route({ csp: cal }), {}, 200, opts());
    expect(res.headers.get("Content-Security-Policy")).toBe(CSP_DEFAULT + " 'nonce-n0nce'; frame-src 'self' https://app.cal.com");
    expect(await res.text()).toContain(';window.__BORGO_CSP__="frame-src https://app.cal.com"');
  });

  test("a page with client entries and sources of its own: each entry under the document's nonce, the policy naming it", async () => {
    const withEntries: RenderPageOptions = {
      ...opts(),
      entryTags: (_route, nonceAttr) => `<script type="module" src="/assets/widgets-abc.js"${nonceAttr}></script>`,
    };
    const res = await renderPage(req(), route({ csp: cal, scripts: ["widgets"] }), {}, 200, withEntries);
    const policy = res.headers.get("Content-Security-Policy")!;
    expect(policy).toContain("script-src 'self' 'nonce-n0nce'");
    expect(policy).toEndWith("; frame-src 'self' https://app.cal.com");
    expect(await res.text()).toContain('<script type="module" src="/assets/widgets-abc.js" nonce="n0nce"></script>');
  });

  test("a page that adds nothing is served as before, byte for byte", async () => {
    const res = await renderPage(req(), route(), {}, 200, opts());
    expect(res.headers.get("Content-Security-Policy")).toBe(CSP_DEFAULT + " 'nonce-n0nce'");
    expect(await res.text()).not.toContain("__BORGO_CSP__");
  });

  test("into BORGO_CSP, with or without a nonce slot", async () => {
    const slot = await renderPage(req(), route({ csp: cal }), {}, 200, opts("default-src 'self'; script-src 'self' {nonce}"));
    expect(slot.headers.get("Content-Security-Policy")).toBe("default-src 'self'; script-src 'self' 'nonce-n0nce'; frame-src 'self' https://app.cal.com");
    const plain = await renderPage(req(), route({ csp: cal }), {}, 200, opts("default-src 'self'; frame-src 'none'"));
    expect(plain.headers.get("Content-Security-Policy")).toBe("default-src 'self'; frame-src https://app.cal.com");
  });

  test("BORGO_CSP=0 is no policy, which a page does not bring back", async () => {
    const res = await renderPage(req(), route({ csp: cal }), {}, 200, opts("0"));
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  test("the props of a client navigation say the page's policy", async () => {
    const sendJson = (_req: Request, body: unknown, init?: ResponseInit) => Response.json(body, init);
    const props = await runPropsRequest(req(), route({ csp: cal }), {}, { runLoader: async () => ({}), sendJson });
    expect(((await props.json()) as { csp?: string }).csp).toBe("frame-src https://app.cal.com");
    const none = await runPropsRequest(req(), route(), {}, { runLoader: async () => ({}), sendJson });
    expect("csp" in ((await none.json()) as object)).toBe(false);
  });
});

describe("the build checks the csp of every file that declares one", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const app = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-csp-"));
    dirs.push(dir);
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    return dir;
  };

  test("found as a top-level export, not in a comment or a string", () => {
    expect(declaresCsp('export const csp = { "frame-src": ["https://app.cal.com"] };')).toBe(true);
    expect(declaresCsp('export const csp: Csp = defineCsp({});')).toBe(true);
    expect(declaresCsp("// export const csp = {}\nconst s = `\nexport const csp = 1`;")).toBe(false);
    expect(declaresCsp("export const cspNote = 1;")).toBe(false);
  });

  test("a mistake fails the build naming the file", async () => {
    const files = { "pages/contact.tsx": 'export const csp = { "script-src": ["\'unsafe-inline\'"] };\nexport default function C() { return null }' };
    const dir = app(files);
    await expect(checkPageCsp(["contact.tsx"], new Map(Object.entries({ "contact.tsx": files["pages/contact.tsx"] })), dir)).rejects.toThrow(
      "pages/contact.tsx: csp: script-src",
    );
  });

  test("a good one passes", async () => {
    const source = 'export const csp = { "frame-src": ["https://app.cal.com"] };\nexport default function C() { return null }';
    const dir = app({ "pages/contact.tsx": source });
    await checkPageCsp(["contact.tsx"], new Map([["contact.tsx", source]]), dir);
  });
});
