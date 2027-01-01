// 1.4: <Image> of a picture named at run time, drawn by the go front's
// /_image at the widths and in the formats images.ts allows
import { afterEach, describe, expect, test } from "bun:test";
import { createContext, createElement, Fragment, useContext, useSyncExternalStore } from "react";
import { preload } from "react-dom";
import { renderToString } from "react-dom/server";
import { goBuildEnv } from "../src/go-build";
import { Image, runtimeImageUrl, runtimeSourceRefusal } from "../src/images";
import { checkImagesConfig, defineImages, resolveRuntimeImages, RUNTIME_IMAGE_DEFAULTS } from "../src/images-config";
import { imageRuntime, registerCsrf, registerImageRuntime } from "../src/internal";

registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });

afterEach(() => registerImageRuntime(null));

describe("images.ts runtime", () => {
  test("off unless asked for; true takes the build's widths and qualities", () => {
    expect(resolveRuntimeImages(null)).toBeNull();
    expect(resolveRuntimeImages(defineImages({}))).toBeNull();
    expect(resolveRuntimeImages(defineImages({ runtime: false }))).toBeNull();
    const r = resolveRuntimeImages(defineImages({ widths: [320, 640], avif: { quality: 60 }, runtime: true }))!;
    expect(r.widths).toEqual([320, 640]);
    expect(r.formats).toEqual(["avif", "webp"]);
    expect(r.encoding.avif).toEqual({ quality: 60, effort: RUNTIME_IMAGE_DEFAULTS.avifEffort });
    expect(r.encoding.jpeg).toEqual({ quality: 75, effort: 0 });
    expect(r.encoding.png).toEqual({ quality: 100, effort: 9 });
    expect([r.maxPixels, r.cacheSize, r.maxAge]).toEqual([40_000_000, 512 * 1024 * 1024, 3600]);
  });

  test("its own settings win, one at a time", () => {
    const r = resolveRuntimeImages(
      defineImages({ runtime: { widths: [200, 400], formats: ["webp"], webp: { effort: 6 }, png: { compressionLevel: 3 }, cacheSize: 2 * 1024 * 1024, maxAge: 0 } }),
    )!;
    expect(r.widths).toEqual([200, 400]);
    expect(r.formats).toEqual(["webp"]);
    expect(r.encoding.webp).toEqual({ quality: 75, effort: 6 });
    expect(r.encoding.png.effort).toBe(3);
    expect([r.cacheSize, r.maxAge]).toEqual([2 * 1024 * 1024, 0]);
  });

  test("each setting out of its range is refused, and named", () => {
    for (const [runtime, said] of [
      [{ formats: ["gif"] }, /formats is a list of "avif" and "webp"/],
      [{ formats: ["webp", "webp"] }, /each once/],
      [{ widths: [640, 320] }, /narrowest first/],
      [{ widths: [8] }, /from 16 to 4096/],
      [{ avif: { effort: 12 } }, /avif\.effort/],
      [{ cacheSize: 10 }, /cacheSize/],
      [{ maxAge: -1 }, /maxAge/],
      [{ maxPixels: 1.5e6 + 0.5 }, /maxPixels/],
      [{ sizes: [1] }, /"sizes", which is none of/],
      ["yes", /true, or an object/],
    ] as const) {
      expect(() => checkImagesConfig({ runtime }, "images.ts: images")).toThrow(said);
    }
    expect(() => checkImagesConfig({ runtime: {} })).not.toThrow();
  });
});

const harbour = "images/harbour.jpg";

