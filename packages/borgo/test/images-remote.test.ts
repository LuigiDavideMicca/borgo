// The address of a picture of another site, as <Image> and images.ts read it:
// the same addresses the go front is held to (images_remote_test.go), and the
// list of images.ts as the build takes it.
import { afterEach, describe, expect, test } from "bun:test";
import { createContext, createElement, Fragment, useContext, useSyncExternalStore } from "react";
import { preload } from "react-dom";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkImagesConfig, defineImages, resolveRuntimeImages, runtimeImagesFile } from "../src/images-config";
import { parseRemoteSrc, remotePatternMatches, remoteSourceRefusal, resolveRemoteImages, resolveRemotePattern, type ResolvedRemotePattern } from "../src/images-remote";
import { Image, runtimeImageUrl, runtimeSourceRefusal } from "../src/images";
import { registerCsrf, registerImageRemote, registerImageRuntime } from "../src/internal";
import { ERRORS } from "../src/errors";

registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });
afterEach(() => registerImageRuntime(null));
// as the server registers what the build wrote: the widths and formats, then the other sites of the same value
const register = (value: unknown) => {
  registerImageRuntime(value);
  registerImageRemote(value);
};

const vectors = JSON.parse(readFileSync(join(import.meta.dir, "../../../testdata/image-remote-src.json"), "utf8")) as {
  taken: string[];
  refused: string[];
  patterns: { pattern: ResolvedRemotePattern; cases: Record<string, boolean> }[];
};

const spell = (u: NonNullable<ReturnType<typeof parseRemoteSrc>>) =>
  `${u.protocol}://${u.hostname.includes(":") ? `[${u.hostname}]` : u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}${u.query === null ? "" : `?${u.query}`}`;

describe("the address of a picture of another site has one spelling", () => {
  test("the vectors were read", () => {
    expect(vectors.taken.length).toBeGreaterThan(10);
    expect(vectors.refused.length).toBeGreaterThan(40);
  });
  for (const src of vectors.taken) {
    test(`taken: ${src}`, () => {
      const u = parseRemoteSrc(src);
      expect(u).not.toBeNull();
      expect(spell(u!)).toBe(src);
    });
  }
  for (const src of vectors.refused) {
    test(`refused: ${JSON.stringify(src)}`, () => {
      expect(parseRemoteSrc(src)).toBeNull();
    });
  }
  for (const { pattern, cases } of vectors.patterns) {
    for (const [src, want] of Object.entries(cases)) {
      test(`${pattern.protocol}://${pattern.hostname}${pattern.pathname} ${want ? "allows" : "refuses"} ${src}`, () => {
        expect(remotePatternMatches(pattern, parseRemoteSrc(src)!)).toBe(want);
      });
    }
  }
});

