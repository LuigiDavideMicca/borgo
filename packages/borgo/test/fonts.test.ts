import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fallbackOverrides, readFontMetrics } from "../src/font-metrics";
import { checkFont, defineFont, type FontDeclaration } from "../src/fonts";
import { fontHeadHtml, fontSourceRefusal, planFonts, readBuiltFonts, withFontHead, writeFonts } from "../src/fonts-build";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
const bytesOf = (path: string) => new Uint8Array(readFileSync(path));
const INTER_WOFF2 = bytesOf(join(FIXTURES, "inter-latin-400-normal.woff2"));
const INTER_WOFF = bytesOf(join(FIXTURES, "inter-latin-400-normal.woff"));
const LITERATA_ITALIC = bytesOf(join(FIXTURES, "literata-latin-400-italic.woff2"));

const decl = (over: Partial<FontDeclaration> = {}): FontDeclaration => ({
  family: "Inter",
  src: [{ path: "fonts/inter-latin-400-normal.woff2", weight: 400 }],
  ...over,
});

describe("defineFont", () => {
  test("names a class and a variable after the family, and the stack after the fitted face", () => {
    const font = defineFont(decl());
    expect(font).toMatchObject({
      family: "Inter",
      className: "font-inter",
      variable: "--font-inter",
      style: { fontFamily: "'Inter', 'Inter Fallback', sans-serif" },
    });
    expect(defineFont(decl({ variable: "--font-sans" })).className).toBe("font-sans");
    expect(defineFont(decl({ family: "Instrument Serif 2" })).variable).toBe("--font-instrument-serif-2");
  });

  test("the fitted face follows the fallback the font names, and can be turned off", () => {
    expect(defineFont(decl({ fallback: ["ui-monospace", "monospace"] })).style.fontFamily).toBe("'Inter', 'Inter Fallback', ui-monospace, monospace");
    expect(defineFont(decl({ adjustFallback: false, fallback: ["Georgia", "serif"] })).style.fontFamily).toBe("'Inter', 'Georgia', serif");
    expect(defineFont(decl({ adjustFallback: "Times New Roman" })).style.fontFamily).toBe("'Inter', 'Inter Fallback', serif");
    expect(defineFont(decl({ fallback: ["-apple-system", "BlinkMacSystemFont", "Segoe UI"] })).style.fontFamily).toBe(
      "'Inter', 'Inter Fallback', -apple-system, BlinkMacSystemFont, 'Segoe UI'",
    );
  });

  // every name here is written unescaped into css and html
  test.each([
    [{ family: "Inter'" }, /family/],
    [{ family: "Inter}" }, /family/],
    [{ family: "In<ter" }, /family/],
    [{ family: " Inter" }, /family/],
    [{ family: "" }, /family/],
    [{ family: "serif" }, /generic/],
    [{ family: "Δέλτα" }, /no latin letter/],
    [{ src: [] }, /at least one/],
    [{ src: [{ path: "" }] }, /path/],
    [{ src: [{ path: "a.woff2", weight: 0 }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: 1001 }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: 400.5 }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: "900 100" }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: "400;color:red" }] }, /weight/],
    [{ src: [{ path: "a.woff2", style: "oblique" as never }] }, /style/],
    [{ src: [{ path: "a.woff2", unicodeRange: "U+0000-00FF;}" }] }, /unicodeRange/],
    [{ src: [{ path: "a.woff2", unicodeRange: "U+FFFFFF" }] }, /unicodeRange/],
    [{ src: [{ path: "a.woff2", unicodeRange: "U+4??-4FF" }] }, /unicodeRange/],
    [{ src: [{ path: "a.woff2", unicodeRange: "U+???????" }] }, /unicodeRange/],
    [{ src: [{ path: "a.woff2", unicodeRange: "U+0041, " }] }, /unicodeRange/],
    [{ src: [{ path: "a.woff2", unicodeRange: "U+0041" }, { path: "b.woff2", unicodeRange: "u+041" }] }, /one file per face/],
    [{ src: [{ path: "a.woff2", unicodeRange: "U+0000-00FF, U+0100-00FF" }] }, /unicodeRange/],
    [{ src: [{ path: "a.woff2", weight: "0x64" }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: "4e2" }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: "100.0" }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: "0400" }] }, /weight/],
    [{ src: [{ path: "a.woff2", weight: "100 0b1" }] }, /weight/],
    [{ src: [{ path: "a.woff2" }, { path: "b.woff2", weight: 400 }] }, /one file per face/],
    [{ display: "fast" as never }, /display/],
    [{ preload: "yes" as never }, /preload/],
    [{ fallback: ["Arial'"] }, /fallback/],
    [{ fallback: "sans-serif" as never }, /fallback/],
    [{ adjustFallback: "Helvetica" as never }, /adjustFallback/],
    [{ variable: "font-sans" }, /variable/],
    [{ variable: "--1x" }, /variable/],
    [{ variable: "--x;color:red" }, /variable/],
  ] as [Partial<FontDeclaration>, RegExp][])("refuses %j", (over, why) => {
    expect(() => checkFont(decl(over))).toThrow(why);
  });

  test("one file per face counts a subset as a face of its own", () => {
    expect(() =>
      checkFont(decl({ src: [{ path: "a.woff2", unicodeRange: "U+0000-00FF" }, { path: "b.woff2", unicodeRange: "U+0100-024F" }] })),
    ).not.toThrow();
    expect(() => checkFont(decl({ src: [{ path: "a.woff2", unicodeRange: "U+4??, U+10FFFF" }, { path: "b.woff2", weight: "1000" }] }))).not.toThrow();
    expect(() => checkFont(decl({ src: [{ path: "a.woff2", weight: "100 900" }, { path: "b.woff2", weight: "100  900" }] }))).toThrow(/one file per face/);
  });
});

