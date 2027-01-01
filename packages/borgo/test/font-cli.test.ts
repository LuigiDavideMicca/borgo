import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fontAdd, fontDirRefusal, fontList, fontRemove, nearFonts, parseFontArgv, rankFonts, licenceMismatch, writeAll, type AddOptions } from "../src/font-cli";
import { fetchLimited, fontOrigins, FONTSOURCE, LIMITS, readCatalogueFont, readLicence, type CatalogueFont, type FontOrigins } from "../src/font-source";
import { addDeclaration, declarationSource, exportNameFor, isData, removeDeclaration } from "../src/fonts-file";
import { planFonts, readFonts } from "../src/fonts-build";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
const INTER_WOFF2 = new Uint8Array(readFileSync(join(FIXTURES, "inter-latin-400-normal.woff2")));
const OFL = readFileSync(join(FIXTURES, "OFL-inter.txt"), "utf8");
const CLI = join(import.meta.dir, "../src/cli.ts");
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const LATIN = "U+0000-00FF,U+0131,U+0152-0153";

describe("parseFontArgv", () => {
  test("a word every object has is no subcommand", () => {
    expect(parseFontArgv(["constructor", "--x"])).toEqual({ ok: false, reason: 'unknown subcommand "constructor"' });
  });

  test("add takes every option, as --flag value and as --flag=value", () => {
    const parsed = parseFontArgv([
      "add", "IBM", "Plex", "Sans", "--weights", "700,400,400", "--styles=normal,italic", "--subsets", "latin,latin-ext",
      "--preload", "--variable", "--font-sans", "--name", "sans", "--dir", "assets/type/", "--force", "--tailwind",
    ]);
    expect(parsed).toEqual({
      ok: true,
      command: "add",
      options: {
        family: "IBM Plex Sans", weights: [400, 700], styles: ["normal", "italic"], subsets: ["latin", "latin-ext"],
        preload: true, variable: "--font-sans", name: "sans", dir: "assets/type", force: true,
      },
    });
  });

  test("add with nothing but a family", () => {
    expect(parseFontArgv(["add", "Inter"])).toEqual({ ok: true, command: "add", options: { family: "Inter", preload: false, force: false, dir: "fonts" } });
    expect(parseFontArgv(["add", "Inter", "--weights", "variable"])).toMatchObject({ ok: true, options: { weights: "variable" } });
    expect(parseFontArgv(["add", "Inter", "--card-weights", "700,400,700"])).toMatchObject({ ok: true, options: { cardWeights: [400, 700] } });
  });

  test("the other subcommands", () => {
    expect(parseFontArgv(["search", "plex", "mono"])).toEqual({ ok: true, command: "search", query: "plex mono" });
    expect(parseFontArgv(["list"])).toEqual({ ok: true, command: "list" });
    expect(parseFontArgv(["remove", "Inter"])).toEqual({ ok: true, command: "remove", family: "Inter", keepFiles: false });
    expect(parseFontArgv(["remove", "Inter", "--keep-files"])).toEqual({ ok: true, command: "remove", family: "Inter", keepFiles: true });
    for (const help of [[], ["help"], ["--help"], ["-h"]]) expect(parseFontArgv(help)).toEqual({ ok: true, command: "help" });
  });

  test.each([
    [["get", "Inter"], /unknown subcommand "get"/],
    [["add"], /needs a family/],
    [["add", "--preload"], /needs a family/],
    [["remove"], /needs a family/],
    [["search"], /needs a query/],
    [["list", "Inter"], /unexpected argument "Inter"/],
    [["add", "Inter", "--weight", "400"], /--weight says what the file of --url is.*--weights/],
    [["add", "Inter", "--weights"], /--weights needs a value/],
    [["add", "Inter", "--weights="], /--weights needs a value/],
    [["add", "Inter", "--weights", "400", "--weights", "700"], /given twice/],
    [["add", "Inter", "--weights", "400.5"], /--weights is a list/],
    [["add", "Inter", "--weights", "0400"], /--weights is a list/],
    [["add", "Inter", "--weights", "1001"], /--weights is a list/],
    [["add", "Inter", "--weights", ","], /--weights is a list/],
    [["add", "Inter", "--card-weights", "variable"], /--card-weights is a list like 400,700/],
    [["add", "Inter", "--card-weights", "100 900"], /--card-weights is a list like 400,700/],
    [["add", "Inter", "--styles", "oblique"], /--styles is/],
    [["add", "Inter", "--subsets", "../latin"], /--subsets is a list/],
    [["add", "Inter", "--subsets", "Latin"], /--subsets is a list/],
    [["add", "Inter", "--variable", "font-sans"], /custom property/],
    [["add", "Inter", "--variable", "--font sans"], /custom property/],
    [["add", "Inter", "--name", "my-font"], /--name is the name/],
    [["add", "Inter", "--name", "default"], /--name is the name/],
    [["add", "Inter", "--preload=yes"], /unknown option "--preload=yes"/],
    [["search", "x", "--weights", "400"], /unknown option "--weights"/],
    [["remove", "Inter", "--force"], /unknown option "--force"/],
  ])("refuses %j", (argv, why) => {
    const parsed = parseFontArgv(argv);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? "" : parsed.reason).toMatch(why);
  });

  test.each([
    ["../fonts", /\.\./],
    ["fonts/../..", /\.\./],
    ["/srv/fonts", /absolute/],
    ["C:/fonts", /colon|absolute/],
    ["fonts\\x", /backslash/],
    [".fonts", /hidden/],
    ["fonts/.cache", /hidden/],
    ["con", /windows device/],
    ["fonts/nul", /windows device/],
    ["fonts.", /dot or a space/],
    ["PROGRA~1", /short name/],
    ["public/assets", /public\/assets/],
    ["node_modules/x", /node_modules/],
    ["fonts/node_modules", /node_modules/],
    ["dist/fonts", /in dist/],
    ["fonts/a​b", /letters, digits/],
    ["~", /letters, digits/],
    ["fonts/．．", /letters, digits/],
    ["", /empty/],
    ["/", /empty|absolute/],
  ])("refuses the folder %j", (dir, why) => {
    expect(fontDirRefusal(dir)).toMatch(why);
    const parsed = parseFontArgv(["add", "Inter", "--dir", dir || "="]);
    if (dir) expect(parsed.ok).toBe(false);
  });

  test.each(["fonts", "public/fonts", "assets/type", "fonts/"])("takes the folder %j", (dir) => {
    expect(fontDirRefusal(dir)).toBeNull();
  });
});

describe("exportNameFor", () => {
  test.each([
    ["inter", "inter"],
    ["ibm-plex-sans", "ibmPlexSans"],
    ["noto-sans-jp", "notoSansJp"],
    ["0xproto", "font0xproto"],
    ["42dot-sans", "font42dotSans"],
    ["new", "fontNew"],
  ])("%s is %s", (id, name) => {
    expect(exportNameFor(id)).toBe(name);
  });
});

const BLOCK = declarationSource(
  "inter",
  { family: "Inter", variable: "--font-sans", src: [{ path: "fonts/inter/inter-latin-400-normal.woff2", weight: 400, unicodeRange: LATIN, preload: true }], fallback: ["sans-serif"] },
  "Inter 5.0.0 from Fontsource (@fontsource/inter), OFL-1.1: fonts/inter/LICENSE.txt",
);

