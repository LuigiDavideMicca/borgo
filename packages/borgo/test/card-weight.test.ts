// A card asks for a weight, and is drawn at it: a family's card files are
// static faces, one per weight, and satori is handed each at its own weight
// so it picks the nearest, as a browser picks among @font-face rules. Without
// one, a heavier weight is the face it has made heavier, and a variable file
// is that at its default instance - which is why a card names static files,
// and why the build refuses a variable one.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defineCard } from "../src/card";
import { cardFonts, drawCard, rendererPaths } from "../src/card-render";
import { planFonts } from "../src/fonts-build";
import { defineFont, type FontCardSource } from "../src/fonts";

// the package's own root: satori and resvg resolve from it, and the fixtures are under it
const ROOT = join(import.meta.dir, "..");
const FIXTURES = "test/fixtures/fonts";
const INTER_400 = `${FIXTURES}/inter-latin-400-normal.woff2`;
const INTER_700 = `${FIXTURES}/inter-latin-700-normal.woff2`;
// variable, weight 200 to 800: what the build refuses as a card file
const NEWSREADER = `${FIXTURES}/newsreader-latin-wght-normal.woff2`;

const el = (type: string, props: Record<string, unknown>, ...children: unknown[]) => ({ type, props: { ...props, children: children.length === 1 ? children[0] : children } });
const ctx = { params: {}, lang: "en", t: Object.assign(() => "", { rich: () => "", raw: () => undefined, has: () => false }) as never, layouts: [] };
const where = { root: ROOT, publicDir: join(ROOT, "test/fixtures") };

// the same words, at a weight; the card is small, so a test draws in a few ms
const cardOf = (family: ReturnType<typeof defineFont>, weight: number) =>
  defineCard({
    render: () =>
      el("div", { style: { display: "flex", width: "100%", height: "100%", backgroundColor: "#fff", fontFamily: family.family, fontSize: 48, fontWeight: weight } }, "Hamburgefonstiv") as never,
    alt: "x",
    size: { width: 480, height: 120 },
    fonts: [family],
  });

const draw = async (family: ReturnType<typeof defineFont>, weight: number) => Buffer.from(await drawCard(cardOf(family, weight), {}, ctx, where));

const inter = (card?: FontCardSource[]) => defineFont({ family: "Inter", src: [{ path: INTER_400, weight: 400 }], ...(card ? { card } : {}) });

describe("a card at the weight it asks for", () => {
  if (!rendererPaths(ROOT)) throw new Error("satori and @resvg/resvg-wasm do not resolve from packages/borgo - run bun install");

  test("400 and 700 are different drawings when the family names a card file of each", async () => {
    const family = inter([
      { path: INTER_400, weight: 400 },
      { path: INTER_700, weight: 700 },
    ]);
    const regular = await draw(family, 400);
    const bold = await draw(family, 700);
    expect(bold.equals(regular)).toBe(false);
    // and each is the drawing of that one file: the 700 face was picked, not faked
    const only700 = inter([{ path: INTER_700, weight: 700 }]);
    const only400 = inter([{ path: INTER_400, weight: 400 }]);
    expect(bold.equals(await draw(only700, 700))).toBe(true);
    expect(regular.equals(await draw(only400, 400))).toBe(true);
  });

  test("a weight between two is drawn in the nearest, by the css rule", async () => {
    const family = inter([
      { path: INTER_400, weight: 400 },
      { path: INTER_700, weight: 700 },
    ]);
    const bold = await draw(inter([{ path: INTER_700, weight: 700 }]), 700);
    const regular = await draw(inter([{ path: INTER_400, weight: 400 }]), 400);
    // past 500 the heavier faces are looked at first, under 400 the lighter
    expect((await draw(family, 600)).equals(bold)).toBe(true);
    expect((await draw(family, 900)).equals(bold)).toBe(true);
    expect((await draw(family, 300)).equals(regular)).toBe(true);
  });

  test("the card files replace src for the card: a src of 400 alone is drawn at 700 as a 400 made heavier, the card file as itself", async () => {
    const srcOnly = inter();
    const real = await draw(inter([{ path: INTER_700, weight: 700 }]), 700);
    const faked = await draw(srcOnly, 700);
    expect(faked.equals(real)).toBe(false);
    expect((await draw(inter([{ path: INTER_400, weight: 400 }, { path: INTER_700, weight: 700 }]), 700)).equals(real)).toBe(true);
    const faces = cardFonts([inter([{ path: INTER_700, weight: 700, style: "normal" }])], ROOT);
    expect(faces.map((f) => [f.key, f.weight, f.style])).toEqual([[INTER_700, 700, "normal"]]);
    expect(cardFonts([srcOnly], ROOT).map((f) => [f.key, f.weight])).toEqual([[INTER_400, 400]]);
  });
});