describe("fontSourceRefusal", () => {
  test.each([
    "fonts/inter.woff2",
    "fonts/Inter-Bold.TTF",
    "public/fonts/inter.woff",
    "node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2",
    "inter.otf",
    "fonts/console.woff2",
    "fonts/con-latin-400-normal.woff2",
    "fonts/com10.woff2",
    "fonts/nullable.ttf",
  ])("takes %s", (path) => {
    expect(fontSourceRefusal(path)).toBeNull();
  });

  test.each([
    ["/etc/fonts/inter.woff2", /absolute/],
    ["C:/Windows/Fonts/arial.ttf", /colon|absolute/],
    ["c:fonts/a.ttf", /colon|absolute/],
    ["//server/share/a.woff2", /absolute/],
    ["fonts\\inter.woff2", /backslash/],
    ["..\\inter.woff2", /backslash/],
    ["../inter.woff2", /\.\./],
    ["fonts/../../secret/inter.woff2", /\.\./],
    ["./fonts/inter.woff2", /\.\./],
    ["fonts/./inter.woff2", /\.\./],
    ["fonts//inter.woff2", /empty/],
    ["fonts/", /empty/],
    [".env", /hidden/],
    [".git/x.woff2", /hidden/],
    ["fonts/.inter.woff2", /hidden/],
    ["public/assets/inter.woff2", /public\/assets/],
    ["Public/Assets/inter.woff2", /public\/assets/],
    ["fonts/inter.woff2:secret", /colon/],
    ["fonts/inter.woff2\u0000.txt", /control/],
    ["fonts/inter\n.woff2", /control/],
    ["fonts/inter.txt", /not a \.woff2/],
    ["fonts/inter", /not a \.woff2/],
    [".env.woff2", /hidden/],
    ["env.woff2.txt", /not a \.woff2/],
    ["PRIVAT~1/hidden.woff2", /short name/],
    ["fonts/INTER-~2.WOF", /short name/],
    ["public./assets/x.woff2", /dot or a space/],
    ["public/assets./x.woff2", /dot or a space/],
    ["fonts /x.woff2", /dot or a space/],
    ["fonts/x.woff2.", /dot or a space/],
    ["fonts/con.woff2", /windows device/],
    ["fonts/NUL.woff2", /windows device/],
    ["aux/inter.woff2", /windows device/],
    ["fonts/com1.tar.woff2", /windows device/],
    ["fonts/LPT9.ttf", /windows device/],
    ["fonts/conin$.woff2", /windows device/],
  ])("refuses %j", (path, why) => {
    expect(fontSourceRefusal(path)).toMatch(why);
  });
});