describe("runtime.remote of images.ts", () => {
  test("a string is an origin, or an origin and the start of a path", () => {
    expect(resolveRemotePattern("https://media.example.com", "x")).toEqual({ protocol: "https", hostname: "media.example.com", port: 0, pathname: "/", query: false });
    expect(resolveRemotePattern("https://media.example.com/uploads/", "x")).toEqual({ protocol: "https", hostname: "media.example.com", port: 0, pathname: "/uploads/", query: false });
    expect(resolveRemotePattern("https://*.example.com", "x").hostname).toBe("*.example.com");
    expect(resolveRemotePattern("http://localhost:1337", "x")).toEqual({ protocol: "http", hostname: "localhost", port: 1337, pathname: "/", query: false });
  });
  test("a pattern takes https, no query and every path unless it says otherwise", () => {
    expect(resolveRemotePattern({ hostname: "media.example.com" }, "x")).toEqual({ protocol: "https", hostname: "media.example.com", port: 0, pathname: "/", query: false });
    expect(resolveRemotePattern({ hostname: "media.example.com", port: 443 }, "x").port).toBe(0);
    expect(resolveRemotePattern({ protocol: "http", hostname: "media.example.com", port: 80 }, "x").port).toBe(0);
    expect(resolveRemotePattern({ hostname: "media.example.com", port: 8443, query: true, pathname: "/a" }, "x")).toEqual({ protocol: "https", hostname: "media.example.com", port: 8443, pathname: "/a", query: true });
  });
  test("a list wider than a site's names is refused: this is a list, not a proxy", () => {
    for (const bad of [
      "*", "https://*", "https://*.com", "https://*.*.example.com", "https://*.1.2.3", "https://**.example.com", "https://media.*.com",
      "media.example.com", "//media.example.com", "ftp://media.example.com", "https://Media.example.com", "https://user@media.example.com",
      "https://media.example.com?x=1", "https://media.example.com/#a", "https://media.example.com:443", "https://media.example.com/../",
      { hostname: "*.com" }, { hostname: "*" }, { hostname: "" }, { hostname: "MEDIA.example.com" }, { hostname: "media.example.com", protocol: "ftp" },
      { hostname: "media.example.com", port: 70000 }, { hostname: "media.example.com", pathname: "uploads" }, { hostname: "media.example.com", pathname: "/a?b" },
      { hostname: "media.example.com", query: "yes" }, { hostname: "media.example.com", path: "/" }, { host: "media.example.com" }, 7, null, ["https://a.example.com"],
    ]) {
      expect(() => resolveRemotePattern(bad, "runtime.remote[0]"), JSON.stringify(bad)).toThrow(/runtime\.remote\[0\]/);
    }
  });
  test("the list and its limits", () => {
    expect(resolveRemoteImages(undefined, "r")).toBeNull();
    expect(resolveRemoteImages(["https://media.example.com"], "r")).toEqual({
      patterns: [{ protocol: "https", hostname: "media.example.com", port: 0, pathname: "/", query: false }],
      maxBytes: 10 * 1024 * 1024,
      timeout: 10,
      revalidate: 3600,
    });
    expect(resolveRemoteImages({ patterns: ["https://media.example.com"], maxBytes: 2048, timeout: 3, revalidate: 0 }, "r")).toMatchObject({ maxBytes: 2048, timeout: 3, revalidate: 0 });
    for (const bad of [[], {}, { patterns: [] }, "https://media.example.com", true, { patterns: ["https://a.example.com"], maxBytes: 10 }, { patterns: ["https://a.example.com"], timeout: 0 },
      { patterns: ["https://a.example.com"], timeout: 61 }, { patterns: ["https://a.example.com"], maxBytes: 60 * 1024 * 1024 }, { patterns: ["https://a.example.com"], ttl: 5 },
      Array.from({ length: 65 }, (_, i) => `https://m${i}.example.com`)]) {
      expect(() => resolveRemoteImages(bad, "r"), JSON.stringify(bad)).toThrow();
    }
  });
  test("defineImages refuses a bad list by its code, and the build writes a good one for the front", () => {
    expect(ERRORS.BORGO_E4100).toBeDefined();
    expect(ERRORS.BORGO_E4101).toBeDefined();
    let thrown: unknown;
    try {
      defineImages({ runtime: { remote: ["https://*.com"] } });
    } catch (e) {
      thrown = e;
    }
    expect((thrown as { code?: string }).code).toBe("BORGO_E4100");
    expect((thrown as Error).message).toContain("defineImages.runtime.remote[0]");
    expect((thrown as Error).message).toContain("BORGO_E4100");
    // remote without runtime images is a key of nothing
    expect(() => checkImagesConfig({ remote: ["https://media.example.com"] })).toThrow();
    const resolved = resolveRuntimeImages(defineImages({ runtime: { remote: ["https://media.example.com/uploads/", { hostname: "*.example.org", query: true }] } }));
    expect(resolved!.remote).toEqual({
      patterns: [
        { protocol: "https", hostname: "media.example.com", port: 0, pathname: "/uploads/", query: false },
        { protocol: "https", hostname: "*.example.org", port: 0, pathname: "/", query: true },
      ],
      maxBytes: 10 * 1024 * 1024,
      timeout: 10,
      revalidate: 3600,
    });
    // and an app that lists nothing writes no remote at all: the file of 1.7
    expect("remote" in resolveRuntimeImages(defineImages({ runtime: {} }))!).toBe(false);
  });
});

