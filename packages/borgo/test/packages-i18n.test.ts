// A package's page and the addresses of an app in several languages: a page
// of pages/[lang]/ answers one address per language, and the default
// language's has no prefix under "as-needed" - a package that mounts on one
// of them is refused by the build, by the names of both files.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateManifest } from "../src/build";

const src = (name: string) => JSON.stringify(pathToFileURL(join(import.meta.dir, "..", "src", name)).href);
const cwd = process.cwd();
let root = "";
let app = "";

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const page = (name: string) => `export default function ${name}() { return <p>${name}</p>; }\n`;
const i18n = (localePrefix: string) => {
  write("app/i18n.ts", `import { defineI18n } from ${src("index.ts")};\nexport const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", localePrefix: ${JSON.stringify(localePrefix)} });\n`);
  write("app/messages/en.json", "{}");
  write("app/messages/it.json", "{}");
};
const cms = (mount: string) => {
  write("cms/index.ts", `import { definePackage } from ${src("index.ts")};\nexport default () => definePackage({ name: "cms", borgo: "*", root: new URL(".", import.meta.url), pages: { dir: new URL("./pages", import.meta.url), mount: ${JSON.stringify(mount)} } });\n`);
  write("cms/package.json", `{"name":"cms"}`);
  write("cms/pages/index.tsx", page("Dash"));
  write("app/packages.ts", `import { definePackages } from ${src("index.ts")};\nimport cms from "../cms/index";\nexport default definePackages([cms()]);\n`);
};
// the build with what the package declares taken by the app, as `borgo packages accept` writes it
const build = async () => {
  const { acceptPackages } = await import("../src/packages-lock");
  await acceptPackages(app);
  await new Promise((r) => setTimeout(r, 15));
  await generateManifest();
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "borgo-packages-i18n-"));
  app = join(root, "app");
  write("app/pages/_layout.tsx", `export default function L({ children }: any) { return children; }\n`);
  write("app/pages/[lang]/index.tsx", page("Home"));
  write("app/pages/[lang]/about.tsx", page("About"));
  process.chdir(app);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(root, { recursive: true, force: true });
});

test("as-needed: a package on the unprefixed address of a page of pages/[lang]/ is refused", async () => {
  i18n("as-needed");
  cms("/about");
  await expect(build()).rejects.toThrow(/the page index\.tsx of package cms and pages\/\[lang\]\/about\.tsx are both the page of \/about:[\s\S]*BORGO_E9014/);
});

test("a package on the prefixed address of a page of pages/[lang]/ is refused, under either prefix rule", async () => {
  for (const localePrefix of ["as-needed", "always"]) {
    i18n(localePrefix);
    cms("/it/about");
    await expect(build()).rejects.toThrow(/the page index\.tsx of package cms and pages\/\[lang\]\/about\.tsx are both the page of \/it\/about:[\s\S]*BORGO_E9014/);
  }
});

test("an address no language of the app answers is the package's to take", async () => {
  i18n("as-needed");
  cms("/cms");
  await build();
});