function scratchApp(files: Record<string, Uint8Array | string>): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-fonts-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

describe("planFonts", () => {
  test("names each file after its content, preloads what is marked, and writes the faces", async () => {
    const dir = scratchApp({ "fonts/inter-400.woff2": INTER_WOFF2, "fonts/lit-italic.woff2": LITERATA_ITALIC });
    try {
      const plan = await planFonts(
        [
          decl({
            variable: "--font-sans",
            preload: true,
            src: [
              { path: "fonts/inter-400.woff2", weight: 400, unicodeRange: "U+0000-00FF , U+0131" },
              { path: "fonts/inter-400.woff2", weight: 700, preload: false },
            ],
            fallback: ["system-ui", "sans-serif"],
          }),
          { family: "Literata", src: [{ path: "fonts/lit-italic.woff2", style: "italic", weight: "200 900" }], fallback: ["serif"], display: "optional" },
        ],
        dir,
      );
      const inter = plan.files.find((f) => f.name.startsWith("inter-400-"))!;
      expect(inter.name).toMatch(/^inter-400-[a-z0-9]{8}\.woff2$/);
      expect(plan.files).toHaveLength(2);
      expect(plan.built.preload).toEqual([{ file: inter.name, type: "font/woff2" }]);
      expect(plan.built.stylesheet).toMatch(/^fonts-[a-z0-9]{8}\.css$/);
      const lit = plan.files.find((f) => f.name.startsWith("lit-italic-"))!;
      const o = fallbackOverrides(readFontMetrics(INTER_WOFF2), "Arial");
      const b = fallbackOverrides(readFontMetrics(INTER_WOFF2), "Arial", "bold");
      const t = fallbackOverrides(readFontMetrics(LITERATA_ITALIC), "Times New Roman");
      const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
      expect(plan.css.trim().split("\n")).toEqual([
        `@font-face{font-family:'Inter';font-style:normal;font-weight:400;font-display:swap;src:url(/assets/${inter.name}) format('woff2');unicode-range:U+0000-00FF,U+0131}`,
        `@font-face{font-family:'Inter';font-style:normal;font-weight:700;font-display:swap;src:url(/assets/${inter.name}) format('woff2')}`,
        // two weights declared: a fallback face for each, the 700 drawn in the system face's bold (2.0)
        `@font-face{font-family:'Inter Fallback';font-style:normal;font-weight:400;src:local('Arial'),local('ArialMT'),local('Liberation Sans'),local('Arimo');ascent-override:${pct(o.ascent)};descent-override:${pct(o.descent)};line-gap-override:${pct(o.lineGap)};size-adjust:${pct(o.sizeAdjust)}}`,
        `@font-face{font-family:'Inter Fallback';font-style:normal;font-weight:700;src:local('Arial Bold'),local('Arial-BoldMT'),local('Liberation Sans Bold'),local('Arimo Bold');ascent-override:${pct(b.ascent)};descent-override:${pct(b.descent)};line-gap-override:${pct(b.lineGap)};size-adjust:${pct(b.sizeAdjust)}}`,
        `:root{--font-sans:'Inter', 'Inter Fallback', system-ui, sans-serif}`,
        `.font-sans{font-family:var(--font-sans)}`,
        `@font-face{font-family:'Literata';font-style:italic;font-weight:200 900;font-display:optional;src:url(/assets/${lit.name}) format('woff2')}`,
        `@font-face{font-family:'Literata Fallback';src:local('Times New Roman'),local('TimesNewRomanPSMT'),local('Liberation Serif'),local('Tinos');ascent-override:${pct(t.ascent)};descent-override:${pct(t.descent)};line-gap-override:${pct(t.lineGap)};size-adjust:${pct(t.sizeAdjust)}}`,
        `:root{--font-literata:'Literata', 'Literata Fallback', serif}`,
        `.font-literata{font-family:var(--font-literata)}`,
      ]);

      const out = join(dir, "public/assets");
      mkdirSync(out, { recursive: true });
      const written = await writeFonts(plan, out);
      expect(written.sort()).toEqual([inter.name, lit.name, plan.built.stylesheet].sort());
      expect(bytesOf(join(out, inter.name))).toEqual(INTER_WOFF2);
      expect(readFileSync(join(out, plan.built.stylesheet), "utf8")).toBe(plan.css);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a family of several faces has a fallback fitted to each, and a file kept as it is with convert: false", async () => {
    const dir = scratchApp({ "a.woff2": LITERATA_ITALIC, "b.woff2": LITERATA_ITALIC, "c.woff": INTER_WOFF });
    try {
      const plan = await planFonts(
        [{ family: "Mixed", src: [{ path: "a.woff2", weight: 400, style: "italic" }, { path: "b.woff2", weight: 900 }, { path: "c.woff", weight: "500 600", convert: false }] }],
        dir,
      );
      const inter = fallbackOverrides(readFontMetrics(INTER_WOFF), "Arial");
      expect(plan.css).toContain(`size-adjust:${(inter.sizeAdjust * 100).toFixed(2)}%`);
      expect(plan.css).toContain("format('woff')");
      const italic = fallbackOverrides(readFontMetrics(LITERATA_ITALIC), "Arial", "italic");
      expect(plan.css).toContain(`font-style:italic;font-weight:400;src:local('Arial Italic')`);
      expect(plan.css).toContain(`size-adjust:${(italic.sizeAdjust * 100).toFixed(2)}%`);
      expect(plan.css).toContain(`font-style:normal;font-weight:900;src:local('Arial Bold')`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a stylesheet's name moves with what it says", async () => {
    const dir = scratchApp({ "a.woff2": INTER_WOFF2 });
    try {
      const one = await planFonts([decl({ src: [{ path: "a.woff2" }] })], dir);
      const two = await planFonts([decl({ src: [{ path: "a.woff2" }], display: "block" })], dir);
      expect(one.built.stylesheet).not.toBe(two.built.stylesheet);
      expect((await planFonts([decl({ src: [{ path: "a.woff2" }] })], dir)).built.stylesheet).toBe(one.built.stylesheet);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a file is copied only when it is the font it says it is", async () => {
    const outside = mkdtempSync(join(tmpdir(), "borgo-fonts-outside-"));
    writeFileSync(join(outside, "secret.woff2"), "SESSION_SECRET=do-not-publish-me-anywhere-ever");
    writeFileSync(join(outside, "font.woff2"), INTER_WOFF2);
    const dir = scratchApp({
      ".env": "SESSION_SECRET=x",
      "fonts/env.woff2": "SESSION_SECRET=do-not-publish-me",
      "fonts/woff-named-woff2.woff2": INTER_WOFF,
      "fonts/empty.woff2": "",
      "fonts/dir.woff2/x": "x",
      "fonts/inter.ttf": INTER_WOFF2,
      "fonts/real.woff2": INTER_WOFF2,
      "fonts/glued.woff2": new Uint8Array(Buffer.concat([INTER_WOFF2, Buffer.from(" SESSION_SECRET=do-not-publish-me ")])),
    });
    const linked = (name: string, target: string) => {
      try {
        symlinkSync(target, join(dir, "fonts", name));
        return true;
      } catch {
        return false;
      }
    };
    try {
      const plan = (path: string) => planFonts([decl({ src: [{ path }] })], dir);
      await expect(plan("fonts/env.woff2")).rejects.toThrow(/is not a woff2 font/);
      await expect(plan("fonts/glued.woff2")).rejects.toThrow(/"fonts\/glued\.woff2" cannot be read as a font: it says it is/);
      await expect(plan("fonts/woff-named-woff2.woff2")).rejects.toThrow(/is not a woff2 font - its bytes are woff/);
      await expect(plan("fonts/inter.ttf")).rejects.toThrow(/is not a ttf font - its bytes are woff2/);
      await expect(plan("fonts/empty.woff2")).rejects.toThrow(/0 bytes/);
      await expect(plan("fonts/dir.woff2")).rejects.toThrow(/is not a file/);
      await expect(plan("fonts/missing.woff2")).rejects.toThrow(/does not exist/);
      await expect(plan("../secret.woff2")).rejects.toThrow(/\.\. segment/);
      await expect(plan(".env")).rejects.toThrow(/hidden/);
      if (linked("leak.woff2", join(outside, "secret.woff2"))) {
        await expect(plan("fonts/leak.woff2")).rejects.toThrow(/is not a woff2 font/);
      }
      if (linked("shared.woff2", join(outside, "font.woff2"))) {
        expect((await plan("fonts/shared.woff2")).files).toHaveLength(1);
      }
      expect((await plan("fonts/real.woff2")).files).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a family and a variable are one font's each", async () => {
    const dir = scratchApp({ "a.woff2": INTER_WOFF2 });
    try {
      const src = [{ path: "a.woff2" }];
      await expect(planFonts([decl({ src }), decl({ src, family: "inter", variable: "--x" })], dir)).rejects.toThrow(/declared twice/);
      await expect(planFonts([decl({ src, variable: "--font-a" }), { family: "Other", src, variable: "--font-a" }], dir)).rejects.toThrow(/--font-a is the variable of another font/);
      await expect(planFonts([decl({ src }), { family: "Other", src, variable: "--font-inter" }], dir)).rejects.toThrow(/--font-inter/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the head the build links", () => {
  const built = { stylesheet: "fonts-abcd1234.css", preload: [{ file: "inter-400-abcd1234.woff2", type: "font/woff2" }] };

  test("a preload per marked file, in cors mode, then the stylesheet", () => {
    expect(fontHeadHtml(built)).toBe(
      '<link rel="preload" href="/assets/inter-400-abcd1234.woff2" as="font" type="font/woff2" crossorigin>' +
        '<link rel="stylesheet" href="/assets/fonts-abcd1234.css">',
    );
    expect(fontHeadHtml(null)).toBe("");
  });

  test("a record names only what a build could have written", () => {
    expect(readBuiltFonts(built)).toEqual(built);
    expect(readBuiltFonts(undefined)).toBeNull();
    expect(readBuiltFonts({ stylesheet: "fonts-a.css", preload: [] })).toEqual({ stylesheet: "fonts-a.css", preload: [] });
    for (const bad of [
      { ...built, stylesheet: "../fonts-a.css" },
      { ...built, stylesheet: "fonts-a.css\"><script>x</script>" },
      { ...built, stylesheet: "x.woff2" },
      { ...built, stylesheet: "//evil.example/fonts.css" },
      { ...built, preload: [{ file: "a/b.woff2", type: "font/woff2" }] },
      { ...built, preload: [{ file: "a.woff2\" onload=\"x", type: "font/woff2" }] },
      { ...built, preload: [{ file: "a.css", type: "font/woff2" }] },
      { ...built, preload: [{ file: "a.woff2", type: "text/html" }] },
      { ...built, preload: [{ file: "A.woff2", type: "font/woff2" }] },
      { ...built, preload: "a.woff2" },
    ]) {
      expect(readBuiltFonts(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  test("goes in at the shell's </head>, and nowhere without one", () => {
    const head = fontHeadHtml(built);
    expect(withFontHead("<html><head><title>x</title></head><body><!--app--></body></html>", head)).toBe(
      `<html><head><title>x</title>${head}</head><body><!--app--></body></html>`,
    );
    expect(withFontHead("<html><body><!--app--></body></html>", head)).toBeNull();
    expect(withFontHead("<html><body><!--app--></body></html>", "")).toBe("<html><body><!--app--></body></html>");
  });
});

// fonts.ts through the real build, and the document and the files a server makes of it
describe("a production build of an app with fonts.ts", () => {
  const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
  const IMMUTABLE = "public, max-age=31536000, immutable";

  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")) && !existsSync(join(APP_HOST, "../../node_modules/react")))(
    "links, serves for a year, precaches, and sweeps the fonts when fonts.ts goes",
    async () => {
      const { buildAssets, readBuildFonts, readBuildInventory, readBuildOutputs, buildReasons } = await import("../src/build");
      const { serveAsset } = await import("../src/compress");
      const { prepareShell } = await import("../src/util");
      const dir = mkdtempSync(join(APP_HOST, "borgo-fonts-build-"));
      const cwd = process.cwd();
      try {
        mkdirSync(join(dir, "pages"), { recursive: true });
        mkdirSync(join(dir, "fonts"), { recursive: true });
        writeFileSync(join(dir, "index.html"), readFileSync(join(import.meta.dir, "../../create-borgo/templates/base/index.html"), "utf8"));
        writeFileSync(join(dir, "style.scss"), "body { font-family: var(--font-sans); }\n");
        writeFileSync(join(dir, "pages/index.tsx"), "export default () => <h1>one</h1>;\n");
        writeFileSync(join(dir, "fonts/sans.woff2"), INTER_WOFF2);
        writeFileSync(join(dir, "fonts/serif-italic.woff2"), LITERATA_ITALIC);
        writeFileSync(
          join(dir, "fonts.ts"),
          [
            'import { defineFont } from "borgo-framework";',
            'export const sans = defineFont({ family: "Inter", variable: "--font-sans", preload: true, src: [{ path: "fonts/sans.woff2" }] });',
            'export const serif = defineFont({ family: "Literata", src: [{ path: "fonts/serif-italic.woff2", style: "italic" }], fallback: ["serif"] });',
            "export const notAFont = 42;",
            "",
          ].join("\n"),
        );
        process.chdir(dir);
        const built = await buildAssets(false);
        const fonts = readBuildFonts()!;
        expect(fonts.preload).toEqual([{ file: expect.stringMatching(/^sans-[a-z0-9]{8}\.woff2$/), type: "font/woff2" }]);
        const files = built.fonts;
        expect(files).toEqual([fonts.preload[0]!.file, expect.stringMatching(/^serif-italic-[a-z0-9]{8}\.woff2$/), fonts.stylesheet]);
        expect(built.preloaded).toEqual([fonts.preload[0]!.file]);
        expect(readBuildInventory()).toEqual(expect.arrayContaining(files));
        const outputs = readBuildOutputs();
        for (const name of files) {
          expect(outputs.sizes.get(name), name).toBe(readFileSync(join("public/assets", name)).length);
          const res = await serveAsset(new Request(`http://x/assets/${name}`), `public/assets/${name}`, Bun.file(`public/assets/${name}`), { dev: false, outputs });
          expect(res.headers.get("Cache-Control"), name).toBe(IMMUTABLE);
          expect(res.headers.get("Content-Type"), name).toStartWith(name.endsWith(".css") ? "text/css" : "font/woff2");
        }
        const css = readFileSync(join("public/assets", fonts.stylesheet), "utf8");
        expect(css).toContain(`url(/assets/${fonts.preload[0]!.file}) format('woff2')`);
        expect(css).toContain("@font-face{font-family:'Literata Fallback';src:local('Times New Roman')");
        const precache = JSON.parse(readFileSync("public/assets/precache.json", "utf8")).assets as string[];
        for (const name of files) expect(precache).toContain(`/assets/${name}`);

        const html = withFontHead(readFileSync("index.html", "utf8"), fontHeadHtml(readBuildFonts()))!;
        const doc = prepareShell(html, false, built.names).start;
        expect(doc).toContain(`<link rel="preload" href="/assets/${fonts.preload[0]!.file}" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/assets/${fonts.stylesheet}"></head>`);

        // a font file gone from a deploy is a tree to rebuild, not one to serve
        rmSync(join("public/assets", fonts.preload[0]!.file));
        expect(buildReasons().join(" ")).toContain(`${fonts.preload[0]!.file} is missing`);

        rmSync("fonts.ts");
        const again = await buildAssets(false);
        expect(again.fonts).toEqual([]);
        expect(readBuildFonts()).toBeNull();
        for (const name of files) expect(existsSync(join("public/assets", name)), name).toBe(false);
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

describe("readFonts", () => {
  const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
  const withFontsTs = async (source: string, run: (dir: string) => Promise<void>) => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-fonts-read-"));
    try {
      writeFileSync(join(dir, "fonts.ts"), source);
      await run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const font = 'export const sans = defineFont({ family: "Inter", src: [{ path: "fonts/a.woff2" }] });';
  const imports = 'import { defineFont } from "borgo-framework";';

  test("reads every font, whatever fonts.ts prints on the way", async () => {
    const { readFonts } = await import("../src/fonts-build");
    await withFontsTs([imports, 'console.log("loading fonts");', font, 'console.log("[1,2,3]");', "export const other = { className: 1 };"].join("\n"), async (dir) => {
      expect(await readFonts(dir)).toEqual([{ family: "Inter", src: [{ path: "fonts/a.woff2" }] }]);
    });
  });

  test("says what went wrong when fonts.ts gives nothing to read", async () => {
    const { readFonts } = await import("../src/fonts-build");
    await withFontsTs([imports, "export const nothing = 1;"].join("\n"), async (dir) => {
      await expect(readFonts(dir)).rejects.toThrow(/exports no font/);
    });
    await withFontsTs([imports, font, 'console.log("bye"); process.exit(0);'].join("\n"), async (dir) => {
      await expect(readFonts(dir)).rejects.toThrow(/ended without a word, after printing bye/);
    });
    await withFontsTs([imports, 'throw new Error("broken fonts.ts");'].join("\n"), async (dir) => {
      await expect(readFonts(dir)).rejects.toThrow(/fonts.ts did not load:[^]*broken fonts.ts/);
    });
  });
});

describe("readFonts, after the declarations", () => {
  const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
  const run = async (source: string, check: (dir: string) => Promise<void>) => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-fonts-late-"));
    try {
      writeFileSync(join(dir, "fonts.ts"), source);
      await check(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const head = 'import { defineFont } from "borgo-framework";\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/a.woff2" }] });';

  test("what fonts.ts prints after they are written is not read as them", async () => {
    const { readFonts } = await import("../src/fonts-build");
    await run(`${head}\nsetTimeout(() => console.log("late"), 0);\nprocess.on("exit", () => console.log("[bye]"));`, async (dir) => {
      expect(await readFonts(dir)).toEqual([{ family: "Inter", src: [{ path: "fonts/a.woff2" }] }]);
    });
  });

  test("a fonts.ts that never ends is stopped and named", async () => {
    const { readFonts } = await import("../src/fonts-build");
    await run(`${head}\nsetInterval(() => {}, 1000);`, async (dir) => {
      await expect(readFonts(dir, 2_000)).rejects.toThrow(/fonts.ts did not finish in 2s/);
    });
  }, 15_000);
});