describe("<Image> of a picture named at run time", () => {
  test("is a <picture> of /_image addresses, a source per format and the fallback, at every width of the list", () => {
    registerImageRuntime({ widths: [128, 640, 1080], formats: ["avif", "webp"] });
    const html = renderToString(createElement(Image, { src: harbour, alt: "A harbour", width: 640, height: 427, sizes: "100vw" }));
    expect(html).toContain('<source type="image/avif" srcSet="/_image?src=images%2Fharbour.jpg&amp;w=128&amp;f=avif 128w, /_image?src=images%2Fharbour.jpg&amp;w=640&amp;f=avif 640w, /_image?src=images%2Fharbour.jpg&amp;w=1080&amp;f=avif 1080w"');
    expect(html).toContain('<source type="image/webp"');
    expect(html).toContain('src="/_image?src=images%2Fharbour.jpg&amp;w=1080"');
    expect(html).toContain('width="640" height="427"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("aspect-ratio:640 / 427");
  });

  test("without sizes, the widths that cover it once and twice", () => {
    registerImageRuntime({ widths: [128, 256, 640], formats: ["webp"] });
    const html = renderToString(createElement(Image, { src: "store:avatars/0f3a", alt: "", width: 120, height: 120 }));
    expect(html).toContain(`srcSet="${runtimeImageUrl("store:avatars/0f3a", 128, "webp").replaceAll("&", "&amp;")} 1x, ${runtimeImageUrl("store:avatars/0f3a", 256, "webp").replaceAll("&", "&amp;")} 2x"`);
    expect(html).not.toContain("image/avif");
  });

  test("is refused, with what to do, when runtime images are off, the size is missing, or the src is not the app's", () => {
    expect(() => renderToString(createElement(Image, { src: harbour, alt: "", width: 1, height: 1 }))).toThrow(/runtime: \{\}/);
    registerImageRuntime({ widths: [128], formats: [] });
    expect(() => renderToString(createElement(Image, { src: harbour, alt: "" }))).toThrow(/needs width and height/);
    expect(() => renderToString(createElement(Image, { src: harbour, alt: "", width: 10, height: 10, placeholder: "blur" }))).toThrow(/blur/);
    for (const src of ["https://example.com/a.jpg", "//evil/a.jpg", "a.jpg", "/../secret.jpg", "images/../main.go", "/a.svg", "/.git/x.jpg", "store:../x", "store:", "/a.jpg%00", "/a:b.jpg"]) {
      expect(runtimeSourceRefusal(src)).not.toBeNull();
      expect(() => renderToString(createElement(Image, { src, alt: "", width: 10, height: 10 }))).toThrow();
    }
    for (const src of ["/photos/a.jpg", "images/team/b.PNG", "store:avatars/0f3a", "store:a.b-c_d/e"]) {
      expect(runtimeSourceRefusal(src)).toBeNull();
    }
  });

  test("registerImageRuntime takes only the shape the build writes", () => {
    for (const bad of [null, {}, { widths: [], formats: [] }, { widths: [8], formats: [] }, { widths: [100], formats: ["gif"] }, "x"]) {
      registerImageRuntime(bad);
      expect(imageRuntime()).toBeNull();
    }
  });
});

describe("goBuildEnv", () => {
  test("adds nodynamic to the tags GOFLAGS names, or names it", () => {
    const dev = { symbols: true };
    expect(goBuildEnv({}, dev).GOFLAGS).toBe("-tags=nodynamic");
    expect(goBuildEnv({ GOFLAGS: "-mod=mod" }, dev).GOFLAGS).toBe("-mod=mod -tags=nodynamic");
    expect(goBuildEnv({ GOFLAGS: "-tags=netgo,osusergo -trimpath" }, dev).GOFLAGS).toBe("-tags=netgo,osusergo,nodynamic -trimpath");
    expect(goBuildEnv({ GOFLAGS: "--tags=nodynamic" }, dev).GOFLAGS).toBe("--tags=nodynamic");
    expect(goBuildEnv({ PATH: "/bin" }).PATH).toBe("/bin");
  });

  test("a binary to ship states its bridge, and one of borgo dev or with -ldflags of its own does not", () => {
    const bridge = "0123456789ab";
    expect(goBuildEnv({ GOFLAGS: "-trimpath" }, { bridge }).GOFLAGS).toBe("-trimpath -tags=nodynamic '-ldflags=-s -X=github.com/LuigiDavideMicca/borgo/v2.bridge=0123456789ab' -buildvcs=false");
    expect(goBuildEnv({ GOFLAGS: "-ldflags=-w" }, { bridge }).GOFLAGS).toBe("-ldflags=-w -tags=nodynamic -buildvcs=false");
    expect(goBuildEnv({}, { symbols: true, bridge }).GOFLAGS).toBe("-tags=nodynamic");
  });

  test("a build to ship leaves the debugger's half out, unless GOFLAGS has -ldflags of its own", () => {
    expect(goBuildEnv({}).GOFLAGS).toBe("-tags=nodynamic -ldflags=-s -buildvcs=false");
    expect(goBuildEnv({ GOFLAGS: "-trimpath" }).GOFLAGS).toBe("-trimpath -tags=nodynamic -ldflags=-s -buildvcs=false");
    for (const own of ["-ldflags=", "-ldflags=-X=main.version=1", "'-ldflags=-X main.version=1'", "--ldflags=-w"]) {
      expect(goBuildEnv({ GOFLAGS: own }).GOFLAGS).toBe(`${own} -tags=nodynamic -buildvcs=false`);
    }
  });

  test("a binary to ship is the same one at every commit, unless the app asks for the commit in it", () => {
    expect(goBuildEnv({}, { symbols: true }).GOFLAGS).not.toContain("buildvcs");
    for (const own of ["-buildvcs=true", "-buildvcs=auto", "--buildvcs", "'-buildvcs=true'"]) expect(goBuildEnv({ GOFLAGS: own }).GOFLAGS).toBe(`${own} -tags=nodynamic -ldflags=-s`);
  });
});
