import { afterEach, describe, expect, test } from "bun:test";
import { Fragment, createContext, createElement, useContext, useSyncExternalStore } from "react";
import { preload } from "react-dom";
import { renderToString } from "react-dom/server";
import { ASSET_ORIGIN_META, assetUrl, setAssetOrigin } from "../src/asset-origin";
import { Image, type StaticImage } from "../src/images";
import { registerCsrf } from "../src/internal";
import { CSP_DEFAULT, assetOriginSetting, createSecurity, cspWithAssetOrigin, parseOrigin, prepareShell, resolveSwitches } from "../src/util";

const CDN = "https://cdn.example.com";

// the same rows as TestParseOrigin in cdn_test.go: one grammar on both halves
describe("BORGO_ASSET_ORIGIN", () => {
  test("an origin is read in its one spelling", () => {
    const rows: Record<string, string> = {
      "https://cdn.example.com": "https://cdn.example.com",
      "https://CDN.Example.com/": "https://cdn.example.com",
      "https://cdn.example.com:443": "https://cdn.example.com",
      "http://127.0.0.1:8080": "http://127.0.0.1:8080",
      "HTTPS://b-cdn.net:8443": "https://b-cdn.net:8443",
      "https://[::1]:9000": "https://[::1]:9000",
      "http://assets.example.com:80": "http://assets.example.com",
    };
    for (const [given, want] of Object.entries(rows)) expect(parseOrigin("BORGO_ASSET_ORIGIN", given)).toBe(want);
  });

  test("anything but an origin is refused", () => {
    for (const given of [
      "cdn.example.com", "https://cdn.example.com/assets", "https://user:pw@cdn.example.com",
      "https://cdn.example.com?x=1", "ftp://cdn.example.com", "https://*.example.com", "https://cdn.example.com:0",
      "https://cdn.example.com:99999", "https://città.example", "https://cdn.example.com\r", "https://...",
    ]) {
      expect(() => parseOrigin("BORGO_ASSET_ORIGIN", given)).toThrow("BORGO_ASSET_ORIGIN");
    }
  });

  test("read in dev, applied in production alone", () => {
    expect(assetOriginSetting(CDN, false)).toBe(CDN);
    expect(assetOriginSetting(CDN, true)).toBe("");
    expect(() => assetOriginSetting("cdn.example.com", true)).toThrow();
    expect(resolveSwitches({ BORGO_ASSET_ORIGIN: CDN }, false).assetOrigin).toBe(CDN);
  });

  // byte for byte the policy TestTheAssetOriginIsInTheDefaultPolicyAlone expects of go
  test("the default policy allows the origin in four directives, and the nonce follows", () => {
    expect(cspWithAssetOrigin(CSP_DEFAULT, CDN)).toBe(
      "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; " +
        "img-src 'self' data: blob: https://cdn.example.com; font-src 'self' data: https://cdn.example.com; " +
        "style-src 'self' 'unsafe-inline' https://cdn.example.com; connect-src 'self'; script-src 'self' https://cdn.example.com",
    );
    const security = createSecurity(false, { assetOrigin: CDN })!;
    expect(security.cspFor("n")).toEndWith("script-src 'self' https://cdn.example.com 'nonce-n'");
    // an operator's policy is used as written
    const own = createSecurity(false, { csp: "default-src 'self'; script-src 'self' {nonce}", assetOrigin: CDN })!;
    expect(own.cspFor("n")).not.toContain(CDN);
  });

  // TestTheAssetOriginSlotOfAnOperatorsPolicy holds go to the same
  test("an operator's policy names the origin where it says {asset-origin}", () => {
    const csp = "default-src 'self'; script-src 'self' {asset-origin} {nonce}; img-src {asset-origin}";
    expect(createSecurity(false, { csp, assetOrigin: CDN })!.cspFor("n")).toBe(
      `default-src 'self'; script-src 'self' ${CDN}  'nonce-n'; img-src ${CDN}`,
    );
    expect(createSecurity(false, { csp })!.cspFor("n")).toBe("default-src 'self'; script-src 'self'  'nonce-n'; img-src");
  });
});

describe("the shell under an asset origin", () => {
  const SHELL =
    "<!doctype html><html><head><title>Shell</title>" +
    '<link rel="preload" href="/assets/inter-abc.woff2" as="font" type="font/woff2" crossorigin>' +
    '<link rel="stylesheet" href="/assets/style.css"><link rel="icon" href="/favicon.ico"></head>' +
    '<body><div id="root"><!--app--></div><!--props-->' +
    '<script type="module" src="/assets/client.js"></script></body></html>';
  const HASHED = { "client.js": "client-6j5pq722.js", "islands-client.js": "islands-client-p5d0n9ga.js", "style.css": "style-9f3a1c07.css" };

  test("every /assets url of the shell names the origin, and the browser is told it", () => {
    const s = prepareShell(SHELL, false, HASHED, CDN);
    expect(s.head[0]).toContain(`href="${CDN}/assets/style-9f3a1c07.css"`);
    expect(s.head[0]).toContain(`href="${CDN}/assets/inter-abc.woff2" as="font" type="font/woff2" crossorigin`);
    expect(s.head[0]).toContain('href="/favicon.ico"');
    expect(s.head[0]).toEndWith(`<meta name="${ASSET_ORIGIN_META}" content="${CDN}">`);
    expect(s.endProps[1]).toContain(`src="${CDN}/assets/client-6j5pq722.js"`);
    // the zero-js tails still find the client tag, and the islands entry is the cdn's too
    expect(s.zeroJsEnd.plain).toBe("</div></body></html>");
    expect(s.zeroJsEnd.islands).toContain(`src="${CDN}/assets/islands-client-p5d0n9ga.js"`);
  });

  test("dev keeps the page's own origin", () => {
    const s = prepareShell(SHELL, true, {}, CDN);
    expect(s.start).not.toContain(CDN);
  });

  test("no origin, no change", () => {
    expect(prepareShell(SHELL, false, HASHED, "")).toEqual(prepareShell(SHELL, false, HASHED));
  });
});

describe("<Image> under an asset origin", () => {
  afterEach(() => setAssetOrigin(""));
  const image: StaticImage = {
    src: "/assets/x-640-abcdefgh.jpg",
    width: 1600,
    height: 900,
    sources: [
      { type: "image/avif", candidates: [["/assets/x-640-abcdefgh.avif", 640]] },
      { type: "image/jpeg", candidates: [["/assets/x-640-abcdefgh.jpg", 640]] },
    ],
  };
  const render = () => {
    registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });
    try {
      return renderToString(createElement(Image as never, { src: image, alt: "", sizes: "100vw" }));
    } finally {
      registerCsrf(null);
    }
  };

  test("every file it names is the origin's", () => {
    setAssetOrigin(CDN);
    const html = render();
    expect(html).toContain(`srcSet="${CDN}/assets/x-640-abcdefgh.avif 640w"`);
    expect(html).toContain(`src="${CDN}/assets/x-640-abcdefgh.jpg"`);
    expect(html).not.toMatch(/="\/assets\//);
  });

  test("without one, the page's own", () => {
    expect(render()).toContain('src="/assets/x-640-abcdefgh.jpg"');
    expect(assetUrl("/og/x.png")).toBe("/og/x.png");
  });
});
