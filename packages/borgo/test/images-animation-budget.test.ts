// The animations of one build, together: each is within what one animation
// may be, and a folder of them is still hours of an encoder. The build makes
// animations up to a budget of pixels over their frames, and says which it
// left; what the cache holds costs nothing.
import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ANIMATION_BUDGET, MAX_ANIMATION_PIXELS, loadEncoder, planImages } from "../src/images-build";
import { checkImagesConfig } from "../src/images-config";

const repo = join(import.meta.dir, "..", "..", "..");
const sharp = loadEncoder(repo).sharp as unknown as (input?: unknown, options?: unknown) => any;

function app(files: Record<string, Uint8Array | string>): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-animation-budget-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

const frame = (background: string, width: number, height: number) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
// three frames of 40 x 20: 2400 pixels over its frames
const moving = async (kind: "gif" | "webp", colours = ["red", "green", "blue"]): Promise<Uint8Array> => {
  const joined = sharp(await Promise.all(colours.map((b) => frame(b, 40, 20))), { join: { animated: true } });
  return new Uint8Array(await (kind === "gif" ? joined.gif({ delay: colours.map(() => 100) }) : joined.webp({ delay: colours.map(() => 100) })).toBuffer());
};
const load = () => loadEncoder(repo);

describe("the animations of one build", () => {
  test("the budget is twenty of the largest animation, and a setting of images.ts", () => {
    expect(DEFAULT_ANIMATION_BUDGET).toBe(20 * MAX_ANIMATION_PIXELS);
    expect(checkImagesConfig({ animationBudget: 5000 }).animationBudget).toBe(5000);
    for (const bad of [0, -1, 1.5, "many", 1e16, null]) expect(() => checkImagesConfig({ animationBudget: bad }), String(bad)).toThrow(/animationBudget/);
    // a setting of the build, not of a folder
    expect(() => checkImagesConfig({ folders: { a: { animationBudget: 5000 } } })).toThrow();
  });

  test("gifs past the budget are said and left, the ones within it made, and a still image is never counted", async () => {
    const dir = app({
      "images/a.gif": await moving("gif"),
      "images/b.gif": await moving("gif", ["red", "blue", "green"]),
      "images/c.gif": await moving("gif", ["blue", "green", "red"]),
      "images/still.png": new Uint8Array(await frame("red", 400, 400)),
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      // room for two of 2400, not three; the png is 160000 pixels and is no animation
      const plan = (await planImages(dir, join(dir, ".cache"), load, { animationBudget: 5000 }))!;
      expect(Object.keys(plan.images).sort()).toEqual(["images/a.gif", "images/b.gif", "images/still.png"]);
      const said = warn.mock.calls.flat().join("\n");
      expect(said).toContain('images: "images/c.gif" is 2400 pixels over its frames, and the animations of this build are 4800 already - a build makes at most 5000 (animationBudget of images.ts)');
      expect(said).toContain("BORGO_E4143");
      expect(said).not.toContain("a.gif");
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("what the cache holds costs nothing: the next build makes the ones that were left", async () => {
    const dir = app({ "images/a.gif": await moving("gif"), "images/b.gif": await moving("gif", ["red", "blue", "green"]), "images/c.gif": await moving("gif", ["blue", "green", "red"]) });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = (await planImages(dir, join(dir, ".cache"), load, { animationBudget: 5000 }))!;
      expect(Object.keys(first.images).length).toBe(2);
      const second = (await planImages(dir, join(dir, ".cache"), load, { animationBudget: 5000 }))!;
      expect(Object.keys(second.images).sort()).toEqual(["images/a.gif", "images/b.gif", "images/c.gif"]);
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a webp past the budget stops the build, by name and by code, as one past its own limits does", async () => {
    const dir = app({ "images/a.webp": await moving("webp"), "images/b.webp": await moving("webp", ["red", "blue", "green"]) });
    try {
      const refused = planImages(dir, join(dir, ".cache"), load, { animationBudget: 3000 });
      await expect(refused).rejects.toThrow('images: "images/b.webp" is 2400 pixels over its frames, and the animations of this build are 2400 already - a build makes at most 3000');
      await expect(refused).rejects.toThrow("BORGO_E4143");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("without a setting the animations of an ordinary app are all made", async () => {
    const dir = app({ "images/a.gif": await moving("gif"), "images/b.webp": await moving("webp") });
    try {
      const plan = (await planImages(dir, join(dir, ".cache"), load))!;
      expect(Object.keys(plan.images).sort()).toEqual(["images/a.gif", "images/b.webp"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