describe("fonts.ts, edited", () => {
  const IMPORT = 'import { defineFont } from "borgo-framework";\n\n';
  const OTHER = 'export const serif = defineFont({ family: "Literata", src: [{ path: "fonts/literata.woff2" }] });\n';
  const BS = String.fromCharCode(92);
  const BT = String.fromCharCode(96);

  test("a new fonts.ts imports defineFont and declares the family", () => {
    const edit = addDeclaration(null, "inter", "Inter", BLOCK);
    expect(edit).toEqual({ ok: true, text: `import { defineFont } from "borgo-framework";\n\n${BLOCK}` });
  });

  test("an existing one keeps every byte it had, and gets the declaration at the end", () => {
    const before = `${IMPORT}// mine\n${OTHER}`;
    const edit = addDeclaration(before, "inter", "Inter", BLOCK);
    expect(edit).toEqual({ ok: true, text: `${before.trimEnd()}\n\n${BLOCK}` });
  });

  test("an import of its own is added when the file has none, under a hashbang", () => {
    expect(addDeclaration("// fonts of the site\n", "inter", "Inter", BLOCK)).toEqual({ ok: true, text: `import { defineFont } from "borgo-framework";\n// fonts of the site\n\n${BLOCK}` });
    const edit = addDeclaration("#!/usr/bin/env bun\n// fonts\n", "inter", "Inter", BLOCK);
    expect(edit.ok && edit.text.startsWith('#!/usr/bin/env bun\nimport { defineFont } from "borgo-framework";\n// fonts\n')).toBe(true);
  });

  test.each([
    ['import { defineFont as df } from "borgo-framework";\nexport const a = df({ family: "A", src: [{ path: "fonts/a.woff2" }] });\n', /has code besides/],
    ['import * as borgo from "borgo-framework";\nconst defineFont = borgo.defineFont;\n', /has code besides/],
    [`${IMPORT}export const sans = defineFont({ family: "Inter", src: [{ path: "fonts/a.woff2" }] });\n`, /already declares Inter/],
    [`${IMPORT}export const sans = defineFont({ family: 'inter', src: [{ path: "fonts/a.woff2" }] });\n`, /already declares Inter/],
    [`${IMPORT}export const inter = defineFont({ family: "Roboto", src: [{ path: "fonts/a.woff2" }] });\n`, /already has a inter/],
    ['import { defineFont, inter } from "borgo-framework";\n', /already has a inter/],
    [`${IMPORT}export const x = defineFont({`, /does not parse/],
    [`${IMPORT}const inter = 1;\n`, /has code besides/],
    [`${IMPORT}(globalThis as any)["int" + "er"] = 1;\n`, /has code besides/],
    [`${IMPORT}export type Inter = number;\n`, /has code besides/],
    [`${IMPORT}import "./setup";\n`, /has code besides/],
    [`${IMPORT}export * from "./theme";\n`, /has code besides/],
  ])("is left alone when %#", (before, why) => {
    const edit = addDeclaration(before, "inter", "Inter", BLOCK);
    expect(edit.ok).toBe(false);
    expect(edit.ok ? "" : edit.reason).toMatch(why);
  });

  test("the declaration it writes is the one defineFont reads", async () => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-font-decl-"));
    try {
      mkdirSync(join(dir, "fonts/inter"), { recursive: true });
      writeFileSync(join(dir, "fonts/inter/inter-latin-400-normal.woff2"), INTER_WOFF2);
      writeFileSync(join(dir, "fonts.ts"), (addDeclaration(null, "inter", "Inter", BLOCK) as { text: string }).text);
      const declarations = (await readFonts(dir))!;
      expect(declarations).toEqual([
        { family: "Inter", variable: "--font-sans", src: [{ path: "fonts/inter/inter-latin-400-normal.woff2", weight: 400, unicodeRange: LATIN, preload: true }], fallback: ["sans-serif"] },
      ]);
      const plan = await planFonts(declarations, dir);
      expect(plan.css).toContain(`unicode-range:${LATIN}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a family name is written as a string, never as code", () => {
    const block = declarationSource("x", { family: 'A"); process.exit(1); ("', src: [{ path: "fonts/a.woff2" }] }, "c\n// evil");
    expect(block).toContain(`family: "A${BS}"); process.exit(1); (${BS}"",`);
    expect(block.split("\n").filter((l) => l.startsWith("//"))).toHaveLength(1);
    const separator = declarationSource("x", { family: "A", src: [{ path: "fonts/a.woff2" }] }, `c${String.fromCharCode(0x2028)}globalThis.pwned = 1${String.fromCharCode(0x2029)}x`);
    expect(separator.split("\n")[0]).toBe("// c globalThis.pwned = 1 x");
  });

  test("plain data is data, and anything that runs or names a binding is not", () => {
    for (const ok of ['{ family: "A", src: [{ path: "a", weight: 400, preload: true }], fallback: ["serif"] }', "{ 'a': -1.5e3, b: null, c: [], }", "[1, 2, 3]"]) {
      expect(isData(ok), ok).toBe(true);
    }
    for (const no of ["{ a: b }", "{ a: f() }", "{ ...x }", "{ a: /x/ }", `{ a: ${BT}x${BT} }`, "{ [a]: 1 }", "{ a: 1 + 1 }", "{ a: undefined }", "{ a: 1 } + 1", '{ a: "x" ', "{ get a() { return 1; } }"]) {
      expect(isData(no), no).toBe(false);
    }
  });
});

describe("removeDeclaration", () => {
  const OTHER = 'export const serif = defineFont({ family: "Literata", src: [{ path: "fonts/literata.woff2" }] });\n';
  const IMPORT = 'import { defineFont } from "borgo-framework";\n\n';
  const BS = String.fromCharCode(92);
  const BT = String.fromCharCode(96);
  const CR = String.fromCharCode(13);

  test("takes out the block borgo wrote with its comment, and nothing else", () => {
    const text = `${IMPORT}// the serif\n${OTHER}\n${BLOCK}`;
    expect(removeDeclaration(text, "inter")).toEqual({ ok: true, text: `${IMPORT}// the serif\n${OTHER}`, name: "inter", empty: false });
    const between = removeDeclaration(`${IMPORT}${OTHER}\n${BLOCK}\n// after\n`, "inter");
    expect(between).toMatchObject({ ok: true, text: `${IMPORT}${OTHER}\n// after\n` });
  });

  test("a comment of the user's above the block stays, a lookalike of borgo's own too", () => {
    const text = `${IMPORT}// my favourite\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }, { path: "fonts/j.woff2", weight: 700 }] });\n${OTHER}`;
    expect(removeDeclaration(text, "Inter")).toEqual({ ok: true, text: `${IMPORT}// my favourite\n${OTHER}`, name: "sans", empty: false });
    const lookalike = `${IMPORT}// copied from Fontsource and patched\n${BLOCK}${OTHER}`;
    expect(removeDeclaration(lookalike, "Inter")).toMatchObject({ ok: true, text: `${IMPORT}// copied from Fontsource and patched\n${OTHER}` });
  });

  test("the last family leaves a file with no font in it, to delete", () => {
    expect(removeDeclaration(`${IMPORT}${BLOCK}`, "Inter")).toMatchObject({ ok: true, empty: true });
    expect(removeDeclaration(`${IMPORT}import type { Font } from "borgo-framework";\n/* fonts */\n${BLOCK}`, "Inter")).toMatchObject({ ok: true, empty: true });
  });

  test("parens and quotes inside strings and comments do not end the block", () => {
    const text = `${IMPORT}export const odd = defineFont({\n  // a ) in a comment /* and */ more\n  family: "Odd",\n  /* ) */ src: [{ path: "fonts/a(1).woff2" }, { path: 'fonts/b${BS}'.woff2' }],\n});\n${OTHER}`;
    expect(removeDeclaration(text, "Odd")).toMatchObject({ ok: true, text: `${IMPORT}${OTHER}` });
  });

  // every file with something besides imports from borgo-framework, comments and
  // declarations of plain data is refused whole: none of these is read for meaning
  test.each([
    ["absent", `${IMPORT}${OTHER}`, /does not declare Inter/],
    ["broken", `${IMPORT}${BLOCK}export const x = (`, /does not parse/],
    ["in a template literal", `${IMPORT}export const t = defineFont({ family: "Inter", src: [{ path: ${BT}fonts/i.woff2${BT} }] });\n`, /has code besides/],
    ["built by hand", `${IMPORT}const d = { family: "Inter", src: [{ path: "fonts/i.woff2" }] };\nexport const sans = defineFont(d);\n`, /has code besides/],
    ["used again below", `${IMPORT}${BLOCK}export const both = [inter];\n`, /has code besides/],
    ["one of two in a declaration", `${IMPORT}export const two = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }], ...{ family: "Roboto" } });\n`, /has code besides/],
    ["declared beside another const", `${IMPORT}export const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }] }), weights = [400];\n`, /has code besides/],
    ["with code hidden in a comment that looks like borgo's", `${IMPORT}// Inter 5.2.5 from Fontsource (@fontsource/inter), OFL-1.1${CR}export const brand = "#f00";${CR}// x: fonts/inter/LICENSE.txt\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }] });\n`, /has code besides/],
    ["before a call it would join", `import { defineFont } from "borgo-framework"\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }] })\n(() => { console.log("ready") })()\n`, /has code besides/],
    ["typed", `${IMPORT}export const sans: object = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }] });\n`, /has code besides/],
    ["used by an escaped name", `${IMPORT}${BLOCK}export function pick() { return ${BS}u0069nter; }\n`, /has code besides/],
    ["used inside a template with an apostrophe", `${IMPORT}${BLOCK}export const greet = () => ${BT}it's ${"$"}{inter.family}${BT};\n`, /has code besides/],
    ["used after a regex with a quote in it", `${IMPORT}${BLOCK}export const f = () => /"/.source - inter - "x";\n`, /has code besides/],
    ["used only in a type", `${IMPORT}${BLOCK}export type Inter = typeof inter;\n`, /has code besides/],
    ["reached by eval", `${IMPORT}${BLOCK}export const pick = () => eval("int" + "er");\n`, /has code besides/],
    ["shadowing a star export", `${IMPORT}${BLOCK}export * from "./theme";\n`, /has code besides/],
    ["reached through an import of fonts.ts itself", `${IMPORT}import * as self from "./fonts.ts?x=1";\n${BLOCK}`, /has code besides/],
    ["beside a module run for its effects", `${IMPORT}import {} from "./setup";\n${BLOCK}`, /has code besides/],
    ["after a string continued over a crlf", `${IMPORT}import { defineFont as a } from "borgo-framework${BS}${CR}\n"; console.log(42); export const brand = 1\n${BLOCK}`, /has code besides|does not parse/],
    ["declared only inside a comment", `${IMPORT}/*\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }] });\n*/\n${OTHER}`, /has code besides/],
    ["with a call in its data",`${IMPORT}export const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2", weight: Math.max(400) }] });\n`, /has code besides/],
    ["with a second family key in its data", `${IMPORT}export const sans = defineFont({ family: "Other", family: "Inter", src: [{ path: "fonts/i.woff2" }] });\n`, /has code besides/],
    ["with its family hidden behind a decoy in a string", `${IMPORT}export const sans = defineFont({ family: "In${String.fromCharCode(92, 92)}ter", src: [{ path: "fonts/i.woff2" }], fallback: ['family: "Inter"'] });\n`, /has code besides/],
    ["declared inside a comment that a string in it closes", `${IMPORT}${OTHER}/*\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }], fallback: ["*/ console.log(1); /*"] });\n*/\n`, /has code besides/],
    ["with defineFont bound to another function", `import { navigate as defineFont } from "borgo-framework";\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }] });\n`, /has code besides/],
    ["with a type imported from another module", `${IMPORT}import type { X } from "./evil";\n${BLOCK}`, /has code besides/],
    ["with a regex in its data",`${IMPORT}export const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2", weight: /${BS}(/.test("") ? 700 : 400 }] });\nexport const k = /${BS})x/g;\n`, /has code besides/],
  ])("leaves fonts.ts alone when the family is %s", (_, text, why) => {
    const removal = removeDeclaration(text, "Inter");
    expect(removal.ok).toBe(false);
    expect(removal.ok ? "" : removal.reason).toMatch(why);
  });
});

describe("the catalogue, as the source answers it", () => {
  const good = { id: "inter", family: "Inter", subsets: ["latin"], weights: [400], styles: ["normal"], defSubset: "latin", variable: false, category: "sans-serif", license: "OFL-1.1", type: "google", npmVersion: "5.0.0", unicodeRange: { latin: LATIN } };

  test("a font as it is", () => {
    expect(readCatalogueFont(good)).toEqual({ id: "inter", family: "Inter", subsets: ["latin"], weights: [400], styles: ["normal"], defSubset: "latin", variable: false, category: "sans-serif", license: "OFL-1.1", type: "google", version: "5.0.0", unicodeRange: { latin: LATIN } });
  });

  test.each([
    ["an id that climbs", { id: "../inter" }],
    ["an id with a slash", { id: "a/b" }],
    ["an id in capitals", { id: "Inter" }],
    ["a family with a control character", { family: "In\u001b[31mter" }],
    ["a family with a bidi override", { family: "In\u202eter" }],
    ["no weight left", { weights: ["400", 400.5, 0, 2000] }],
    ["no style left", { styles: ["oblique"] }],
    ["no subset left", { subsets: ["../x", "a/b", "LATIN"] }],
  ])("is refused with %s", (_, over) => {
    expect(readCatalogueFont({ ...good, ...over })).toBeNull();
  });

  test("names that cannot be used are dropped, not used", () => {
    const font = readCatalogueFont({
      ...good,
      subsets: ["latin", "../../x"],
      weights: [400, "700", 700.5],
      npmVersion: "5.0.0/../../evil",
      license: "\u001b]0;pwned\u0007",
      unicodeRange: { latin: LATIN, "../x": LATIN, cyrillic: "U+0400-045F;}body{x" },
    })!;
    expect(font.subsets).toEqual(["latin"]);
    expect(font.weights).toEqual([400]);
    expect(font.version).toBeUndefined();
    expect(font.license).toBe("unknown");
    expect(font.unicodeRange).toEqual({ latin: LATIN });
  });

  const fonts = [
    { ...good, id: "inter", family: "Inter" },
    { ...good, id: "inter-tight", family: "Inter Tight" },
    { ...good, id: "roboto", family: "Roboto" },
    { ...good, id: "roboto-mono", family: "Roboto Mono", category: "monospace" },
  ].map((f) => readCatalogueFont(f)!) as CatalogueFont[];

  test("search puts the name first, then what starts with it, then what holds it", () => {
    expect(rankFonts(fonts, "inter").map((f) => f.id)).toEqual(["inter", "inter-tight"]);
    expect(rankFonts(fonts, "mono").map((f) => f.id)).toEqual(["roboto-mono"]);
    expect(rankFonts(fonts, "monospace").map((f) => f.id)).toEqual(["roboto-mono"]);
    expect(rankFonts(fonts, "Robo").map((f) => f.id)).toEqual(["roboto", "roboto-mono"]);
  });

  test("a typo is met with what it was meant to be", () => {
    expect(nearFonts(fonts, "Interr").map((f) => f.id)).toEqual(["inter"]);
    expect(nearFonts(fonts, "robotto").map((f) => f.id)).toEqual(["roboto"]);
    expect(nearFonts(fonts, "zzz")).toEqual([]);
  });

  test("the licence is text, and what it says is checked against what was listed", () => {
    expect(readLicence(new TextEncoder().encode(OFL))).toBe(OFL);
    expect(readLicence(INTER_WOFF2)).toBeNull();
    expect(readLicence(new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull();
    expect(readLicence(new TextEncoder().encode("   \n"))).toBeNull();
    expect(readLicence(new TextEncoder().encode(`${OFL}${String.fromCharCode(0)}`))).toBeNull();
    expect(readLicence(new TextEncoder().encode(`${String.fromCharCode(27)}]0;title${String.fromCharCode(7)}${OFL}`))).toBeNull();
    expect(readLicence(new TextEncoder().encode("line\r\n\tline\n"))).toBe("line\r\n\tline\n");
    expect(licenceMismatch("OFL-1.1", OFL)).toBeNull();
    expect(licenceMismatch("Apache-2.0", OFL)).toMatch(/does not read as Apache-2.0/);
    expect(licenceMismatch("CC0-1.0", OFL)).toBeNull();
  });
});

describe("fontOrigins", () => {
  test("the two hosts, unless a loopback test server is named", () => {
    expect(fontOrigins({})).toBe(FONTSOURCE);
    expect(FONTSOURCE).toEqual({ api: "https://api.fontsource.org", cdn: "https://cdn.jsdelivr.net" });
    expect(fontOrigins({ BORGO_FONT_SOURCE: "http://127.0.0.1:5800" })).toEqual({ api: "http://127.0.0.1:5800", cdn: "http://127.0.0.1:5800" });
  });

  test.each(["https://evil.example", "http://127.0.0.1.evil.example:80", "http://10.0.0.1:80", "http://127.0.0.1:80/x", "file:///etc", "http://localhost@evil.example:80", "http://127.0.0.1:65536"])(
    "refuses %s",
    (value) => {
      expect(() => fontOrigins({ BORGO_FONT_SOURCE: value })).toThrow(/loopback/);
    },
  );
});

// the source, faked: what it answers is set per test
type Mode = {
  font?: Record<string, unknown>;
  fileBytes?: (name: string) => Uint8Array | Response;
  licence?: () => Response;
  variableVersion?: string;
  axis?: Record<string, unknown> | null;
  requests: string[];
};

let server: ReturnType<typeof Bun.serve>;
let origins: FontOrigins;
let mode: Mode;

const catalogueFont = (over: Record<string, unknown> = {}) => ({
  id: "inter", family: "Inter", subsets: ["latin", "latin-ext"], weights: [400, 700], styles: ["normal", "italic"], defSubset: "latin",
  variable: true, category: "sans-serif", license: "OFL-1.1", type: "google", npmVersion: "5.0.0",
  unicodeRange: { latin: LATIN, "latin-ext": "U+0100-02BA" }, ...over,
});

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      mode.requests.push(path);
      if (path === "/v1/fonts") return Response.json([catalogueFont(), catalogueFont({ id: "roboto", family: "Roboto" })]);
      if (path === `/v1/fonts/${(mode.font?.id as string) ?? "inter"}`) return Response.json(mode.font ?? catalogueFont());
      if (path.startsWith("/v1/variable/")) return mode.axis === null ? new Response("no", { status: 404 }) : Response.json({ family: "Inter", axes: mode.axis ?? { wght: { default: "400", min: "100", max: "900", step: "1" } } });
      if (/^\/npm\/@fontsource-variable\/[^/]+@latest\/package\.json$/.test(path)) return Response.json({ version: mode.variableVersion ?? "5.0.1" });
      if (/^\/npm\/@fontsource(-variable)?\/[^/]+@[0-9.]+\/LICENSE$/.test(path)) return mode.licence?.() ?? new Response(OFL);
      const file = /^\/npm\/@fontsource(-variable)?\/[^/]+@[0-9.]+\/files\/([^/]+)$/.exec(path);
      if (file) {
        const body = mode.fileBytes?.(file[2]!) ?? INTER_WOFF2;
        return body instanceof Response ? body : new Response(new Uint8Array(body));
      }
      return new Response("not found", { status: 404 });
    },
  });
  origins = { api: `http://127.0.0.1:${server.port}`, cdn: `http://127.0.0.1:${server.port}` };
});