describe("card files at build", () => {
  const app = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-card-fonts-"));
    for (const [to, from] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      writeFileSync(join(dir, to), readFileSync(join(ROOT, from)));
    }
    return dir;
  };

  test("checked as fonts, and never copied into public/assets", async () => {
    const dir = app({ "fonts/a-400.woff2": INTER_400, "fonts/a-700.woff2": INTER_700 });
    try {
      const plan = await planFonts([{ family: "Inter", src: [{ path: "fonts/a-400.woff2", weight: 400 }], card: [{ path: "fonts/a-700.woff2", weight: 700 }] }], dir);
      expect(plan.files.map((f) => f.name.replace(/-[a-z0-9]{8}\./, "."))).toEqual(["a-400.woff2"]);
      expect(plan.css).not.toContain("a-700");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a variable card file is refused, naming the cure", async () => {
    const dir = app({ "fonts/n.woff2": NEWSREADER });
    try {
      await expect(planFonts([{ family: "Newsreader", src: [{ path: "fonts/n.woff2", weight: "200 800" }], card: [{ path: "fonts/n.woff2", weight: 700 }] }], dir)).rejects.toThrow(
        /card\[0\]: "fonts\/n.woff2" is a variable font, which a card draws at its default instance whatever weight it asks - name the static file of weight 700/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a card file that is missing, or names a path the build would not read, is refused", async () => {
    const dir = app({ "fonts/a.woff2": INTER_400 });
    try {
      await expect(planFonts([{ family: "Inter", src: [{ path: "fonts/a.woff2" }], card: [{ path: "fonts/b.woff2", weight: 700 }] }], dir)).rejects.toThrow(/card\[0\]: "fonts\/b.woff2" does not exist/);
      await expect(planFonts([{ family: "Inter", src: [{ path: "fonts/a.woff2" }], card: [{ path: "../b.woff2", weight: 700 }] }], dir)).rejects.toThrow(/card\[0\]: "..\/b.woff2" has a \. or \.\. segment/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    [[], "card lists static files"],
    [[{ path: "a.woff2", weight: "100 900" }], "weight is one number from 1 to 1000"],
    [[{ path: "a.woff2", weight: 700, style: "oblique" }], 'style is "normal" or "italic"'],
    [[{ path: "a.woff2", weight: 400 }, { path: "a.woff2", weight: 700 }], "is listed twice"],
  ])("defineFont refuses card %o", (card, message) => {
    expect(() => defineFont({ family: "Inter", src: [{ path: "a.woff2" }], card: card as never })).toThrow(message);
  });
});

describe("a card's font files at render time", () => {
  test("a file that is missing, empty or a directory is the card's refusal, by name", async () => {
    const { CardRefused } = await import("../src/card-render");
    const dir = mkdtempSync(join(tmpdir(), "borgo-card-read-"));
    try {
      mkdirSync(join(dir, "fonts", "dir.woff2"), { recursive: true });
      writeFileSync(join(dir, "fonts", "empty.woff2"), "");
      const faces = (path: string) => () => cardFonts([defineFont({ family: "X", src: [{ path }] })], dir);
      expect(faces("fonts/missing.woff2")).toThrow(CardRefused);
      expect(faces("fonts/missing.woff2")).toThrow('X: fonts/missing.woff2 does not exist');
      expect(faces("fonts/dir.woff2")).toThrow("X: fonts/dir.woff2 is not a file");
      expect(faces("fonts/empty.woff2")).toThrow("is 0 bytes - a font file is between 1 byte and 32 MiB");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
