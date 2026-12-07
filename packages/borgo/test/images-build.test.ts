import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BundleFailed, buildAssets, buildLeftUnfinished, readBuildImages, readBuildOutputs } from "../src/build";

const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const TEMPLATE = join(import.meta.dir, "../../create-borgo/templates/base/index.html");
const PHOTO = join(APP_HOST, "images", "harbour.jpg");

function app(dir: string, files: Record<string, string | Uint8Array>) {
  mkdirSync(join(dir, "public"), { recursive: true });
  writeFileSync(join(dir, "index.html"), readFileSync(TEMPLATE, "utf8"));
  writeFileSync(join(dir, "style.scss"), "body { color: rebeccapurple; }\n");
  for (const [rel, body] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
}

async function inApp<T>(files: Record<string, string | Uint8Array>, body: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(APP_HOST, "borgo-images-build-"));
  const cwd = process.cwd();
  try {
    app(dir, files);
    process.chdir(dir);
    return await body(dir);
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
}

const ready = existsSync(join(APP_HOST, "node_modules/react")) && existsSync(PHOTO);

describe("a build with images/", () => {
  test.skipIf(!ready)(
    "every size lands in public/assets, vouched for by length, and the page's chunk carries the record",
    () =>
      inApp(
        {
          "images/harbour.jpg": readFileSync(PHOTO),
          "pages/index.tsx": 'import { Image } from "borgo-framework";\nimport harbour from "@/images/harbour.jpg";\nexport default () => <Image src={harbour} alt="" sizes="100vw" />;\n',
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] }, jsx: "react-jsx" } }),
        },
        async (dir) => {
          await buildAssets(false);
          const images = readBuildImages()!;
          const record = images["images/harbour.jpg"]!;
          expect(record.width).toBe(1600);
          const outputs = readBuildOutputs();
          for (const source of record.sources) {
            for (const [url] of source.candidates) {
              const name = url.slice("/assets/".length);
              const size = statSync(join(dir, "public", "assets", name)).size;
              expect(outputs.sizes.get(name), name).toBe(size);
            }
          }
          const chunks = readFileSync(join(dir, ".borgo", "build-output.json"), "utf8");
          expect(chunks).toContain('"images":{"images/harbour.jpg"');
          const js = [...new Bun.Glob("public/assets/*.js").scanSync(dir)].map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
          expect(js).toContain(record.sources[0]!.candidates[0]![0]);
          // no file of the image is emitted by the bundler under a name of its own
          expect(js).not.toMatch(/harbour-[a-z0-9]{8}\.jpg/);
          expect(buildLeftUnfinished()).toBe(false);
        },
      ),
    120_000,
  );

  test.skipIf(!ready)(
    "images.ts sets the ladder the page is given, and a malformed one stops the build by name",
    () =>
      inApp(
        {
          "images/harbour.jpg": readFileSync(PHOTO),
          "images.ts": 'import { defineImages } from "borgo-framework";\nexport const images = defineImages({ widths: [200, 900], avif: { quality: 40 } });\n',
          "pages/index.tsx": 'import { Image } from "borgo-framework";\nimport harbour from "@/images/harbour.jpg";\nexport default () => <Image src={harbour} alt="" sizes="100vw" />;\n',
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] }, jsx: "react-jsx" } }),
        },
        async (dir) => {
          await buildAssets(false);
          const record = readBuildImages()!["images/harbour.jpg"]!;
          for (const source of record.sources) expect(source.candidates.map(([, w]) => w)).toEqual([200, 900]);
          const js = [...new Bun.Glob("public/assets/*.js").scanSync(dir)].map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
          expect(js).toContain(record.sources[0]!.candidates[1]![0]);

          // an object built by hand, past defineImages: the build checks it again
          writeFileSync(join(dir, "images.ts"), "export const images = { widths: [900, 200] };\n");
          await expect(buildAssets(false)).rejects.toThrow("images.ts: images.widths goes from 900 to 200");
          writeFileSync(join(dir, "images.ts"), "export const pictures = [];\n");
          await expect(buildAssets(false)).rejects.toThrow("images.ts must export const images = defineImages");
          writeFileSync(join(dir, "images.ts"), 'import { defineImages } from "borgo-framework";\nexport const images = defineImages({ webp: { quality: 0 } });\n');
          await expect(buildAssets(false)).rejects.toThrow("defineImages.webp.quality is 0");
        },
      ),
    120_000,
  );

  test.skipIf(!ready)(
    "an image imported beside its page stops the build by name, and the mark stays",
    () =>
      inApp(
        {
          "pages/photo.jpg": readFileSync(PHOTO),
          "pages/index.tsx": 'import photo from "./photo.jpg";\nexport default () => <img src={photo.src} />;\n',
        },
        async () => {
          let thrown: unknown = null;
          try {
            await buildAssets(false);
          } catch (error) {
            thrown = error;
          }
          expect(thrown).toBeInstanceOf(BundleFailed);
          expect((thrown as Error).message).toContain("pages/photo.jpg is imported from outside images/");
          expect(buildLeftUnfinished()).toBe(true);
        },
      ),
    120_000,
  );
});