afterAll(() => server.stop(true));

beforeEach(() => {
  mode = { requests: [] };
});

describe("fetchLimited", () => {
  test("a redirect is refused, to another host or to its own", async () => {
    for (const location of ["https://evil.example/x.woff2", "/npm/@fontsource/inter@5.0.0/files/x.woff2"]) {
      mode.fileBytes = () => new Response(null, { status: 302, headers: { location } });
      await expect(fetchLimited(`${origins.cdn}/npm/@fontsource/inter@5.0.0/files/a.woff2`, origins, 1000)).rejects.toThrow(/redirect to .* borgo follows none/);
    }
  });

  test("a body past the limit is refused, declared or streamed", async () => {
    mode.fileBytes = () => new Uint8Array(2000);
    await expect(fetchLimited(`${origins.cdn}/npm/@fontsource/inter@5.0.0/files/a.woff2`, origins, 1000)).rejects.toThrow(/is 2000 bytes, past the 1000/);
    mode.fileBytes = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(512));
          },
        }),
      );
    await expect(fetchLimited(`${origins.cdn}/npm/@fontsource/inter@5.0.0/files/a.woff2`, origins, 1000)).rejects.toThrow(/sent more than the 1000/);
  });

  test("a url off the two origins is never fetched", async () => {
    await expect(fetchLimited("https://evil.example/a.woff2", origins, 1000)).rejects.toThrow(/is not on/);
    expect(mode.requests).toEqual([]);
  });

  test("an error status says so", async () => {
    mode.fileBytes = () => new Response("gone", { status: 500 });
    await expect(fetchLimited(`${origins.cdn}/npm/@fontsource/inter@5.0.0/files/a.woff2`, origins, 1000)).rejects.toThrow(/answered 500/);
  });

  test("a source that does not answer, or is not there, is named with what to do", async () => {
    const saved = LIMITS.timeoutMs;
    LIMITS.timeoutMs = 300;
    try {
      mode.fileBytes = () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { headers: { "content-type": "font/woff2" } });
      await expect(fetchLimited(`${origins.cdn}/npm/@fontsource/inter@5.0.0/files/a.woff2`, origins, 1000)).rejects.toThrow(/did not answer in 0.3s/);
    } finally {
      LIMITS.timeoutMs = saved;
    }
    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const dead = `http://127.0.0.1:${closed.port}`;
    closed.stop(true);
    await expect(fetchLimited(`${dead}/v1/fonts`, { api: dead, cdn: dead }, 1000)).rejects.toThrow(/could not reach 127\.0\.0\.1:\d+.*offline\? Behind a proxy, set HTTPS_PROXY/);
  });
});