describe("<Image src> of another site", () => {
  const patterns: ResolvedRemotePattern[] = [{ protocol: "https", hostname: "media.example.com", port: 0, pathname: "/uploads/", query: false }];
  test("an address on the list is taken, and written as /_image reads it", () => {
    expect(remoteSourceRefusal("https://media.example.com/uploads/a.jpg", patterns)).toBeNull();
    expect(runtimeImageUrl("https://media.example.com/uploads/a b.jpg".replace(" ", "%20"), 640, "avif")).toBe(
      "/_image?src=https%3A%2F%2Fmedia.example.com%2Fuploads%2Fa%2520b.jpg&w=640&f=avif",
    );
  });
  test("an address off the list, in another spelling, or with nothing listed is refused where it is written", () => {
    for (const src of ["https://evil.example/a.jpg", "https://media.example.com/private/a.jpg", "https://media.example.com/uploads/a.jpg?x=1", "http://media.example.com/uploads/a.jpg"]) {
      expect(remoteSourceRefusal(src, patterns)).toContain("does not list");
    }
    expect(remoteSourceRefusal("https://MEDIA.example.com/uploads/a.jpg", patterns)).toContain("not an address as /_image takes one");
    expect(remoteSourceRefusal("https://media.example.com/uploads/a.jpg", undefined)).toContain("lists none");
    expect(remoteSourceRefusal("https://media.example.com/uploads/a.jpg", [])).toContain("BORGO_E4101");
  });
  test("runtimeSourceRefusal reads the list the build registered", () => {
    register({ widths: [64], formats: [] });
    expect(runtimeSourceRefusal("https://media.example.com/uploads/a.jpg")).toContain("lists none");
    expect(runtimeSourceRefusal("HTTPS://media.example.com/uploads/a.jpg")).not.toBeNull();
    register({ widths: [64], formats: [], remote: patterns });
    expect(runtimeSourceRefusal("https://media.example.com/uploads/a.jpg")).toBeNull();
    expect(runtimeSourceRefusal("https://evil.example/uploads/a.jpg")).toContain("does not list");
    expect(runtimeSourceRefusal("/photos/a.jpg")).toBeNull();
    for (const src of ["javascript:alert(1)", "data:image/png;base64,AAAA", "//media.example.com/uploads/a.jpg", "ftp://media.example.com/a.jpg"]) {
      expect(runtimeSourceRefusal(src), src).not.toBeNull();
    }
    // a list that is not one registers nothing
    register({ widths: [64], formats: [], remote: [{ hostname: 7 }, "https://x"] });
    expect(runtimeSourceRefusal("https://media.example.com/uploads/a.jpg")).toContain("lists none");
    registerImageRuntime(null);
  });
});

describe("<Image> renders a picture of another site through /_image", () => {
  const remote = [{ protocol: "https" as const, hostname: "media.example.com", port: 0, pathname: "/uploads/", query: false }];
  test("every address of the picture is the front's own: the other site is never in the page", () => {
    register({ widths: [320, 640], formats: ["webp"], remote });
    const html = renderToString(createElement(Image, { src: "https://media.example.com/uploads/a.jpg", alt: "A", width: 600, height: 400, sizes: "100vw" }));
    expect(html).toContain("/_image?src=https%3A%2F%2Fmedia.example.com%2Fuploads%2Fa.jpg&amp;w=320&amp;f=webp 320w");
    expect(html).toContain("/_image?src=https%3A%2F%2Fmedia.example.com%2Fuploads%2Fa.jpg&amp;w=640 640w");
    expect(html).toContain('width="600"');
    // no address of the other site as a src or in a srcset
    expect(html).not.toMatch(/(src|srcSet|srcset)="https:/);
    expect(html).not.toContain('"https://media.example.com');
  });
  test("an address off the list fails the render, by its code", () => {
    register({ widths: [320], formats: [], remote });
    expect(() => renderToString(createElement(Image, { src: "https://evil.example/a.jpg", alt: "", width: 10, height: 10 }))).toThrow(/BORGO_E4101/);
    expect(() => renderToString(createElement(Image, { src: "https://media.example.com/uploads/../a.jpg", alt: "", width: 10, height: 10 }))).toThrow(/BORGO_E4101/);
    register({ widths: [320], formats: [] });
    expect(() => renderToString(createElement(Image, { src: "https://media.example.com/uploads/a.jpg", alt: "", width: 10, height: 10 }))).toThrow(/runtime\.remote/);
  });
  test("width and height are required, as for every picture the build never saw", () => {
    register({ widths: [320], formats: [], remote });
    expect(() => renderToString(createElement(Image, { src: "https://media.example.com/uploads/a.jpg", alt: "" }))).toThrow(/width and height/);
  });
});

describe("the leave to fetch from this machine is a dev build's alone", () => {
  const config = defineImages({ runtime: { widths: [320], remote: ["http://localhost:1337/uploads/", "https://media.example.com"] } });
  test("a production build writes no loopback line, a dev build writes it", () => {
    const runtime = resolveRuntimeImages(config)!;
    const production = JSON.parse(JSON.stringify(runtimeImagesFile(runtime, false)));
    expect(production.remote.loopback).toBeUndefined();
    expect(JSON.stringify(production)).not.toContain("loopback");
    // the list itself is the same: the front says at boot which line it does not honour
    expect(production.remote.patterns).toHaveLength(2);
    const dev = JSON.parse(JSON.stringify(runtimeImagesFile(runtime, true)));
    expect(dev.remote.loopback).toBe(true);
    expect(dev.remote.patterns).toEqual(production.remote.patterns);
  });
  test("an app with no remote list has nothing written of it either way", () => {
    const runtime = resolveRuntimeImages(defineImages({ runtime: { widths: [320] } }))!;
    expect(runtimeImagesFile(runtime, true)).toEqual(runtime);
  });
  test("images.ts cannot write the line itself", () => {
    expect(() => checkImagesConfig(defineImages({ runtime: { remote: { patterns: ["https://media.example.com"], loopback: true } as never } }))).toThrow(/BORGO_E4100/);
  });
});