function scratchApp(): string {
  const dir = mkdtempSync(join(APP_HOST, "borgo-font-add-"));
  writeFileSync(join(dir, "index.html"), "<html><head></head><body></body></html>");
  writeFileSync(join(dir, "package.json"), "{}");
  return dir;
}

const add = (over: Partial<AddOptions> = {}): AddOptions => ({ family: "Inter", preload: false, force: false, dir: "fonts", ...over });

const tree = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${name.name}` : name.name;
      if (name.isDirectory()) walk(path);
      else out.push(path);
    }
  };
  walk("");
  return out.sort();
};

describe("fontAdd, against a fake source", () => {
  test("the variable font by default: the file, its licence and fonts.ts", async () => {
    const dir = scratchApp();
    try {
      const result = await fontAdd(add({ preload: true, variable: "--font-sans" }), dir, origins);
      expect(tree(dir)).toEqual(["fonts.ts", "fonts/inter/LICENSE.txt", "fonts/inter/inter-latin-wght-normal.woff2", "index.html", "package.json"]);
      expect(readFileSync(join(dir, "fonts/inter/LICENSE.txt"), "utf8")).toBe(OFL);
      expect(new Uint8Array(readFileSync(join(dir, "fonts/inter/inter-latin-wght-normal.woff2")))).toEqual(INTER_WOFF2);
      expect(result.fontsTs).toBe("created");
      expect(result.plan.version).toBe("5.0.1");
      const fontsTs = readFileSync(join(dir, "fonts.ts"), "utf8");
      expect(fontsTs).toContain('{ path: "fonts/inter/inter-latin-wght-normal.woff2", weight: "100 900", unicodeRange: "U+0000-00FF,U+0131,U+0152-0153", preload: true },');
      expect(fontsTs).toContain("// Inter 5.0.1 from Fontsource (@fontsource-variable/inter), OFL-1.1: fonts/inter/LICENSE.txt");
      expect(mode.requests).toContain("/npm/@fontsource-variable/inter@5.0.1/files/inter-latin-wght-normal.woff2");
      expect(mode.requests).toContain("/npm/@fontsource-variable/inter@5.0.1/LICENSE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("static weights, styles and subsets: one file each, the preload on the upright nearest 400 of the first subset", async () => {
    const dir = scratchApp();
    try {
      const result = await fontAdd(add({ weights: [400, 700], styles: ["normal", "italic"], subsets: ["latin", "latin-ext"], preload: true }), dir, origins);
      const files = result.plan.files.map((f) => [f.path.replace("fonts/inter/", ""), f.weight, f.style, f.subset, f.preload]);
      expect(files).toEqual([
        ["inter-latin-400-normal.woff2", 400, "normal", "latin", true],
        ["inter-latin-700-normal.woff2", 700, "normal", "latin", false],
        ["inter-latin-400-italic.woff2", 400, "italic", "latin", false],
        ["inter-latin-700-italic.woff2", 700, "italic", "latin", false],
        ["inter-latin-ext-400-normal.woff2", 400, "normal", "latin-ext", false],
        ["inter-latin-ext-700-normal.woff2", 700, "normal", "latin-ext", false],
        ["inter-latin-ext-400-italic.woff2", 400, "italic", "latin-ext", false],
        ["inter-latin-ext-700-italic.woff2", 700, "italic", "latin-ext", false],
      ]);
      expect(mode.requests).toContain("/npm/@fontsource/inter@5.0.0/files/inter-latin-ext-700-italic.woff2");
      expect(mode.requests.some((r) => r.includes("variable"))).toBe(false);
      expect(tree(dir).filter((p) => p.startsWith("fonts/"))).toHaveLength(9);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the default subset is the family's own, and the preload goes to the weight nearest 400, not the first", async () => {
    const dir = scratchApp();
    try {
      mode.font = catalogueFont({ subsets: ["cyrillic", "latin"], defSubset: "latin", weights: [300, 400, 700] });
      const result = await fontAdd(add({ weights: [300, 400, 700], preload: true }), dir, origins);
      expect(result.plan.files.map((f) => [f.subset, f.weight, f.preload])).toEqual([
        ["latin", 300, false],
        ["latin", 400, true],
        ["latin", 700, false],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a font with no weight axis falls back to the weight nearest 400, unless variable was asked for", async () => {
    const dir = scratchApp();
    try {
      mode.axis = null;
      mode.font = catalogueFont({ weights: [300, 500, 900] });
      const result = await fontAdd(add(), dir, origins);
      expect(result.plan.files.map((f) => f.weight)).toEqual([300]);
      const other = scratchApp();
      await expect(fontAdd(add({ family: "Inter", weights: "variable", force: true }), other, origins)).rejects.toThrow(/no variable weight axis - pick weights from 300, 500, 900/);
      rmSync(other, { recursive: true, force: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ["a weight it does not have", add({ weights: [400, 800] }), /has no weight 800 - it has 400, 700/],
    ["a style it does not have", add({ styles: ["italic"] }), null],
    ["a subset it does not have", add({ subsets: ["greek"] }), /has no subset greek - it has latin, latin-ext/],
  ])("asks for %s", async (_, options, why) => {
    const dir = scratchApp();
    try {
      if (why) await expect(fontAdd(options, dir, origins)).rejects.toThrow(why);
      else expect((await fontAdd(options, dir, origins)).plan.files.map((f) => f.style)).toEqual(["italic"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a family Fontsource does not have is answered with the near names", async () => {
    const dir = scratchApp();
    try {
      await expect(fontAdd(add({ family: "Robotto" }), dir, origins)).rejects.toThrow(/no font called "Robotto" - did you mean "Roboto"\?/);
      expect(tree(dir)).toEqual(["index.html", "package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("outside an app nothing is fetched", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-font-noapp-"));
    try {
      await expect(fontAdd(add(), dir, origins)).rejects.toThrow(/not the root of a borgo app/);
      expect(mode.requests).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // what a hostile or broken source can send, and nothing of it written
  test.each([
    ["bytes that are not a font", { fileBytes: () => new TextEncoder().encode("<html>not a font</html>") }, /not one the build would serve.*not a woff2 font/],
    ["a font with a key pasted after it", { fileBytes: () => new Uint8Array([...INTER_WOFF2, ...new TextEncoder().encode("AWS_SECRET=x")]) }, /not one the build would serve/],
    ["a truetype file named woff2", { fileBytes: () => new Uint8Array([0, 1, 0, 0, ...INTER_WOFF2.slice(4)]) }, /its bytes are truetype/],
    ["a file past the limit", { fileBytes: () => new Uint8Array(LIMITS.font + 1) }, /past the 8388608 borgo takes/],
    ["a redirect to another host", { fileBytes: () => new Response(null, { status: 301, headers: { location: "https://evil.example/x" } }) }, /borgo follows none/],
    ["a licence that is not text", { licence: () => new Response(INTER_WOFF2) }, /not a licence borgo can read as text/],
    ["a licence past its limit", { licence: () => new Response("x".repeat(LIMITS.licence + 1)) }, /past the 262144/],
    ["another font under the name asked", { font: { ...catalogueFont(), id: "inter", family: "Inter", subsets: ["latin"], npmVersion: undefined } }, /no package version for inter/],
    ["a family the stylesheet cannot take", { font: catalogueFont({ id: "evil", family: "Evil'); } body { color: red" }) }, /cannot be declared as it is named/],
    ["a subset that climbs", { font: catalogueFont({ subsets: ["../../../etc"], defSubset: "../../../etc" }) }, null],
    ["a version that climbs", { variableVersion: "../../../x" }, /no version borgo can read/],
    ["a font named like a windows device", { font: catalogueFont({ id: "con", family: "Con" }) }, /windows device/],
  ])("refuses %s, and writes nothing", async (_, over, why) => {
    const dir = scratchApp();
    try {
      Object.assign(mode, over);
      const run = fontAdd(add({ family: (mode.font?.id as string) ?? "Inter" }), dir, origins);
      if (why) await expect(run).rejects.toThrow(why);
      else await expect(run).rejects.toThrow();
      expect(tree(dir)).toEqual(["index.html", "package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a fonts.ts saved while the files download is not overwritten", async () => {
    const dir = scratchApp();
    try {
      writeFileSync(join(dir, "fonts.ts"), "// a\n");
      mode.fileBytes = () => {
        writeFileSync(join(dir, "fonts.ts"), "// b\n");
        return INTER_WOFF2;
      };
      const result = await fontAdd(add(), dir, origins);
      expect(result.fontsTs).toMatchObject({ reason: "fonts.ts changed while the files were downloaded" });
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe("// b\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a path windows reads as a device is refused before any file is fetched or written", async () => {
    const dir = scratchApp();
    try {
      mode.font = catalogueFont({ id: "con", family: "Con" });
      await expect(fontAdd(add({ family: "con" }), dir, origins)).rejects.toThrow(/^fonts\/con\/con-latin-wght-normal\.woff2 names a windows device/);
      expect(mode.requests.filter((r) => r.includes("/files/") || r.includes("LICENSE"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a file already there with other bytes is not overwritten without --force", async () => {
    const dir = scratchApp();
    try {
      mkdirSync(join(dir, "fonts/inter"), { recursive: true });
      writeFileSync(join(dir, "fonts/inter/LICENSE.txt"), "my own notes");
      await expect(fontAdd(add(), dir, origins)).rejects.toThrow(/fonts\/inter\/LICENSE.txt is already there, with other bytes - .* --force/);
      expect(readFileSync(join(dir, "fonts/inter/LICENSE.txt"), "utf8")).toBe("my own notes");
      expect(existsSync(join(dir, "fonts.ts"))).toBe(false);
      await fontAdd(add({ force: true }), dir, origins);
      expect(readFileSync(join(dir, "fonts/inter/LICENSE.txt"), "utf8")).toBe(OFL);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the files of one family are held to a total, each under its own limit", async () => {
    const dir = scratchApp();
    const saved = LIMITS.total;
    LIMITS.total = INTER_WOFF2.length * 2 + 1;
    try {
      await fontAdd(add({ weights: [400, 700] }), dir, origins);
      const other = scratchApp();
      await expect(fontAdd(add({ weights: [400, 700], styles: ["normal", "italic"], force: true }), other, origins)).rejects.toThrow(/past the \d+ bytes borgo downloads at once/);
      rmSync(other, { recursive: true, force: true });
    } finally {
      LIMITS.total = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the first file that fails stops the downloads still to come, and is the one reported", async () => {
    const dir = scratchApp();
    try {
      mode.fileBytes = (name) => (name.includes("latin-400-normal") ? new Response("down", { status: 503 }) : (Bun.sleepSync(100), INTER_WOFF2));
      await expect(fontAdd(add({ weights: [400, 700], styles: ["normal", "italic"], subsets: ["latin", "latin-ext"] }), dir, origins)).rejects.toThrow(/inter-latin-400-normal.woff2 answered 503/);
      await Bun.sleep(500);
      expect(mode.requests.filter((r) => r.includes("/files/")).length).toBeLessThanOrEqual(4);
      expect(tree(dir)).toEqual(["index.html", "package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a family fonts.ts already declares is refused before anything is downloaded", async () => {
    const dir = scratchApp();
    try {
      writeFileSync(join(dir, "fonts.ts"), 'import { defineFont } from "borgo-framework";\nexport const sans = defineFont({ family: "Inter", src: [{ path: "fonts/i.woff2" }] });\n');
      await expect(fontAdd(add(), dir, origins)).rejects.toThrow(/already declares Inter/);
      const named = 'import { defineFont } from "borgo-framework";\nexport const inter = defineFont({ family: "Roboto", src: [{ path: "fonts/r.woff2" }] });\n';
      writeFileSync(join(dir, "fonts.ts"), named);
      await expect(fontAdd(add(), dir, origins)).rejects.toThrow(/already has a inter - give the export another name with --name/);
      expect(mode.requests.filter((r) => r.includes("/files/"))).toEqual([]);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(named);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a fonts.ts it cannot edit for certain keeps its bytes, and the declaration comes back to paste", async () => {
    const dir = scratchApp();
    try {
      const mine = 'import { defineFont as font } from "borgo-framework";\nexport const serif = font({ family: "Literata", src: [{ path: "fonts/l.woff2" }] });\n';
      writeFileSync(join(dir, "fonts.ts"), mine);
      const result = await fontAdd(add(), dir, origins);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(mine);
      expect(result.fontsTs).toMatchObject({ reason: expect.stringMatching(/has code besides/), snippet: expect.stringContaining("export const inter = defineFont({") });
      expect(existsSync(join(dir, "fonts/inter/inter-latin-wght-normal.woff2"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fontAdd --card-weights", () => {
  test("a variable font, and a static file per card weight from @fontsource, declared as card", async () => {
    const dir = scratchApp();
    try {
      const result = await fontAdd(add({ cardWeights: [400, 700] }), dir, origins);
      expect(result.plan.files.map((f) => [f.path.replace("fonts/inter/", ""), f.weight, f.card ?? null])).toEqual([
        ["inter-latin-wght-normal.woff2", "100 900", null],
        ["inter-latin-400-normal.woff2", 400, "only"],
        ["inter-latin-700-normal.woff2", 700, "only"],
      ]);
      expect(mode.requests).toContain("/npm/@fontsource/inter@5.0.0/files/inter-latin-700-normal.woff2");
      expect(result.plan.declaration.src.map((s) => s.path)).toEqual(["fonts/inter/inter-latin-wght-normal.woff2"]);
      expect(result.plan.declaration.card).toEqual([
        { path: "fonts/inter/inter-latin-400-normal.woff2", weight: 400 },
        { path: "fonts/inter/inter-latin-700-normal.woff2", weight: 700 },
      ]);
      const fontsTs = readFileSync(join(dir, "fonts.ts"), "utf8");
      expect(fontsTs).toContain(
        ['  card: [', '    { path: "fonts/inter/inter-latin-400-normal.woff2", weight: 400 },', '    { path: "fonts/inter/inter-latin-700-normal.woff2", weight: 700 },', "  ],"].join("\n"),
      );
      expect(result.fontsTs).toBe("created");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a static weight src already has is one file, named in both", async () => {
    const dir = scratchApp();
    try {
      const result = await fontAdd(add({ weights: [400], cardWeights: [400, 700], styles: ["italic"] }), dir, origins);
      expect(result.plan.files.map((f) => [f.path.replace("fonts/inter/", ""), f.card ?? null])).toEqual([
        ["inter-latin-400-italic.woff2", "also"],
        ["inter-latin-700-italic.woff2", "only"],
      ]);
      expect(result.plan.declaration.src.map((s) => s.path)).toEqual(["fonts/inter/inter-latin-400-italic.woff2"]);
      expect(result.plan.declaration.card?.map((c) => [c.weight, c.style])).toEqual([[400, "italic"], [700, "italic"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a card weight the family does not have is refused before anything is fetched", async () => {
    const dir = scratchApp();
    try {
      await expect(fontAdd(add({ cardWeights: [400, 800] }), dir, origins)).rejects.toThrow(/Inter has no card weight 800 - it has 400, 700/);
      expect(mode.requests.some((r) => r.includes("/files/"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("remove takes the card files out with the rest", async () => {
    const dir = scratchApp();
    try {
      await fontAdd(add({ cardWeights: [700] }), dir, origins);
      const result = await fontRemove("inter", false, dir);
      expect(result.removed.sort()).toEqual(["fonts/inter/LICENSE.txt", "fonts/inter/inter-latin-700-normal.woff2", "fonts/inter/inter-latin-wght-normal.woff2"]);
      expect(tree(dir)).toEqual(["index.html", "package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fontRemove", () => {
  test("takes out the declaration, its files and the licence, and fonts.ts when nothing is left", async () => {
    const dir = scratchApp();
    try {
      await fontAdd(add({ weights: [400, 700] }), dir, origins);
      writeFileSync(join(dir, "fonts/keep.txt"), "mine");
      const result = await fontRemove("inter", false, dir);
      expect(result).toEqual({
        name: "inter",
        removed: ["fonts/inter/inter-latin-400-normal.woff2", "fonts/inter/inter-latin-700-normal.woff2", "fonts/inter/LICENSE.txt"],
        kept: [],
        fontsTs: "deleted",
      });
      expect(tree(dir)).toEqual(["fonts/keep.txt", "index.html", "package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps a file another declaration names, the folder that still has it, and every file with --keep-files", async () => {
    const dir = scratchApp();
    try {
      await fontAdd(add({ weights: [400] }), dir, origins);
      const fontsTs = readFileSync(join(dir, "fonts.ts"), "utf8");
      writeFileSync(join(dir, "fonts.ts"), `${fontsTs}\nexport const alias = defineFont({ family: "Inter Copy", src: [{ path: "fonts/inter/inter-latin-400-normal.woff2" }] });\n`);
      const result = await fontRemove("Inter", false, dir);
      expect(result.kept).toEqual(["fonts/inter/inter-latin-400-normal.woff2"]);
      expect(result.removed).toEqual([]);
      expect(result.fontsTs).toBe("updated");
      expect(existsSync(join(dir, "fonts/inter/LICENSE.txt"))).toBe(true);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).not.toContain('family: "Inter",');

      const kept = await fontRemove("Inter Copy", true, dir);
      expect(kept.removed).toEqual([]);
      expect(existsSync(join(dir, "fonts/inter/inter-latin-400-normal.woff2"))).toBe(true);
      expect(existsSync(join(dir, "fonts.ts"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a folder with a file of yours in it keeps the licence", async () => {
    const dir = scratchApp();
    try {
      await fontAdd(add(), dir, origins);
      writeFileSync(join(dir, "fonts/inter/NOTES.md"), "mine");
      expect((await fontRemove("Inter", false, dir)).removed).toEqual(["fonts/inter/inter-latin-wght-normal.woff2"]);
      expect(readdirSync(join(dir, "fonts/inter")).sort()).toEqual(["LICENSE.txt", "NOTES.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("never deletes a path the build would refuse to read", async () => {
    const dir = scratchApp();
    try {
      writeFileSync(join(dir, "secret.woff2"), "x");
      mkdirSync(join(dir, "fonts"));
      writeFileSync(
        join(dir, "fonts.ts"),
        'import { defineFont } from "borgo-framework";\nexport const a = defineFont({ family: "A", src: [{ path: "fonts/../secret.woff2" }, { path: ".env", weight: 500 }, { path: "index.html", weight: 600 }] });\nexport const b = defineFont({ family: "B", src: [{ path: "fonts/b.woff2" }] });\n',
      );
      const result = await fontRemove("A", false, dir);
      expect(result.kept).toEqual(["fonts/../secret.woff2", ".env", "index.html"]);
      expect(existsSync(join(dir, "secret.woff2"))).toBe(true);
      expect(existsSync(join(dir, "index.html"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// fonts.ts as people write it, and the edits that must never leave it broken or take what is not theirs
describe("fonts.ts, as the build reads it", () => {
  const IMPORT = 'import { defineFont } from "borgo-framework";\n';
  const decl = (name: string, family: string, path: string) => `export const ${name} = defineFont({ family: ${JSON.stringify(family)}, src: [{ path: ${JSON.stringify(path)} }] });\n`;

  const appWith = (fontsTs: string | Uint8Array, files: string[] = []): string => {
    const dir = scratchApp();
    writeFileSync(join(dir, "fonts.ts"), fontsTs);
    for (const file of files) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), INTER_WOFF2);
    }
    return dir;
  };

  const buildReads = async (dir: string) => {
    const declarations = await readFonts(dir);
    if (declarations) await planFonts(declarations, dir);
    return declarations?.map((d) => d.family) ?? null;
  };

  test("a fonts.ts with fonts of its own is updated, and the build reads them all", async () => {
    const before = `${IMPORT}${decl("serif", "Literata", "fonts/l.woff2")}`;
    const dir = appWith(before, ["fonts/l.woff2"]);
    try {
      expect((await fontAdd(add(), dir, origins)).fontsTs).toBe("updated");
      expect(readFileSync(join(dir, "fonts.ts"), "utf8").startsWith(before.trimEnd())).toBe(true);
      expect(await buildReads(dir)).toEqual(["Inter", "Literata"]);
      await fontRemove("Inter", false, dir);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
      expect(await buildReads(dir)).toEqual(["Literata"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an add that would change what else the build reads is not written, and comes back to paste", async () => {
    const before = `${IMPORT}export * from "./more";\n`;
    const dir = appWith(before, ["fonts/o.woff2"]);
    try {
      writeFileSync(join(dir, "more.ts"), `${IMPORT}${decl("inter", "Other", "fonts/o.woff2")}`);
      const result = await fontAdd(add(), dir, origins);
      expect(result.fontsTs).toMatchObject({ reason: expect.stringMatching(/has code besides/) });
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
      expect(await buildReads(dir)).toEqual(["Other"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a last font in a file written without semicolons, beside code, is not taken out with the code", async () => {
    const before = `import { defineFont } from "borgo-framework"\n\nexport const brand = { primary: "#ff0000" }\nexport function greet(name: string) { return "hi " + name }\n\nexport const inter = defineFont({ family: "Inter", src: [{ path: "fonts/inter/a.woff2" }] })\n`;
    const dir = appWith(before, ["fonts/inter/a.woff2"]);
    try {
      await expect(fontRemove("Inter", false, dir)).rejects.toThrow(/has code besides/);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a last font beside imports written without semicolons takes fonts.ts, and its empty fonts folder, with it", async () => {
    const dir = appWith(`import { defineFont } from "borgo-framework"\nimport type { FontDeclaration } from "borgo-framework"\n\n${decl("inter", "Inter", "fonts/inter/a.woff2")}`, ["fonts/inter/a.woff2"]);
    try {
      expect((await fontRemove("Inter", false, dir)).fontsTs).toBe("deleted");
      expect(existsSync(join(dir, "fonts"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("blank lines inside the rest of fonts.ts survive a remove", async () => {
    const banner = "/* one\n\n\n\nfive */\n";
    const dir = appWith(`${IMPORT}${banner}${decl("serif", "Literata", "fonts/l.woff2")}\n\n${decl("inter", "Inter", "fonts/inter/a.woff2")}`, ["fonts/l.woff2", "fonts/inter/a.woff2"]);
    try {
      await fontRemove("Inter", false, dir);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(`${IMPORT}${banner}${decl("serif", "Literata", "fonts/l.woff2")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a variable another family holds is refused before anything is downloaded", async () => {
    const before = `${IMPORT}export const sans = defineFont({ family: "Roboto", variable: "--font-sans", src: [{ path: "fonts/r.woff2" }] });\n`;
    const dir = appWith(before, ["fonts/r.woff2"]);
    try {
      await expect(fontAdd(add({ variable: "--font-sans", name: "inter" }), dir, origins)).rejects.toThrow(/--font-sans is already the variable of Roboto/);
      expect(mode.requests.filter((r) => r.includes("/files/"))).toEqual([]);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a fonts.ts with a byte order mark before its import is updated, not refused", async () => {
    const before = `${String.fromCharCode(0xfeff)}${IMPORT}${decl("serif", "Literata", "fonts/l.woff2")}`;
    const dir = appWith(before, ["fonts/l.woff2"]);
    try {
      expect((await fontAdd(add(), dir, origins)).fontsTs).toBe("updated");
      expect(readFileSync(join(dir, "fonts.ts"), "utf8").startsWith(before.trimEnd())).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform !== "win32")("a remove whose fonts.ts cannot be written changes nothing, files included", async () => {
    const before = `${IMPORT}${decl("serif", "Literata", "fonts/l.woff2")}${decl("inter", "Inter", "fonts/inter/a.woff2")}`;
    const dir = appWith(before, ["fonts/l.woff2", "fonts/inter/a.woff2"]);
    try {
      writeFileSync(join(dir, "fonts/inter/LICENSE.txt"), OFL);
      chmodSync(join(dir, "fonts.ts"), 0o444);
      await expect(fontRemove("Inter", false, dir)).rejects.toThrow(/could not remove fonts.ts: .* nothing was changed/);
      expect(tree(dir)).toEqual(["fonts.ts", "fonts/inter/LICENSE.txt", "fonts/inter/a.woff2", "fonts/l.woff2", "index.html", "package.json"]);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
    } finally {
      chmodSync(join(dir, "fonts.ts"), 0o644);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const U2028 = String.fromCharCode(0x2028);
  test.each([
    ["code after a line separator in a comment", `${IMPORT}${decl("inter", "Inter", "fonts/inter/a.woff2")}// brand colours${U2028}export const brand = "#f00";\n`, /has code besides/],
    ["code after a comment ended by a lone cr", `${IMPORT}// my helpers\rexport const brand = "#f00";\n${decl("inter", "Inter", "fonts/inter/a.woff2")}`, /has code besides/],
  ])("the last font is not taken out with %s", async (_, before, why) => {
    const dir = appWith(before, ["fonts/inter/a.woff2"]);
    try {
      await expect(fontRemove("Inter", false, dir)).rejects.toThrow(why);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ["code after it that would join the line before", `import { defineFont } from "borgo-framework"\n${decl("serif", "Literata", "fonts/l.woff2").replace(";", "")}export const greet = (name: string) => "hi " + name\nexport const inter = defineFont({ family: "Inter", src: [{ path: "fonts/inter/a.woff2" }] });\n["a", "b"].forEach((n) => n)\n`],
    ["a regex literal inside it", `${IMPORT}${decl("serif", "Literata", "fonts/l.woff2")}export const n = 10\nexport const inter = defineFont({ family: "Inter", src: [{ path: "fonts/inter/a.woff2", weight: /${String.fromCharCode(92)}(/.test("") ? 700 : 400 }] })\nexport const brand = "#f00"\nexport const re = /${String.fromCharCode(92)})/i\n`],
    ["a regex literal inside it, and semicolons", `${IMPORT}${decl("serif", "Literata", "fonts/l.woff2")}export const n = 10;\nexport const inter = defineFont({ family: "Inter", src: [{ path: "fonts/inter/a.woff2", weight: /${String.fromCharCode(92)}(/.test("") ? 700 : 400 }] });\nexport const brand = "#f00";\nexport const k = /${String.fromCharCode(92)})/ / 2;\n`],
  ])("a family with %s is left for the user to take out", async (_, before) => {
    const dir = appWith(before, ["fonts/l.woff2", "fonts/inter/a.woff2"]);
    try {
      await expect(fontRemove("Inter", false, dir)).rejects.toThrow(/has code besides/);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
      expect(existsSync(join(dir, "fonts/inter/a.woff2"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a link out of the app is followed neither to write nor to delete", async () => {
    const outside = mkdtempSync(join(tmpdir(), "borgo-font-outside-"));
    const dir = scratchApp();
    try {
      symlinkSync(outside, join(dir, "fonts"), "junction");
      await expect(fontAdd(add(), dir, origins)).rejects.toThrow(/leads out of the app through a link/);
      expect(readdirSync(outside)).toEqual([]);
      rmSync(join(dir, "fonts"));
      mkdirSync(join(outside, "inter"));
      writeFileSync(join(outside, "inter/a.woff2"), INTER_WOFF2);
      mkdirSync(join(dir, "fonts"));
      symlinkSync(join(outside, "inter"), join(dir, "fonts/inter"), "junction");
      writeFileSync(join(dir, "fonts/l.woff2"), INTER_WOFF2);
      writeFileSync(join(dir, "fonts.ts"), `${IMPORT}${decl("serif", "Literata", "fonts/l.woff2")}${decl("inter", "Inter", "fonts/inter/a.woff2")}`);
      expect((await fontRemove("Inter", false, dir)).kept).toEqual(["fonts/inter/a.woff2"]);
      expect(existsSync(join(outside, "inter/a.woff2"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a file another family reaches through a link inside the app is kept", async () => {
    const dir = appWith(`${IMPORT}${decl("serif", "Literata", "alias/a.woff2")}${decl("inter", "Inter", "fonts/inter/a.woff2")}`, ["fonts/inter/a.woff2"]);
    try {
      symlinkSync(join(dir, "fonts/inter"), join(dir, "alias"), "junction");
      expect((await fontRemove("Inter", false, dir)).kept).toEqual(["fonts/inter/a.woff2"]);
      expect(await buildReads(dir)).toEqual(["Literata"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ["a template literal", `${IMPORT}export const sans = defineFont({ family: ${String.fromCharCode(96)}Inter${String.fromCharCode(96)}, src: [{ path: "fonts/i.woff2" }] });\n`],
    ["a constant", `${IMPORT}const F = "Inter";\nexport const sans = defineFont({ family: F, src: [{ path: "fonts/i.woff2" }] });\n`],
  ])("a family already declared through %s is refused before anything is downloaded", async (_, fontsTs) => {
    const dir = appWith(fontsTs, ["fonts/i.woff2"]);
    try {
      await expect(fontAdd(add(), dir, origins)).rejects.toThrow(/already declares Inter/);
      expect(mode.requests.filter((r) => r.includes("/files/"))).toEqual([]);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(fontsTs);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a fonts.ts that is not utf-8 keeps its bytes, and the declaration comes back to paste", async () => {
    const bytes = new Uint8Array([...new TextEncoder().encode(`${IMPORT}// caf`), 0xe9, 10, ...new TextEncoder().encode(decl("serif", "Literata", "fonts/l.woff2"))]);
    const dir = appWith(bytes, ["fonts/l.woff2"]);
    try {
      const result = await fontAdd(add(), dir, origins);
      expect(result.fontsTs).toMatchObject({ reason: "fonts.ts is not utf-8" });
      expect(new Uint8Array(readFileSync(join(dir, "fonts.ts")))).toEqual(bytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("crlf line endings and a byte order mark are kept, and the result is what the build reads", async () => {
    const BOM = String.fromCharCode(0xfeff);
    const before = `${BOM}// my fonts\r\n/* weights: 400 */\r\n`;
    const dir = appWith(before);
    try {
      await fontAdd(add(), dir, origins);
      const after = readFileSync(join(dir, "fonts.ts"), "utf8");
      expect(after.startsWith(`${BOM}import { defineFont } from "borgo-framework";\r\n// my fonts\r\n`)).toBe(true);
      expect(after.replaceAll("\r\n", "")).not.toContain("\n");
      expect(await buildReads(dir)).toEqual(["Inter"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the last font with other code beside it is not taken out: a fonts.ts that exports no font fails the build", async () => {
    const before = `${IMPORT}const unused = 1;\n${decl("inter", "Inter", "fonts/inter/a.woff2")}`;
    const dir = appWith(before, ["fonts/inter/a.woff2"]);
    try {
      await expect(fontRemove("Inter", false, dir)).rejects.toThrow(/has code besides/);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
      expect(existsSync(join(dir, "fonts/inter/a.woff2"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the last font beside imports and comments only takes fonts.ts with it", async () => {
    const dir = appWith(`${IMPORT}import type { FontDeclaration } from "borgo-framework";\n/* fonts */\n${decl("inter", "Inter", "fonts/inter/a.woff2")}`, ["fonts/inter/a.woff2"]);
    try {
      expect((await fontRemove("Inter", false, dir)).fontsTs).toBe("deleted");
      expect(existsSync(join(dir, "fonts.ts"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ["in other capitals", "fonts/inter/A.woff2", decl("mono", "Mono", "fonts/inter/a.woff2")],
  ])("a file another family names %s is kept", async (_, mine, other) => {
    const dir = appWith(`${IMPORT}${decl("inter", "Inter", mine)}${other}`, ["fonts/inter/a.woff2", mine]);
    try {
      const result = await fontRemove("Inter", false, dir);
      expect(result.removed).toEqual([]);
      expect(existsSync(join(dir, "fonts/inter/a.woff2"))).toBe(true);
      expect(await buildReads(dir)).toEqual(["Mono"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a cut the scanner gets wrong is refused, with nothing written or deleted", async () => {
    const before = [
      IMPORT,
      'const OTHER = "Other";\n',
      'export const inter = defineFont({ family: "Inter", src: [{ path: "fonts/inter/a.woff2" }], fallback: ["sans-serif"].filter((f) => !/\\/\\//.test(f)) });\n',
      'export const other = defineFont({ family: OTHER, src: [{ path: "fonts/other/b.woff2" }] });\n',
      "export const re = /[))//]/;\n",
    ].join("");
    const dir = appWith(before, ["fonts/inter/a.woff2", "fonts/other/b.woff2"]);
    try {
      expect(before).toContain(`/${String.fromCharCode(92)}/${String.fromCharCode(92)}//`);
      await expect(fontRemove("Inter", false, dir)).rejects.toThrow(/has code besides/);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
      expect(existsSync(join(dir, "fonts/inter/a.woff2"))).toBe(true);
      expect(existsSync(join(dir, "fonts/other/b.woff2"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a path written in a comment of the declaration is not a file of it, and a comment of the user's naming Fontsource stays", async () => {
    const before = `${IMPORT}// copied from Fontsource and patched, do not lose this note\nexport const inter = defineFont({ family: "Inter", src: [{ path: "fonts/inter/a.woff2" /* was path: "fonts/keep/k.woff2" */ }] });\n${decl("mono", "Mono", "fonts/mono/m.woff2")}`;
    const dir = appWith(before, ["fonts/inter/a.woff2", "fonts/keep/k.woff2", "fonts/mono/m.woff2"]);
    try {
      expect((await fontRemove("Inter", false, dir)).removed).toEqual(["fonts/inter/a.woff2"]);
      expect(existsSync(join(dir, "fonts/keep/k.woff2"))).toBe(true);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toContain("// copied from Fontsource and patched, do not lose this note\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a path of the declaration that is a folder is refused before fonts.ts is touched", async () => {
    const before = `${IMPORT}${decl("inter", "Inter", "fonts/inter/a.woff2")}${decl("mono", "Mono", "fonts/mono/m.woff2")}`;
    const dir = appWith(before, ["fonts/mono/m.woff2"]);
    try {
      mkdirSync(join(dir, "fonts/inter/a.woff2"), { recursive: true });
      await expect(fontRemove("Inter", false, dir)).rejects.toThrow(/fonts\/inter\/a.woff2 is not a file/);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a folder where a file goes is refused before any file is written, even with --force", async () => {
    const dir = scratchApp();
    try {
      mkdirSync(join(dir, "fonts/inter/LICENSE.txt"), { recursive: true });
      await expect(fontAdd(add({ weights: [400, 700], force: true }), dir, origins)).rejects.toThrow(/fonts\/inter\/LICENSE.txt is there and is not a file/);
      expect(tree(dir)).toEqual(["index.html", "package.json"]);
      expect(readdirSync(join(dir, "fonts/inter"))).toEqual(["LICENSE.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a write that fails half way takes back what it had written, and the folders it made", async () => {
    const dir = scratchApp();
    try {
      // a file where a folder must go: the licence cannot be staged after the fonts were
      writeAll(dir, [{ path: "fonts/new/a.woff2", bytes: "a" }]);
      writeFileSync(join(dir, "fonts/blocked"), "a file");
      expect(() => writeAll(dir, [{ path: "fonts/other/x.woff2", bytes: "x" }, { path: "fonts/blocked/LICENSE.txt", bytes: "l" }])).toThrow(/could not write fonts\/blocked\/LICENSE.txt/);
      expect(existsSync(join(dir, "fonts/other"))).toBe(false);
      expect(tree(dir)).toEqual(["fonts/blocked", "fonts/new/a.woff2", "index.html", "package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform !== "win32")("a read-only fonts.ts fails the add with every file taken back", async () => {
    const before = `${IMPORT}${decl("serif", "Literata", "fonts/l.woff2")}`;
    const dir = appWith(before, ["fonts/l.woff2"]);
    try {
      chmodSync(join(dir, "fonts.ts"), 0o444);
      await expect(fontAdd(add(), dir, origins)).rejects.toThrow(/could not write fonts.ts/);
      expect(tree(dir)).toEqual(["fonts.ts", "fonts/l.woff2", "index.html", "package.json"]);
      expect(readFileSync(join(dir, "fonts.ts"), "utf8")).toBe(before);
    } finally {
      chmodSync(join(dir, "fonts.ts"), 0o644);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("search and suggestions print no name the shell would read as a command", async () => {
    const fonts = [
      readCatalogueFont({ ...catalogueFont(), id: "inter-x", family: "Inter`id`x" })!,
      readCatalogueFont({ ...catalogueFont(), id: "intr", family: "Intr $(calc.exe)" })!,
      readCatalogueFont({ ...catalogueFont(), id: "inter", family: "Inter" })!,
    ];
    expect(rankFonts(fonts, "inter").map((f) => f.family)).toEqual(["Inter"]);
    expect(nearFonts(fonts, "intre").map((f) => f.family)).toEqual(["Inter"]);
  });
});

// the command as a user runs it, in an app, and the build that serves what it wrote
describe("borgo font, end to end", () => {
  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")) && !existsSync(join(APP_HOST, "../../node_modules/react")))(
    "add, list, build, serve, remove",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-font-e2e-"));
      // not spawnSync: the fake source answers from this process
      const run = async (...args: string[]) => {
        const proc = Bun.spawn([process.execPath, CLI, "font", ...args], {
          cwd: dir,
          env: { ...process.env, BORGO_FONT_SOURCE: origins.api, NO_COLOR: "1" },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        return { code, out: stdout + stderr };
      };
      const cwd = process.cwd();
      try {
        mkdirSync(join(dir, "pages"), { recursive: true });
        writeFileSync(join(dir, "index.html"), readFileSync(join(import.meta.dir, "../../create-borgo/templates/base/index.html"), "utf8"));
        writeFileSync(join(dir, "package.json"), "{}");
        writeFileSync(join(dir, "style.scss"), "body { font-family: var(--font-sans); }\n");
        writeFileSync(join(dir, "pages/index.tsx"), "export default () => <h1>one</h1>;\n");

        const added = await run("add", "Inter", "--weights", "400", "--preload", "--variable", "--font-sans");
        expect(added.out).toContain("Inter 5.0.0");
        expect(added.out).toMatch(/fonts\/inter\/inter-latin-400-normal\.woff2\s+23\.1 kB\s+400 normal latin preload/);
        expect(added.out).toContain("fonts.ts");
        expect(added.out).toContain('import { inter } from "@/fonts";');
        expect(added.out).toContain("body { font-family: var(--font-sans); }");
        expect(added.code).toBe(0);

        const listed = await run("list");
        expect(listed.out).toContain("Inter");
        expect(listed.out).toContain("fonts/inter/inter-latin-400-normal.woff2");
        expect(listed.out).toContain("licence: fonts/inter/LICENSE.txt");
        expect(listed.code).toBe(0);

        const again = await run("add", "Inter");
        expect(again.code).toBe(1);
        expect(again.out).toContain("already declares Inter");

        const typo = await run("add", "Inetr");
        expect(typo.code).toBe(1);
        expect(typo.out).toContain('did you mean "Inter"?');

        const bad = await run("add", "Inter", "--dir", "../outside");
        expect(bad.code).toBe(1);
        expect(bad.out).toContain("usage:");

        const help = await run();
        expect(help.code).toBe(0);
        expect(help.out).toContain("borgo font add <family>");

        process.chdir(dir);
        const { buildAssets, readBuildFonts } = await import("../src/build");
        const { serveAsset } = await import("../src/compress");
        const built = await buildAssets(false);
        const fonts = readBuildFonts()!;
        expect(fonts.preload).toEqual([{ file: expect.stringMatching(/^inter-latin-400-normal-[a-z0-9]{8}\.woff2$/), type: "font/woff2" }]);
        const served = await serveAsset(
          new Request(`http://x/assets/${fonts.preload[0]!.file}`),
          `public/assets/${fonts.preload[0]!.file}`,
          Bun.file(`public/assets/${fonts.preload[0]!.file}`),
          { dev: false, outputs: (await import("../src/build")).readBuildOutputs() },
        );
        expect(served.status).toBe(200);
        expect(new Uint8Array(await served.arrayBuffer())).toEqual(INTER_WOFF2);
        const css = readFileSync(join("public/assets", fonts.stylesheet), "utf8");
        expect(css).toContain(`unicode-range:${LATIN}`);
        expect(css).toContain(":root{--font-sans:'Inter', 'Inter Fallback', sans-serif}");
        expect(built.fonts).toContain(fonts.stylesheet);
        process.chdir(cwd);

        const removed = await run("remove", "Inter");
        expect(removed.code).toBe(0);
        expect(removed.out).toContain("fonts.ts deleted");
        expect(existsSync(join(dir, "fonts/inter"))).toBe(false);
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
